"use client";

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import {
  ChevronLeft,
  ChevronRight,
  ImageOff,
  ImagePlus,
  LoaderCircle,
  Sparkles,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";

import { setModImagesAction } from "@/actions/admin/mod-image-actions";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { uploadRowImage } from "@/lib/admin/batch-image-upload";
import { isCosStorageUrl } from "@/lib/cos/shared";
import type { AdminMod } from "@/lib/mods";

/**
 * 后台列表的「预览图管理」弹窗。
 *
 * 列表卡片只显示封面，但很多 MOD 有 4–10 张预览图。这里把整条 MOD 的图都列出来，
 * 按分组独立管理：
 * - 主图 `images`（第 0 张就是封面）；
 * - 多变体合并卡的每个变体 `variant_images[label]`。
 *
 * 每组都可以打码、前移/后移、删除、追加上传；打码结果按原下标写回，
 * 排序/删除/追加统一走 `setModImagesAction`（整组替换，服务端校验 COS 地址）。
 */

type ModImagesDialogProps = {
  mod: AdminMod | null;
  /** 正在读取/下载哪张（main:<i> 或 variant:<label>:<i>），用来禁用按钮并显示进度 */
  loadingKey: string | null;
  onOpenChange: (open: boolean) => void;
  /** variant 为空 = 主图 images；否则是 variant_images 里的那个变体 */
  onCensor: (index: number, variant?: string) => void;
  /** 排序 / 删除 / 追加成功后同步回父组件，弹窗不用关掉重开 */
  onImagesUpdated: (images: string[], variant?: string) => void;
};

function imagesOf(mod: AdminMod): string[] {
  const images = mod.images ?? [];
  if (images.length > 0) return images;
  // 没有 images 时 coverImage 就是唯一一张，下标 0 与 setModImagesAction 的语义一致
  return mod.coverImage ? [mod.coverImage] : [];
}

function variantGroupsOf(mod: AdminMod): { label: string; images: string[] }[] {
  return Object.entries(mod.variantImages ?? {})
    .map(([label, images]) => ({ label, images: images ?? [] }))
    .filter((group) => group.images.length > 0);
}

function mainKey(index: number): string {
  return `main:${index}`;
}

function variantKey(label: string, index: number): string {
  return `variant:${label}:${index}`;
}

function operationKey(variant: string | undefined, action: string): string {
  return `${variant ?? "main"}:${action}`;
}

export function ModImagesDialog({
  mod,
  loadingKey,
  onOpenChange,
  onCensor,
  onImagesUpdated,
}: ModImagesDialogProps) {
  const router = useRouter();
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const images = mod ? imagesOf(mod) : [];
  const variantGroups = mod ? variantGroupsOf(mod) : [];
  const total = images.length + variantGroups.reduce((n, g) => n + g.images.length, 0);

  const applyImages = async (
    next: string[],
    variant: string | undefined,
    successMessage: string,
  ) => {
    if (!mod) return;

    const result = await setModImagesAction({ modId: mod.id, variant, images: next });

    if (!result.ok) {
      throw new Error(result.error ?? "更新图片失败");
    }

    onImagesUpdated(result.images ?? next, variant);
    router.refresh();
    toast.success(successMessage);
  };

  const handleMove = async (current: string[], index: number, delta: -1 | 1, variant?: string) => {
    if (!mod || busyKey !== null) return;

    const target = index + delta;
    if (target < 0 || target >= current.length) return;

    const next = [...current];
    [next[index], next[target]] = [next[target], next[index]];

    const key = operationKey(variant, `move:${index}`);
    setBusyKey(key);

    try {
      await applyImages(
        next,
        variant,
        delta === -1 && target === 0 && !variant ? "已设为封面。" : "预览图顺序已更新。",
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "更新图片失败");
    } finally {
      setBusyKey(null);
    }
  };

  const handleDelete = async (current: string[], index: number, variant?: string) => {
    if (!mod || busyKey !== null) return;

    if (!variant && current.length <= 1) {
      toast.error("主图至少保留一张预览图。");
      return;
    }

    const next = current.filter((_, currentIndex) => currentIndex !== index);
    const key = operationKey(variant, `delete:${index}`);
    setBusyKey(key);

    try {
      await applyImages(
        next,
        variant,
        next.length === 0 ? "已清空该变体的预览图，前台会回退到主图。" : "预览图已删除。",
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "删除图片失败");
    } finally {
      setBusyKey(null);
    }
  };

  const handleUpload = async (current: string[], files: FileList, variant?: string) => {
    if (!mod || busyKey !== null) return;

    const fileList = Array.from(files);
    if (fileList.length === 0) return;

    const key = operationKey(variant, "upload");
    setBusyKey(key);
    const loadingToast = toast.loading(`正在上传 ${fileList.length} 张预览图…`);

    try {
      const uploaded: string[] = [];
      for (const [offset, file] of fileList.entries()) {
        const url = await uploadRowImage({
          character: mod.character,
          file,
          index: Math.min(current.length + offset, 19),
          // 每次上传都用新前缀：COS 对象键不带内容哈希，复用同一个 key 时
          // max-age=604800 的缓存会让前台继续看到旧图。
          draftId: crypto.randomUUID(),
        });
        uploaded.push(url);
      }

      const next = [...current, ...uploaded].slice(0, 20);
      await applyImages(next, variant, `已追加 ${uploaded.length} 张预览图。`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "上传预览图失败");
    } finally {
      toast.dismiss(loadingToast);
      setBusyKey(null);
    }
  };

  return (
    <Dialog open={Boolean(mod)} onOpenChange={onOpenChange}>
      {/* DialogContent 自带 `sm:max-w-sm`，必须用同断点的 `sm:max-w-6xl` 覆盖，
          否则弹窗会被锁在 384px —— 缩略图与按钮全部挤成一团（2026-12-06 用户截图）。 */}
      <DialogContent className="max-h-[88vh] w-[calc(100vw-2rem)] max-w-[calc(100vw-2rem)] overflow-y-auto rounded-none border-4 border-black bg-[var(--neo-panel)] p-0 text-black sm:max-w-6xl">
        <DialogHeader className="sticky top-0 z-20 border-b-4 border-black bg-[var(--neo-panel)] px-5 py-4">
          <DialogTitle className="text-xl font-black">预览图管理</DialogTitle>
          <DialogDescription className="text-xs font-bold text-black/65">
            {mod ? `${mod.character} · ${mod.title}` : ""}
            {total > 0 ? ` ｜ 共 ${total} 张` : ""}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4 px-5 py-4">
          {total === 0 ? (
            <div className="flex flex-col items-center gap-3 border-4 border-black bg-white py-14 text-sm font-black text-black/60">
              <ImageOff className="size-8" />
              这条 MOD 没有可编辑的预览图
            </div>
          ) : (
            <>
              <ImageGroup
                title="主图"
                hint="第 1 张是列表封面"
                images={images}
                variant={undefined}
                loadingKey={loadingKey}
                busyKey={busyKey}
                isFirstCover
                onCensor={(index) => onCensor(index)}
                onMove={(index, delta) => void handleMove(images, index, delta)}
                onDelete={(index) => void handleDelete(images, index)}
                onUpload={(files) => void handleUpload(images, files)}
              />

              {variantGroups.map((group) => (
                <ImageGroup
                  key={group.label}
                  title={group.label}
                  hint="该版本自己的预览图"
                  badge="变体"
                  images={group.images}
                  variant={group.label}
                  loadingKey={loadingKey}
                  busyKey={busyKey}
                  onCensor={(index) => onCensor(index, group.label)}
                  onMove={(index, delta) => void handleMove(group.images, index, delta, group.label)}
                  onDelete={(index) => void handleDelete(group.images, index, group.label)}
                  onUpload={(files) => void handleUpload(group.images, files, group.label)}
                />
              ))}
            </>
          )}
        </div>

        <DialogFooter className="sticky bottom-0 z-20 mx-0 mb-0 flex flex-row items-center gap-3 rounded-none border-t-4 border-black bg-[var(--neo-panel)] px-5 py-3">
          <p className="mr-auto text-[11px] font-black text-black/55">
            最多 20 张 · 仅支持腾讯云 COS 图片
          </p>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ImageGroup({
  title,
  hint,
  badge,
  images,
  variant,
  loadingKey,
  busyKey,
  isFirstCover = false,
  onCensor,
  onMove,
  onDelete,
  onUpload,
}: {
  title: string;
  hint: string;
  badge?: string;
  images: string[];
  variant: string | undefined;
  loadingKey: string | null;
  busyKey: string | null;
  isFirstCover?: boolean;
  onCensor: (index: number) => void;
  onMove: (index: number, delta: -1 | 1) => void;
  onDelete: (index: number) => void;
  onUpload: (files: FileList) => void;
}) {
  const uploading = busyKey === operationKey(variant, "upload");

  return (
    <section className="border-4 border-black bg-white shadow-[4px_4px_0_0_#000]">
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b-2 border-black/15 px-3 py-2">
        <span className="text-xs font-black uppercase tracking-[0.14em]">{title}</span>
        {badge ? (
          <span className="border-2 border-black bg-[var(--neo-secondary)] px-1.5 py-0.5 text-[9px] font-black uppercase tracking-[0.12em]">
            {badge}
          </span>
        ) : null}
        <span className="text-[10px] font-bold text-black/45">{hint}</span>
        <span className="ml-auto text-[10px] font-black text-black/55">{images.length} 张</span>
        <label
          className={`inline-flex cursor-pointer items-center gap-1 border-2 border-black bg-[#7de2d1] px-2 py-1 text-[10px] font-black uppercase tracking-[0.12em] shadow-[2px_2px_0_0_#000] transition hover:-translate-y-0.5 ${
            uploading || busyKey !== null ? "pointer-events-none opacity-50" : ""
          }`}
        >
          {uploading ? <LoaderCircle className="size-3 animate-spin" /> : <ImagePlus className="size-3" />}
          {uploading ? "上传中…" : "追加图片"}
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            multiple
            className="hidden"
            disabled={uploading || busyKey !== null}
            onChange={(event) => {
              const files = event.target.files;
              if (files && files.length > 0) onUpload(files);
              event.currentTarget.value = "";
            }}
          />
        </label>
      </header>

      {images.length === 0 ? (
        <p className="px-3 py-6 text-center text-xs font-bold text-black/50">
          该变体没有独立图片，前台会回退到主图。
        </p>
      ) : (
        <div className="grid grid-cols-2 gap-3 p-3 sm:grid-cols-3 lg:grid-cols-4">
          {images.map((url, index) => {
            const censorBusy = loadingKey === (variant ? variantKey(variant, index) : mainKey(index));
            const busy =
              censorBusy ||
              busyKey === operationKey(variant, `move:${index}`) ||
              busyKey === operationKey(variant, `delete:${index}`);

            return (
              <ImageTile
                key={`${variant ?? "main"}:${url}:${index}`}
                url={url}
                index={index}
                isCover={isFirstCover && index === 0}
                busy={busy}
                canMoveLeft={index > 0}
                canMoveRight={index < images.length - 1}
                canDelete={variant !== undefined || images.length > 1}
                disabled={busyKey !== null}
                onCensor={() => onCensor(index)}
                onMoveLeft={() => onMove(index, -1)}
                onMoveRight={() => onMove(index, 1)}
                onDelete={() => onDelete(index)}
              />
            );
          })}
        </div>
      )}
    </section>
  );
}

function ImageTile({
  url,
  index,
  isCover,
  busy,
  canMoveLeft,
  canMoveRight,
  canDelete,
  disabled,
  onCensor,
  onMoveLeft,
  onMoveRight,
  onDelete,
}: {
  url: string;
  index: number;
  isCover: boolean;
  busy: boolean;
  canMoveLeft: boolean;
  canMoveRight: boolean;
  canDelete: boolean;
  disabled: boolean;
  onCensor: () => void;
  onMoveLeft: () => void;
  onMoveRight: () => void;
  onDelete: () => void;
}) {
  return (
    <div className="relative min-w-0 overflow-hidden border-2 border-black bg-[#fff8ef] shadow-[3px_3px_0_0_#000]">
      <div className="relative aspect-[4/3] overflow-hidden border-b-2 border-black bg-black">
        {/* 预览图可能来自 COS / OSS / 占位图，next/image 的 remotePatterns 覆盖不全，
            这里用原生 img 展示，不做优化 */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={url}
          alt={`预览图 ${index + 1}`}
          loading="lazy"
          decoding="async"
          className="h-full w-full object-cover"
        />
        <span className="absolute left-1.5 top-1.5 border-2 border-black bg-[#ffd84f] px-1.5 py-0.5 text-[10px] font-black uppercase tracking-[0.1em] shadow-[1px_1px_0_0_#000]">
          {isCover ? "封面" : `图 ${index + 1}`}
        </span>
        <IconButton
          title={canDelete ? "删除这张" : "主图至少保留一张"}
          disabled={disabled || busy || !canDelete}
          onClick={onDelete}
          danger
          className="absolute right-1.5 top-1.5"
        >
          <Trash2 className="size-3" />
        </IconButton>
      </div>

      <div className="flex items-center gap-1 p-1.5">
        <IconButton title="前移" disabled={disabled || busy || !canMoveLeft} onClick={onMoveLeft}>
          <ChevronLeft className="size-3.5" />
        </IconButton>
        <IconButton title="后移" disabled={disabled || busy || !canMoveRight} onClick={onMoveRight}>
          <ChevronRight className="size-3.5" />
        </IconButton>
        <button
          type="button"
          disabled={disabled || busy}
          title={isCosStorageUrl(url) ? "给这张图打码" : "这张不是 COS 图，无法打码"}
          onClick={onCensor}
          className="ml-auto inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap border-2 border-black bg-white px-2 text-[10px] font-black uppercase tracking-[0.08em] shadow-[2px_2px_0_0_#000] transition hover:-translate-y-0.5 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {busy ? <LoaderCircle className="size-3 animate-spin" /> : <Sparkles className="size-3" />}
          打码
        </button>
      </div>
    </div>
  );
}

function IconButton({
  title,
  disabled,
  onClick,
  danger = false,
  className = "",
  children,
}: {
  title: string;
  disabled: boolean;
  onClick: () => void;
  danger?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      disabled={disabled}
      onClick={onClick}
      className={`flex size-7 items-center justify-center border-2 border-black shadow-[2px_2px_0_0_#000] transition hover:-translate-y-0.5 disabled:cursor-not-allowed disabled:opacity-30 ${
        danger ? "bg-[#ffb5c3]" : "bg-white"
      } ${className}`}
    >
      {children}
    </button>
  );
}
