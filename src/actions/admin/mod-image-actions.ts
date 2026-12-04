"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { isCosStorageUrl } from "@/lib/cos/shared";
import { execute, queryOne } from "@/lib/db/query";
import { logger } from "@/lib/logger";
import { revalidatePublicModCaches } from "@/lib/mod-cache";

const replaceImageSchema = z.object({
  modId: z.uuid("无效的 MOD ID"),
  imageIndex: z.number().int().min(0).max(19),
  imageUrl: z.url("图片地址格式不正确"),
});

const replaceVariantImageSchema = z.object({
  modId: z.uuid("无效的 MOD ID"),
  variant: z.string().min(1, "缺少变体名"),
  imageIndex: z.number().int().min(0).max(19),
  imageUrl: z.url("图片地址格式不正确"),
});

const setImagesSchema = z.object({
  modId: z.uuid("无效的 MOD ID"),
  /** 为空 = 主图 `images`；否则是 `variant_images` 里的那个变体 */
  variant: z.string().trim().min(1, "缺少变体名").max(80).optional(),
  images: z.array(z.url("图片地址格式不正确")).max(20, "最多 20 张预览图"),
});

export type ReplaceModImageResult = {
  ok: boolean;
  error?: string;
  images?: string[];
};

/**
 * 把某条 mod 的 images[index] 换成新的 COS 图片地址。
 * 只允许 COS 公开地址，避免后台把任意 URL 写进库。
 */
export async function replaceModImageAction(input: unknown): Promise<ReplaceModImageResult> {
  const parsed = replaceImageSchema.safeParse(input);

  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "参数无效" };
  }

  const { modId, imageIndex, imageUrl } = parsed.data;

  if (!isCosStorageUrl(imageUrl)) {
    return { ok: false, error: "只允许写入腾讯云 COS 图片地址" };
  }

  try {
    const row = await queryOne<{ images: string[] | null }>(
      "select images from public.mods where id = $1",
      [modId],
    );

    if (!row) {
      return { ok: false, error: "MOD 不存在" };
    }

    const images = [...(row.images ?? [])];

    if (imageIndex > images.length) {
      return { ok: false, error: "图片序号超出范围" };
    }

    if (imageIndex === images.length) {
      images.push(imageUrl);
    } else {
      images[imageIndex] = imageUrl;
    }

    await execute(
      "update public.mods set images = $1::text[], updated_at = now() where id = $2",
      [images, modId],
    );

    revalidatePublicModCaches(modId);
    revalidatePath("/admin/mods");

    return { ok: true, images };
  } catch (error) {
    logger.error("[admin] replaceModImage failed", {
      modId,
      error: error instanceof Error ? error.message : "unknown",
    });
    return {
      ok: false,
      error: `更新图片失败：${error instanceof Error ? error.message : "未知错误"}`,
    };
  }
}

/**
 * 整组替换预览图 —— 后台「预览图管理」的删除 / 排序 / 追加都走这一条。
 *
 * - `variant` 省略：替换主图 `images`（第 0 张就是封面），至少保留 1 张；
 * - `variant` 有值：替换 `variant_images[variant]`，传空数组 = 删除这个变体的图组，
 *   前台回退到主图（版本按钮本身由 `drive_links[].variant` 决定，不受影响）。
 *
 * 新加入的图只允许腾讯云 COS 公开地址；原有的非 COS 图允许保留（删除 / 排序老图
 * 不会被误拦），避免后台把任意新 URL 写进库。
 */
export async function setModImagesAction(input: unknown): Promise<ReplaceModImageResult> {
  const parsed = setImagesSchema.safeParse(input);

  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "参数无效" };
  }

  const { modId, variant, images } = parsed.data;

  if (!variant && images.length === 0) {
    return { ok: false, error: "主图至少保留一张预览图" };
  }

  try {
    const row = await queryOne<{
      images: string[] | null;
      variant_images: Record<string, string[]> | null;
    }>("select images, variant_images from public.mods where id = $1", [modId]);

    if (!row) {
      return { ok: false, error: "MOD 不存在" };
    }

    // 已有图允许保留（老数据里可能有非 COS 的占位图 / OSS 图），新加入的图必须是 COS。
    // 这样删除 / 排序老图不会被误拦，又不会让后台把任意 URL 写进库。
    const current = variant ? (row.variant_images?.[variant] ?? []) : (row.images ?? []);
    const allowed = new Set(current);
    if (!images.every((url) => isCosStorageUrl(url) || allowed.has(url))) {
      return { ok: false, error: "只允许写入腾讯云 COS 图片地址" };
    }

    if (variant) {
      const variantImages: Record<string, string[]> = { ...(row.variant_images ?? {}) };
      if (images.length === 0) {
        delete variantImages[variant];
      } else {
        variantImages[variant] = images;
      }

      await execute(
        "update public.mods set variant_images = $1::jsonb, updated_at = now() where id = $2",
        [JSON.stringify(variantImages), modId],
      );
    } else {
      // 封面换了：旧的宽高立刻作废。留着它们会让瀑布流继续按旧图比例排版，
      // 横图被套进竖框、上下留黑边（见 publicModColumns 的 cover_source 判断）。
      await execute(
        `update public.mods
            set images = $1::text[],
                cover_width = null,
                cover_height = null,
                cover_source = null,
                updated_at = now()
          where id = $2`,
        [images, modId],
      );
    }

    revalidatePublicModCaches(modId);
    revalidatePath("/admin/mods");

    return { ok: true, images };
  } catch (error) {
    logger.error("[admin] setModImagesAction failed", {
      modId,
      variant,
      error: error instanceof Error ? error.message : "unknown",
    });
    return {
      ok: false,
      error: `更新图片失败：${error instanceof Error ? error.message : "未知错误"}`,
    };
  }
}

/**
 * 把某条 mod 的 `variant_images[variant][imageIndex]` 换成新的 COS 图片地址。
 *
 * 同帖多变体合并卡（见 .mod-groups.json 变体合并）的图存在 `variant_images`，
 * 不在 `images`；后台预览图打码要能覆盖每个变体自己的图，就需要这条动作。
 * 只允许 COS 公开地址，避免后台把任意 URL 写进库。
 */
export async function replaceVariantImageAction(input: unknown): Promise<ReplaceModImageResult> {
  const parsed = replaceVariantImageSchema.safeParse(input);

  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "参数无效" };
  }

  const { modId, variant, imageIndex, imageUrl } = parsed.data;

  if (!isCosStorageUrl(imageUrl)) {
    return { ok: false, error: "只允许写入腾讯云 COS 图片地址" };
  }

  try {
    const row = await queryOne<{ variant_images: Record<string, string[]> | null }>(
      "select variant_images from public.mods where id = $1",
      [modId],
    );

    if (!row) {
      return { ok: false, error: "MOD 不存在" };
    }

    const variantImages: Record<string, string[]> = { ...(row.variant_images ?? {}) };
    const images = [...(variantImages[variant] ?? [])];

    if (imageIndex > images.length) {
      return { ok: false, error: "图片序号超出范围" };
    }

    if (imageIndex === images.length) {
      images.push(imageUrl);
    } else {
      images[imageIndex] = imageUrl;
    }
    variantImages[variant] = images;

    await execute(
      "update public.mods set variant_images = $1::jsonb, updated_at = now() where id = $2",
      [JSON.stringify(variantImages), modId],
    );

    revalidatePublicModCaches(modId);
    revalidatePath("/admin/mods");

    return { ok: true, images };
  } catch (error) {
    logger.error("[admin] replaceVariantImage failed", {
      modId,
      variant,
      error: error instanceof Error ? error.message : "unknown",
    });
    return {
      ok: false,
      error: `更新变体图片失败：${error instanceof Error ? error.message : "未知错误"}`,
    };
  }
}
