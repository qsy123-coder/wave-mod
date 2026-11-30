"use server";

import { revalidatePath, revalidateTag } from "next/cache";

import { z } from "zod";

import { deleteTroubleshootingImageByUrl } from "@/lib/cos/server-objects";
import { execute, queryOne } from "@/lib/db/query";
import { logger } from "@/lib/logger";
import { purgeNginxCacheBestEffort } from "@/lib/nginx-cache";
import { extractImageUrls } from "@/features/troubleshooting/content-source";
import { TROUBLESHOOTING_CACHE_TAG } from "@/features/troubleshooting/data";
import {
  troubleshootingEntryInputSchema,
  type TroubleshootingEntryRow,
} from "@/features/troubleshooting-admin/types";

/**
 * 后台「问题解答」写路径。
 *
 * 访问控制：由 `src/proxy.ts` 统一拦 `/admin/:path*`（Server Action 的 POST 也走
 * 页面路径），与其它 admin action 一致，不在每个 action 里重复判权。
 */

const ENTRY_COLUMNS = `id, category_key, question_no, title, body_md, is_published, created_at, updated_at`;

export type SaveTroubleshootingResult =
  | { ok: true; entry: TroubleshootingEntryRow }
  | { ok: false; error: string };

export type TroubleshootingActionResult = { ok: true } | { ok: false; error: string };

/** 内容变了：清 Next 缓存 + 清香港反代（/troubleshooting 的 HTML 在那边缓存 600 秒） */
function revalidateTroubleshootingContent() {
  revalidateTag(TROUBLESHOOTING_CACHE_TAG, "default");
  revalidatePath("/troubleshooting");
  revalidatePath("/admin/troubleshooting");
  purgeNginxCacheBestEffort();
}

/** 判断 PG 唯一约束冲突（题号重复） */
function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: string }).code === "23505";
}

/**
 * 清理「已从正文移除、且没有任何条目再引用」的 COS 图片。
 *
 * 只在保存 / 删除条目成功之后调用，且失败只告警 —— 内容已经写进库，
 * 不该因为一次 COS 删除失败让管理员以为保存失败。共享图片（同一地址还出现在
 * 其它问答里）会跳过。
 */
async function deleteUnreferencedImages(urls: string[], currentEntryId: string | null) {
  for (const url of urls) {
    if (!url.includes("/troubleshooting/")) continue;

    try {
      const ref = currentEntryId
        ? await queryOne<{ n: number }>(
            `select count(*)::int as n
               from public.troubleshooting_entries
              where id <> $1 and position($2 in body_md) > 0`,
            [currentEntryId, url],
          )
        : await queryOne<{ n: number }>(
            `select count(*)::int as n
               from public.troubleshooting_entries
              where position($1 in body_md) > 0`,
            [url],
          );

      if (Number(ref?.n ?? 0) > 0) continue;

      await deleteTroubleshootingImageByUrl(url);
    } catch (error) {
      logger.warn("[troubleshooting] 清理图片失败（正文已保存，可稍后手动删）", {
        error: error instanceof Error ? error.message : "unknown",
        url,
      });
    }
  }
}

export async function saveTroubleshootingEntry(raw: unknown): Promise<SaveTroubleshootingResult> {
  const parsed = troubleshootingEntryInputSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "参数无效" };
  }

  const { id, categoryKey, questionNo, title, bodyMd, isPublished } = parsed.data;

  try {
    // 更新前先记下旧正文，用「旧图 − 新图」判断哪些图片被移除了
    const before = id
      ? await queryOne<{ body_md: string }>(
          `select body_md from public.troubleshooting_entries where id = $1`,
          [id],
        )
      : null;

    const row = id
      ? await queryOne<TroubleshootingEntryRow>(
          `update public.troubleshooting_entries
              set category_key = $2,
                  question_no = $3,
                  title = $4,
                  body_md = $5,
                  is_published = $6
            where id = $1
        returning ${ENTRY_COLUMNS}`,
          [id, categoryKey, questionNo, title, bodyMd, isPublished],
        )
      : await queryOne<TroubleshootingEntryRow>(
          `insert into public.troubleshooting_entries
             (category_key, question_no, title, body_md, is_published)
           values ($1, $2, $3, $4, $5)
        returning ${ENTRY_COLUMNS}`,
          [categoryKey, questionNo, title, bodyMd, isPublished],
        );

    if (!row) {
      return { ok: false, error: "条目不存在，可能已被删除；请刷新页面后重试。" };
    }

    // 正文里被删掉的图片：没人再引用才真正删 COS 对象
    if (before) {
      const newUrls = new Set(extractImageUrls(bodyMd));
      const removedUrls = extractImageUrls(before.body_md).filter((url) => !newUrls.has(url));
      if (removedUrls.length > 0) {
        await deleteUnreferencedImages(removedUrls, row.id);
      }
    }

    revalidateTroubleshootingContent();
    return { ok: true, entry: row };
  } catch (error) {
    if (isUniqueViolation(error)) {
      return { ok: false, error: `题号 Q${questionNo} 已被其它条目占用，请换一个题号。` };
    }

    return {
      ok: false,
      error: `保存失败：${error instanceof Error ? error.message : "未知错误"}`,
    };
  }
}

export async function deleteTroubleshootingEntry(rawId: string): Promise<TroubleshootingActionResult> {
  const parsed = z.uuid().safeParse(typeof rawId === "string" ? rawId.trim() : "");
  if (!parsed.success) {
    return { ok: false, error: "条目 id 无效" };
  }

  try {
    const before = await queryOne<{ body_md: string }>(
      `select body_md from public.troubleshooting_entries where id = $1`,
      [parsed.data],
    );

    const removed = await execute(`delete from public.troubleshooting_entries where id = $1`, [parsed.data]);
    if (removed === 0) {
      return { ok: false, error: "条目不存在，可能已被删除。" };
    }

    // 条目没了，它引用的图片若没有被其它条目用着，一并清掉
    if (before) {
      await deleteUnreferencedImages(extractImageUrls(before.body_md), null);
    }

    revalidateTroubleshootingContent();
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: `删除失败：${error instanceof Error ? error.message : "未知错误"}`,
    };
  }
}
