"use client";

import { useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import {
  AlertTriangle,
  Bold,
  CheckCircle2,
  ImagePlus,
  Italic,
  Link2,
  List as ListIcon,
  ListOrdered,
  LoaderCircle,
  Minus,
  Plus,
  Quote,
  Save,
  Trash2,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { toast } from "sonner";

import {
  deleteTroubleshootingEntry,
  saveTroubleshootingEntry,
} from "@/actions/admin/troubleshooting-actions";
import { convertToWebP, getCosSign, uploadToCos } from "@/lib/cos/client-upload";
import { COS_IMG_THUMB, COS_MAX_IMAGE_BYTES, COS_IMAGE_CONTENT_TYPES, formatCosFileSize, withCosImageTransform } from "@/lib/cos/shared";
import { troubleshootingMarkdownComponents } from "@/features/troubleshooting/markdown-components";
import { extractImageUrls, removeImageFromMarkdown } from "@/features/troubleshooting/content-source";
import {
  insertBlock,
  prefixSelectedLines,
  wrapSelection,
  type TextEdit,
} from "@/features/troubleshooting-admin/markdown-edit";
import type { TroubleshootingEntryRow } from "@/features/troubleshooting-admin/types";

/**
 * 新建条目的正文起点：现有问答几乎都是「**解决方法** + 步骤」，先给个示例，
 * 不会 Markdown 的人照着自己的内容改即可；不需要就整段删掉。
 */
const NEW_BODY_TEMPLATE = "**解决方法**\n\n";

type CategoryOption = { key: string; label: string };

type Props = {
  categories: CategoryOption[];
  initialEntries: TroubleshootingEntryRow[];
};

type Draft = {
  id: string | null;
  categoryKey: string;
  questionNo: number;
  title: string;
  bodyMd: string;
  isPublished: boolean;
};

function maxQuestionNo(entries: TroubleshootingEntryRow[]): number {
  return entries.reduce((max, entry) => Math.max(max, entry.question_no), 0);
}

function draftFromEntry(entry: TroubleshootingEntryRow): Draft {
  return {
    bodyMd: entry.body_md,
    categoryKey: entry.category_key,
    id: entry.id,
    isPublished: entry.is_published,
    questionNo: entry.question_no,
    title: entry.title,
  };
}

/** 把上传结果插到正文光标处；textarea 是受控的，直接改 value 后同步回 state */
function insertAtCursor(textarea: HTMLTextAreaElement | null, snippet: string, current: string): string {
  if (!textarea) {
    return current ? `${current}\n\n${snippet}` : snippet;
  }

  const start = textarea.selectionStart ?? current.length;
  const end = textarea.selectionEnd ?? start;
  const before = current.slice(0, start);
  const after = current.slice(end);
  const prefix = before && !before.endsWith("\n") ? "\n\n" : "";
  const next = `${before}${prefix}${snippet}${after}`;

  // 光标移到插入内容之后（下一次渲染时生效）
  requestAnimationFrame(() => {
    const pos = before.length + prefix.length + snippet.length;
    textarea.setSelectionRange(pos, pos);
    textarea.focus();
  });

  return next;
}

/** 工具栏小按钮：统一的 neo 样式，避免七个按钮各写一长串 class */
function ToolButton({
  children,
  onClick,
  title,
}: {
  children: ReactNode;
  onClick: () => void;
  title: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className="inline-flex items-center gap-1 border-[2px] border-black bg-white px-1.5 py-0.5 text-[10px] font-black text-black transition hover:bg-[var(--neo-accent)]"
    >
      {children}
    </button>
  );
}

export function TroubleshootingAdminClient({ categories, initialEntries }: Props) {
  const [entries, setEntries] = useState<TroubleshootingEntryRow[]>(initialEntries);
  const [draft, setDraft] = useState<Draft>(() =>
    initialEntries[0]
      ? draftFromEntry(initialEntries[0])
      : {
          bodyMd: NEW_BODY_TEMPLATE,
          categoryKey: categories[0]?.key ?? "",
          id: null,
          isPublished: true,
          questionNo: 1,
          title: "",
        },
  );
  const [dirty, setDirty] = useState(false);
  const [saving, startSaving] = useTransition();
  const [deleting, startDeleting] = useTransition();
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);

  const bodyRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const grouped = useMemo(
    () =>
      categories.map((cat) => ({
        ...cat,
        entries: entries
          .filter((entry) => entry.category_key === cat.key)
          .sort((a, b) => a.question_no - b.question_no),
      })),
    [categories, entries],
  );

  const bodyImages = useMemo(() => extractImageUrls(draft.bodyMd), [draft.bodyMd]);
  const nextQuestionNo = useMemo(() => maxQuestionNo(entries) + 1, [entries]);

  const patchDraft = (patch: Partial<Draft>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
    setDirty(true);
  };

  /**
   * 把工具栏操作的「新全文 + 新选区」写回编辑器，并在下一帧恢复光标 ——
   * textarea 是受控的，value 要等 React 重渲染才更新，提前 setSelectionRange 会用错位置。
   */
  const applyTextEdit = (edit: TextEdit) => {
    setDraft((prev) => ({ ...prev, bodyMd: edit.text }));
    setDirty(true);
    requestAnimationFrame(() => {
      const el = bodyRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(edit.selectionStart, edit.selectionEnd);
    });
  };

  /** 取当前选区跑一次变换；没聚焦时退化为文末光标 */
  const runToolbar = (transform: (value: string, start: number, end: number) => TextEdit) => {
    const value = draft.bodyMd;
    const el = bodyRef.current;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? start;
    applyTextEdit(transform(value, start, end));
  };

  const confirmDiscard = () =>
    !dirty || window.confirm("当前有未保存的修改，确定要切换吗？");

  const selectEntry = (entry: TroubleshootingEntryRow) => {
    if (entry.id === draft.id) return;
    if (!confirmDiscard()) return;
    setDraft(draftFromEntry(entry));
    setDirty(false);
  };

  const startNew = () => {
    if (!confirmDiscard()) return;
    setDraft({
      bodyMd: "",
      categoryKey: categories[0]?.key ?? "",
      id: null,
      isPublished: true,
      questionNo: nextQuestionNo,
      title: "",
    });
    setDirty(false);
  };

  const handleSave = () => {
    if (!draft.title.trim()) {
      toast.error("标题不能为空");
      return;
    }

    startSaving(async () => {
      const result = await saveTroubleshootingEntry({
        bodyMd: draft.bodyMd,
        categoryKey: draft.categoryKey,
        id: draft.id ?? undefined,
        isPublished: draft.isPublished,
        questionNo: draft.questionNo,
        title: draft.title,
      });

      if (!result.ok) {
        toast.error("保存失败", { description: result.error });
        return;
      }

      const saved = result.entry;
      setEntries((prev) => {
        const exists = prev.some((entry) => entry.id === saved.id);
        return exists ? prev.map((entry) => (entry.id === saved.id ? saved : entry)) : [...prev, saved];
      });
      setDraft(draftFromEntry(saved));
      setDirty(false);
      toast.success(`Q${saved.question_no} 已保存`);
    });
  };

  const handleDelete = () => {
    if (!draft.id) {
      toast.error("这条还没保存过，直接清空表单即可");
      return;
    }
    if (!window.confirm(`确定删除 Q${draft.questionNo}「${draft.title}」吗？正文里的图片不会自动从 COS 删除。`)) {
      return;
    }

    startDeleting(async () => {
      const result = await deleteTroubleshootingEntry(draft.id!);
      if (!result.ok) {
        toast.error("删除失败", { description: result.error });
        return;
      }

      const remaining = entries.filter((entry) => entry.id !== draft.id);
      setEntries(remaining);
      if (remaining[0]) {
        setDraft(draftFromEntry(remaining[0]));
      } else {
        setDraft({
          bodyMd: NEW_BODY_TEMPLATE,
          categoryKey: categories[0]?.key ?? "",
          id: null,
          isPublished: true,
          questionNo: 1,
          title: "",
        });
      }
      setDirty(false);
      toast.success("条目已删除");
    });
  };

  const handleUploadFiles = async (fileList: FileList) => {
    if (uploading) return;

    const files = Array.from(fileList);
    if (files.length === 0) return;

    const oversize = files.find((file) => file.size > COS_MAX_IMAGE_BYTES);
    if (oversize) {
      toast.error("图片过大", {
        description: `${oversize.name} 超过 ${formatCosFileSize(COS_MAX_IMAGE_BYTES)} 限制。`,
      });
      return;
    }

    const invalid = files.find(
      (file) => file.type && !(COS_IMAGE_CONTENT_TYPES as readonly string[]).includes(file.type),
    );
    if (invalid) {
      toast.error("图片类型不支持", { description: "请上传 PNG / JPEG / WebP / GIF。" });
      return;
    }

    setUploading(true);
    setUploadProgress(0);

    try {
      const snippets: string[] = [];

      for (const [index, file] of files.entries()) {
        const converted = await convertToWebP(file, 0.85, 1600);
        const sign = await getCosSign({
          contentType: converted.type || "image/webp",
          entryKey: `q${draft.questionNo}`,
          fileSize: converted.size,
          filename: converted.name,
          modId: crypto.randomUUID(),
          prefix: "troubleshooting",
        });
        const url = await uploadToCos(converted, sign);

        const alt = file.name.replace(/\.[^.]+$/, "").replace(/[[\]]/g, "").trim() || "图片";
        snippets.push(`![${alt}](${url})`);

        setUploadProgress(Math.round(((index + 1) / files.length) * 100));
      }

      // 多张图一次性插到光标处：逐张插会按同一段旧光标位置反复计算，顺序会乱
      const nextBody = insertAtCursor(bodyRef.current, snippets.join("\n\n"), draft.bodyMd);
      setDraft((prev) => ({ ...prev, bodyMd: nextBody }));
      setDirty(true);
      toast.success(`已上传 ${snippets.length} 张图片，记得点「保存」`);
    } catch (error) {
      toast.error("图片上传失败", {
        description: error instanceof Error ? error.message : "未知错误",
      });
    } finally {
      setUploading(false);
    }
  };

  /**
   * 从正文移除图片。COS 对象**等保存时**由服务端清理：那时才知道这张图有没有被
   * 其它条目引用，也不会出现「正文还引用着、文件已经没了」的破图窗口。
   */
  const handleRemoveImage = (url: string) => {
    if (!window.confirm("从正文移除这张图片？保存后会自动删除未被其它条目引用的 COS 文件。")) return;

    setDraft((prev) => ({ ...prev, bodyMd: removeImageFromMarkdown(prev.bodyMd, url) }));
    setDirty(true);
    toast.success("已从正文移除，点「保存」后生效");
  };

  const busy = saving || deleting;

  return (
    <div className="grid gap-6 lg:grid-cols-[340px_minmax(0,1fr)]">
      {/* ── 左侧：条目列表 ── */}
      <aside className="flex max-h-[calc(100vh-260px)] flex-col border-4 border-black bg-white shadow-[6px_6px_0px_0px_#000]">
        <div className="flex items-center justify-between border-b-4 border-black p-3">
          <p className="text-xs font-black uppercase tracking-[0.16em] text-black/60">
            共 {entries.length} 条
          </p>
          <button
            type="button"
            onClick={startNew}
            className="inline-flex items-center gap-1 border-[2px] border-black bg-[var(--neo-accent)] px-2 py-1 text-[11px] font-black text-black shadow-[2px_2px_0px_0px_#000] transition active:translate-x-[1px] active:translate-y-[1px] active:shadow-none"
          >
            <Plus className="size-3" />
            新建问题
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {grouped.map((cat) =>
            cat.entries.length === 0 ? null : (
              <div key={cat.key} className="mb-3">
                <p className="px-1 pb-1 text-[10px] font-black uppercase tracking-[0.18em] text-black/40">
                  {cat.label}
                </p>
                {cat.entries.map((entry) => {
                  const active = entry.id === draft.id;
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      onClick={() => selectEntry(entry)}
                      className={`mb-1 flex w-full items-center gap-2 border-[2px] border-black px-2 py-1.5 text-left text-xs font-bold transition ${
                        active ? "bg-[var(--neo-accent)]" : "bg-white hover:bg-black/5"
                      }`}
                    >
                      <span className="shrink-0 border-[2px] border-black bg-black px-1 py-0 text-[10px] font-black text-white">
                        Q{entry.question_no}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{entry.title}</span>
                      {!entry.is_published ? (
                        <span className="shrink-0 text-[9px] font-black uppercase text-black/40">草稿</span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ),
          )}

          {entries.length === 0 ? (
            <p className="px-2 py-6 text-center text-xs font-bold text-black/40">
              还没有条目，点「新建问题」开始。
            </p>
          ) : null}
        </div>
      </aside>

      {/* ── 右侧：编辑器 ── */}
      <section className="border-4 border-black bg-white p-4 shadow-[6px_6px_0px_0px_#000]">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 border-[2px] border-black bg-black px-2 py-1 text-xs font-black text-white">
            {draft.id ? `编辑 Q${draft.questionNo}` : "新建条目"}
          </span>
          {dirty ? (
            <span className="inline-flex items-center gap-1 text-[11px] font-black text-[#c1121f]">
              <AlertTriangle className="size-3" /> 有未保存的修改
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-[11px] font-black text-black/40">
              <CheckCircle2 className="size-3" /> 已同步
            </span>
          )}
          <span className="ml-auto text-[10px] font-bold text-black/40">
            锚点：<code>#q{draft.questionNo}</code>
          </span>
        </div>

        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_120px_120px]">
          <label className="block">
            <span className="mb-1 block text-[10px] font-black uppercase tracking-[0.16em] text-black/50">
              分类
            </span>
            <select
              value={draft.categoryKey}
              onChange={(event) => patchDraft({ categoryKey: event.target.value })}
              className="w-full border-[3px] border-black bg-white px-2 py-1.5 text-sm font-bold text-black outline-none focus:bg-[var(--neo-accent)]/20"
            >
              {categories.map((cat) => (
                <option key={cat.key} value={cat.key}>
                  {cat.label}
                </option>
              ))}
            </select>
          </label>

          <label className="block">
            <span className="mb-1 block text-[10px] font-black uppercase tracking-[0.16em] text-black/50">
              题号
            </span>
            <input
              type="number"
              min={1}
              max={9999}
              value={draft.questionNo}
              onChange={(event) => {
                const value = Number(event.target.value);
                patchDraft({ questionNo: Number.isFinite(value) ? value : 1 });
              }}
              className="w-full border-[3px] border-black bg-white px-2 py-1.5 text-sm font-bold text-black outline-none focus:bg-[var(--neo-accent)]/20"
            />
          </label>

          <label className="flex flex-col">
            <span className="mb-1 block text-[10px] font-black uppercase tracking-[0.16em] text-black/50">
              状态
            </span>
            <button
              type="button"
              onClick={() => patchDraft({ isPublished: !draft.isPublished })}
              className={`border-[3px] border-black px-2 py-1.5 text-sm font-black text-black transition ${
                draft.isPublished ? "bg-[var(--neo-secondary)]" : "bg-black/10"
              }`}
            >
              {draft.isPublished ? "已发布" : "草稿"}
            </button>
          </label>
        </div>

        <label className="mt-3 block">
          <span className="mb-1 block text-[10px] font-black uppercase tracking-[0.16em] text-black/50">
            标题
          </span>
          <input
            type="text"
            value={draft.title}
            onChange={(event) => patchDraft({ title: event.target.value })}
            placeholder="例：解压不了？或者怎么批量解压？"
            className="w-full border-[3px] border-black bg-white px-2 py-1.5 text-sm font-bold text-black outline-none placeholder:font-medium placeholder:text-black/30 focus:bg-[var(--neo-accent)]/20"
          />
        </label>

        <div className="mt-3">
          <div className="mb-1 flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-[10px] font-black uppercase tracking-[0.16em] text-black/50">
              正文
            </span>

            {/* 可视化工具栏：选中文字点一下就行，不用记 Markdown 语法 */}
            <ToolButton title="加粗选中文字" onClick={() => runToolbar((v, s, e) => wrapSelection(v, s, e, "**"))}>
              <Bold className="size-3" /> 加粗
            </ToolButton>
            <ToolButton title="斜体" onClick={() => runToolbar((v, s, e) => wrapSelection(v, s, e, "*"))}>
              <Italic className="size-3" /> 斜体
            </ToolButton>
            <ToolButton
              title="把选中的行变成编号列表"
              onClick={() => runToolbar((v, s, e) => prefixSelectedLines(v, s, e, (i) => `${i + 1}. `))}
            >
              <ListOrdered className="size-3" /> 编号
            </ToolButton>
            <ToolButton
              title="把选中的行变成项目符号列表"
              onClick={() => runToolbar((v, s, e) => prefixSelectedLines(v, s, e, () => "- "))}
            >
              <ListIcon className="size-3" /> 列表
            </ToolButton>
            <ToolButton
              title="把选中的行变成引用提示块"
              onClick={() => runToolbar((v, s, e) => prefixSelectedLines(v, s, e, () => "> "))}
            >
              <Quote className="size-3" /> 引用
            </ToolButton>
            <ToolButton
              title="把选中的文字变成链接（再填网址）"
              onClick={() => runToolbar((v, s, e) => wrapSelection(v, s, e, "[", "](https://)"))}
            >
              <Link2 className="size-3" /> 链接
            </ToolButton>
            <ToolButton
              title="在光标处插入一条分隔线"
              onClick={() => runToolbar((v, s, e) => insertBlock(v, s, e, "---"))}
            >
              <Minus className="size-3" /> 分隔线
            </ToolButton>

            <button
              type="button"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
              className="ml-auto inline-flex items-center gap-1 border-[2px] border-black bg-white px-2 py-1 text-[11px] font-black text-black shadow-[2px_2px_0px_0px_#000] transition hover:bg-[var(--neo-accent)] disabled:opacity-60"
            >
              {uploading ? <LoaderCircle className="size-3 animate-spin" /> : <ImagePlus className="size-3" />}
              {uploading ? `上传中 ${uploadProgress}%` : "上传图片"}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept={COS_IMAGE_CONTENT_TYPES.join(",")}
              multiple
              className="hidden"
              onChange={(event) => {
                const files = event.target.files;
                event.currentTarget.value = "";
                if (files && files.length > 0) void handleUploadFiles(files);
              }}
            />
          </div>

          <div className="grid gap-3 lg:grid-cols-2">
            <textarea
              ref={bodyRef}
              value={draft.bodyMd}
              onChange={(event) => patchDraft({ bodyMd: event.target.value })}
              rows={18}
              spellCheck={false}
              placeholder={"直接打字就行：\n\n空一行 = 新段落；\n需要加粗、列表、链接就选中文字点上面的按钮；\n图片用「上传图片」。"}
              className="w-full resize-y border-[3px] border-black bg-[#fffdf7] p-3 text-sm leading-6 text-black outline-none focus:bg-white"
            />

            {/* 实时预览：与前台共用同一份渲染组件，所见即所得 */}
            <div className="min-h-[220px] border-[3px] border-black bg-[#fffdf7] p-3">
              <p className="mb-1 text-[10px] font-black uppercase tracking-[0.16em] text-black/40">
                前台预览
              </p>
              <div className="space-y-1 text-sm leading-7 text-black/80">
                {draft.bodyMd.trim() ? (
                  <ReactMarkdown remarkPlugins={[remarkGfm]} components={troubleshootingMarkdownComponents}>
                    {draft.bodyMd}
                  </ReactMarkdown>
                ) : (
                  <p className="text-xs font-bold text-black/30">（正文为空）</p>
                )}
              </div>
            </div>
          </div>
          <p className="mt-1 text-[10px] font-bold text-black/40">
            不用记语法：选中文字点工具栏即可；空一行 = 新段落；图片用「上传图片」自动插入到光标处。
          </p>
        </div>

        {bodyImages.length > 0 ? (
          <div className="mt-3 border-t-2 border-dashed border-black/20 pt-3">
            <p className="mb-2 text-[10px] font-black uppercase tracking-[0.16em] text-black/50">
              正文图片（{bodyImages.length}）
            </p>
            <div className="flex flex-wrap gap-2">
              {bodyImages.map((url) => (
                <div key={url} className="w-[132px] border-[2px] border-black bg-white">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={withCosImageTransform(url, COS_IMG_THUMB)}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    className="h-[80px] w-full object-cover"
                  />
                  <div className="flex items-center justify-between gap-1 border-t-[2px] border-black px-1 py-0.5">
                    <span className="min-w-0 flex-1 truncate text-[9px] font-bold text-black/50" title={url}>
                      {url.split("/").pop()}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleRemoveImage(url)}
                      className="inline-flex shrink-0 items-center gap-0.5 border border-black bg-[#ffb5c3] px-1 py-0.5 text-[9px] font-black text-black transition hover:bg-[#ff8fa3]"
                    >
                      <Trash2 className="size-2.5" />
                      删除
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        <div className="mt-4 flex flex-wrap items-center gap-2 border-t-4 border-black pt-3">
          <button
            type="button"
            disabled={busy || uploading}
            onClick={handleSave}
            className="inline-flex items-center gap-1.5 border-4 border-black bg-[var(--neo-secondary)] px-4 py-2 text-sm font-black text-black shadow-[4px_4px_0px_0px_#000] transition active:translate-x-[2px] active:translate-y-[2px] active:shadow-none disabled:opacity-60"
          >
            {saving ? <LoaderCircle className="size-4 animate-spin" /> : <Save className="size-4" />}
            {saving ? "保存中…" : "保存"}
          </button>

          <button
            type="button"
            disabled={busy || !draft.id}
            onClick={handleDelete}
            className="inline-flex items-center gap-1.5 border-4 border-black bg-[#ffb5c3] px-3 py-2 text-sm font-black text-black shadow-[4px_4px_0px_0px_#000] transition active:translate-x-[2px] active:translate-y-[2px] active:shadow-none disabled:opacity-40"
          >
            {deleting ? <LoaderCircle className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
            删除条目
          </button>

          <span className="ml-auto text-[10px] font-bold text-black/40">
            保存后前台立即生效（Next 缓存 + 反代缓存都会清）。
          </span>
        </div>
      </section>
    </div>
  );
}
