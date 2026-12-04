"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { buildMergedVariantCard, type MergeModInput } from "@/lib/admin/merge-mods";
import { queryRows, withTransaction } from "@/lib/db/query";
import { logger } from "@/lib/logger";
import { revalidatePublicModCaches } from "@/lib/mod-cache";
import type { DriveLink } from "@/lib/mods-domain/types";

/**
 * 后台把多张 mod 卡片合并成一张多变体卡。
 *
 * 写库口径与每日脚本的合并分支一致：
 * - 主卡片保留 title / character，写入带 `variant` 标签的 `drive_links`
 *   与按变体分组的 `variant_images`；
 * - 其余卡片只下架（`is_published = false`），**不删除** —— 合并错了可以在
 *   「草稿」筛选里重新上线，数据不会丢。
 *
 * 整个合并放在一个事务里：要么主卡与下架同时生效，要么全部回滚。
 */

const mergeSchema = z.object({
  baseId: z.uuid("无效的主卡片 ID。"),
  variants: z
    .array(
      z.object({
        id: z.uuid("无效的 MOD ID。"),
        label: z.string().trim().max(80, "变体标签最多 80 个字符").optional(),
      }),
    )
    .min(1, "至少需要一张卡片。")
    .max(20, "一次最多合并 20 张卡片。"),
});

export type MergeModsResult = { ok: true; labels: string[] } | { ok: false; error: string };

type MergeRow = {
  id: string;
  title: string;
  character: string;
  game_key: string;
  images: string[] | null;
  drive_links: unknown;
  variant_images: unknown;
  nsfw: boolean;
};

export async function mergeModsAction(input: unknown): Promise<MergeModsResult> {
  const parsed = mergeSchema.safeParse(input);

  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "合并参数无效。" };
  }

  const baseId = parsed.data.baseId;
  // 去重但保留用户选择顺序（顺序决定前台版本按钮顺序）
  const variants = parsed.data.variants.filter(
    (variant, index, list) => list.findIndex((item) => item.id === variant.id) === index,
  );
  const ids = variants.map((variant) => variant.id);

  if (!ids.includes(baseId)) {
    return { ok: false, error: "主卡片必须在合并列表里。" };
  }

  if (ids.length < 2) {
    return { ok: false, error: "至少选择两张卡片才能合并。" };
  }

  try {
    const rows = await queryRows<MergeRow>(
      `select id, title, character, game_key, images, drive_links, variant_images, nsfw
         from public.mods
        where id = any($1::uuid[])`,
      [ids],
    );

    if (rows.length !== ids.length) {
      return { ok: false, error: "部分卡片不存在，请刷新页面后重试。" };
    }

    const byId = new Map(rows.map((row) => [row.id, row]));
    // 主卡片排第一 —— buildMergedVariantCard 用 rows[0] 当封面与默认版本
    const ordered = [byId.get(baseId)!, ...ids.filter((id) => id !== baseId).map((id) => byId.get(id)!)];

    const characters = [...new Set(ordered.map((row) => row.character.trim()).filter(Boolean))];
    if (characters.length > 1) {
      return { ok: false, error: `只能合并同一角色下的 MOD（当前：${characters.join(" / ")}）。` };
    }

    const gameKeys = [...new Set(ordered.map((row) => row.game_key).filter(Boolean))];
    if (gameKeys.length > 1) {
      return { ok: false, error: "只能合并同一游戏下的 MOD。" };
    }

    const merged = buildMergedVariantCard(
      ordered.map(
        (row): MergeModInput => ({
          id: row.id,
          title: row.title,
          images: row.images ?? [],
          driveLinks: (row.drive_links as DriveLink[]) ?? [],
          variantImages: (row.variant_images as Record<string, string[]>) ?? {},
          label: variants.find((variant) => variant.id === row.id)?.label,
        }),
      ),
    );

    if (merged.labels.length < 2) {
      return { ok: false, error: "合并后至少需要两个不同的版本标签，请检查所选卡片。" };
    }

    const sourceIds = ordered.slice(1).map((row) => row.id);
    const nsfw = ordered.some((row) => row.nsfw);
    // 封面真的换了（主卡原本没图、退到别的卡）才清掉旧尺寸；
    // 否则保留库内尺寸，首帧排版不用重算。
    const coverChanged =
      merged.images.join("\u0000") !== (ordered[0].images ?? []).filter(Boolean).join("\u0000");
    const coverResetSql = coverChanged
      ? ", cover_width = null, cover_height = null, cover_source = null"
      : "";

    await withTransaction(async (client) => {
      await client.query(
        `update public.mods
            set images = $2::text[],
                drive_links = $3::jsonb,
                variant_images = $4::jsonb,
                nsfw = $5,
                updated_at = now()${coverResetSql}
          where id = $1`,
        [baseId, merged.images, JSON.stringify(merged.driveLinks), JSON.stringify(merged.variantImages), nsfw],
      );

      // 源卡片下架而不是删除：合并错了还能在草稿里恢复（与每日脚本一致）
      await client.query(
        `update public.mods
            set is_published = false,
                updated_at = now()
          where id = any($1::uuid[])`,
        [sourceIds],
      );
    });

    for (const id of ids) {
      revalidatePublicModCaches(id);
    }
    revalidatePath("/admin/mods");

    logger.info("[admin] mergeModsAction completed", {
      baseId,
      mergedCount: ids.length,
      labels: merged.labels,
    });

    return { ok: true, labels: merged.labels };
  } catch (error) {
    logger.error("[admin] mergeModsAction failed", {
      baseId,
      error: error instanceof Error ? error.message : "unknown",
    });
    return { ok: false, error: `合并失败：${error instanceof Error ? error.message : "未知错误"}` };
  }
}
