"use client";

import { useState } from "react";
import { Layers, LoaderCircle } from "lucide-react";
import { toast } from "sonner";

import { mergeModsAction } from "@/actions/admin/merge-mods-action";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { AdminMod } from "@/lib/mods";

/**
 * 后台「合并卡片」弹窗。
 *
 * 把同一帖子拆出来的多张卡合并成一张多变体卡：
 * - 选一张主卡片，保留它的标题 / 角色 / 描述；
 * - 其余卡片各自的预览图变成 `variant_images[label]`，网盘链接打上 `variant` 标签；
 * - 合并完成后其余卡片**下架**（不删除），可在「草稿」筛选里恢复。
 *
 * 已经是合并卡（自带 ≥2 个版本）的记录保留原变体标签，只把整组并进来。
 */

type MergeModsDialogProps = {
  /** 按勾选顺序排列（第一张默认作为主卡片） */
  mods: AdminMod[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onMerged: (labels: string[]) => void;
};

function variantLabelsOf(mod: AdminMod): string[] {
  const labels = new Set<string>();
  for (const link of mod.driveLinks ?? []) {
    if (link.variant?.trim()) labels.add(link.variant.trim());
  }
  for (const label of Object.keys(mod.variantImages ?? {})) {
    if (label.trim()) labels.add(label.trim());
  }
  return [...labels];
}

export function MergeModsDialog({ mods, open, onOpenChange, onMerged }: MergeModsDialogProps) {
  const [baseId, setBaseId] = useState(() => mods[0]?.id ?? "");
  const [labels, setLabels] = useState<Record<string, string>>(() =>
    Object.fromEntries(mods.map((mod) => [mod.id, mod.title])),
  );
  const [submitting, setSubmitting] = useState(false);

  const characters = [...new Set(mods.map((mod) => mod.character.trim()).filter(Boolean))];
  const mixedCharacters = characters.length > 1;
  const effectiveBaseId = mods.some((mod) => mod.id === baseId) ? baseId : (mods[0]?.id ?? "");

  const handleSubmit = async () => {
    if (mixedCharacters || submitting) return;

    setSubmitting(true);
    const loadingToast = toast.loading("正在合并卡片…");

    try {
      const result = await mergeModsAction({
        baseId: effectiveBaseId,
        variants: mods.map((mod) => ({
          id: mod.id,
          label: labels[mod.id]?.trim() || undefined,
        })),
      });

      if (!result.ok) {
        throw new Error(result.error);
      }

      toast.success(`已合并为 ${result.labels.length} 个版本：${result.labels.join(" / ")}`);
      onMerged(result.labels);
      onOpenChange(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "合并失败");
    } finally {
      toast.dismiss(loadingToast);
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[86vh] max-w-3xl overflow-y-auto border-4 border-black bg-[var(--neo-panel)] p-5 text-black">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-xl font-black">
            <Layers className="size-5" />
            合并 MOD 卡片
          </DialogTitle>
          <DialogDescription className="text-sm font-bold text-black/70">
            选一张主卡片，其余卡片的预览图和网盘链接会并入，并按变体分别保存。
          </DialogDescription>
        </DialogHeader>

        {mixedCharacters ? (
          <div className="border-4 border-black bg-[#ffb5c3] px-4 py-3 text-sm font-black shadow-[4px_4px_0_0_#000]">
            只能合并同一角色下的 MOD（当前：{characters.join(" / ")}）。请分批选择。
          </div>
        ) : null}

        <div className="flex flex-col gap-3">
          {mods.map((mod, index) => {
            const existingLabels = variantLabelsOf(mod);
            const isMerged = existingLabels.length >= 2;
            const isBase = mod.id === effectiveBaseId;

            return (
              <div
                key={mod.id}
                className={`flex flex-col gap-3 border-4 border-black p-3 shadow-[4px_4px_0_0_#000] sm:flex-row sm:items-center ${
                  isBase ? "bg-[#fff8ef]" : "bg-white"
                }`}
              >
                <label className="flex shrink-0 cursor-pointer items-center gap-2 text-xs font-black uppercase tracking-[0.12em]">
                  <input
                    type="radio"
                    name="merge-base"
                    value={mod.id}
                    checked={isBase}
                    onChange={() => setBaseId(mod.id)}
                    disabled={submitting}
                    className="size-4 accent-black"
                  />
                  {isBase ? "主卡片" : `源 ${index + 1}`}
                </label>

                {/* 缩略图可能来自 COS / OSS / 占位图，next/image 的 remotePatterns 覆盖不全 */}
                <div className="relative size-16 shrink-0 overflow-hidden border-2 border-black bg-[#ffd84f]">
                  {mod.coverImage ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={mod.coverImage}
                      alt={mod.title}
                      loading="lazy"
                      decoding="async"
                      className="h-full w-full object-cover"
                    />
                  ) : null}
                </div>

                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-black" title={mod.title}>
                    {mod.title}
                  </p>
                  <p className="mt-0.5 text-[11px] font-bold text-black/55">
                    {mod.character} · {mod.images?.length ?? 0} 张图 ·{" "}
                    {mod.driveLinks?.length ?? 0} 条网盘链接
                    {isMerged ? ` · 已是 ${existingLabels.length} 个版本的合并卡` : ""}
                  </p>
                </div>

                <div className="w-full shrink-0 sm:w-52">
                  <label className="mb-1 block text-[10px] font-black uppercase tracking-[0.12em] text-black/60">
                    变体标签
                  </label>
                  <input
                    type="text"
                    value={labels[mod.id] ?? ""}
                    disabled={submitting || isMerged}
                    onChange={(event) =>
                      setLabels((current) => ({ ...current, [mod.id]: event.target.value }))
                    }
                    placeholder="例如：Slim SFW"
                    className="w-full border-2 border-black px-2 py-1.5 text-xs font-black text-black shadow-[2px_2px_0_0_#000] outline-none disabled:bg-black/10 disabled:text-black/50"
                  />
                  {isMerged ? (
                    <p className="mt-1 text-[10px] font-bold text-black/50">
                      已是合并卡，保留原有版本标签
                    </p>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>

        <div className="border-4 border-black bg-[#ffd84f] px-4 py-3 text-xs font-black leading-6 shadow-[4px_4px_0_0_#000]">
          合并后：主卡片保留标题 / 角色 / 描述，所有网盘链接打上版本标签；其余卡片会
          <strong>下架但不删除</strong>，可在「草稿」筛选里重新上线。
        </div>

        <DialogFooter className="sticky bottom-0 -mx-5 mt-1 border-t-4 border-black bg-[var(--neo-panel)] px-5 py-3">
          <Button
            type="button"
            variant="outline"
            disabled={submitting}
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
          <Button
            type="button"
            disabled={submitting || mixedCharacters || mods.length < 2}
            onClick={() => void handleSubmit()}
          >
            {submitting ? <LoaderCircle className="size-4 animate-spin" /> : <Layers className="size-4" />}
            {submitting ? "合并中…" : `合并 ${mods.length} 张卡片`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
