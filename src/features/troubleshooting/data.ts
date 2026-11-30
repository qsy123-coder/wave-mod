import "server-only";

import fs from "node:fs";
import path from "node:path";

import { unstable_cache } from "next/cache";

import { queryRows } from "@/lib/db/query";
import { logger } from "@/lib/logger";
import { buildTroubleshootingMarkdown } from "@/features/troubleshooting/content-source";
import { troubleshootingConfig } from "@/features/troubleshooting/troubleshooting-config";
import type { TroubleshootingEntryRow } from "@/features/troubleshooting-admin/types";

/**
 * 问题解答的读路径。
 *
 * 优先级：**库表 → content/troubleshooting/*.md**。
 *
 * 为什么保留文件兜底：
 *   1. 建表 SQL 还没执行 / 数据库短暂不可用时，页面不能整块空白；
 *   2. 首次部署时表里还没有种子数据，回退到文件等价于「上线前的内容」。
 * 代价是「后台把所有条目都取消发布」也会回退到文件 —— 这个操作实际不存在
 * （后台没有批量下架），真要做时把这里的 `rows.length === 0` 分支去掉即可。
 *
 * 缓存：unstable_cache + tag，默认 1 小时。后台保存/删除会
 * revalidateTag(tag) + revalidatePath("/troubleshooting")，并顺手清香港反代缓存，
 * 所以正常情况下改完立即生效，1 小时只是「没有任何写入」时的兜底。
 */
export const TROUBLESHOOTING_CACHE_TAG = "troubleshooting:content";

const CACHE_REVALIDATE_SECONDS = 3600;

export type TroubleshootingCategoryContent = {
  key: string;
  label: string;
  content: string;
  questionCount: number;
};

const SORTED_CATEGORIES = troubleshootingConfig.categories.slice().sort((a, b) => a.order - b.order);

/** 读取随仓库发布的 Markdown（首次部署 / 数据库不可用时的兜底） */
function readBundledMarkdown(filename: string): string {
  const filePath = path.join(process.cwd(), "content", "troubleshooting", filename);
  return fs.readFileSync(filePath, "utf-8");
}

function categoriesFromFiles(): TroubleshootingCategoryContent[] {
  return SORTED_CATEGORIES.map((cat) => ({
    key: cat.key,
    label: cat.label,
    content: readBundledMarkdown(cat.mdFile),
    questionCount: cat.questionCount,
  }));
}

function categoriesFromRows(rows: TroubleshootingEntryRow[]): TroubleshootingCategoryContent[] {
  return SORTED_CATEGORIES.map((cat) => {
    const entries = rows
      .filter((row) => row.category_key === cat.key)
      .sort((a, b) => a.question_no - b.question_no);

    return {
      key: cat.key,
      label: cat.label,
      content: buildTroubleshootingMarkdown(
        entries.map((entry) => ({
          bodyMd: entry.body_md,
          questionNo: entry.question_no,
          title: entry.title,
        })),
      ),
      questionCount: entries.length,
    };
  }).filter((cat) => cat.content.trim().length > 0);
}

const SELECT_ENTRY_COLUMNS = `id, category_key, question_no, title, body_md, is_published, created_at, updated_at`;

async function loadPublishedCategories(): Promise<TroubleshootingCategoryContent[]> {
  try {
    const rows = await queryRows<TroubleshootingEntryRow>(
      `select ${SELECT_ENTRY_COLUMNS}
         from public.troubleshooting_entries
        where is_published = true
        order by question_no asc`,
    );

    // 表刚建好、还没跑种子脚本：用文件里的现有内容，别让前台空掉
    if (rows.length === 0) {
      logger.warn("[troubleshooting] 库表为空，回退 content/troubleshooting/*.md（是否忘了跑 seed-troubleshooting？）");
      return categoriesFromFiles();
    }

    return categoriesFromRows(rows);
  } catch (error) {
    logger.warn("[troubleshooting] 读取库表失败，回退 content/troubleshooting/*.md", {
      error: error instanceof Error ? error.message : "unknown",
    });
    return categoriesFromFiles();
  }
}

/** 前台读：带缓存，后台写入后由 tag 主动失效 */
export const getTroubleshootingCategories = unstable_cache(
  loadPublishedCategories,
  ["troubleshooting-categories"],
  { revalidate: CACHE_REVALIDATE_SECONDS, tags: [TROUBLESHOOTING_CACHE_TAG] },
);

/**
 * 后台读：**不走缓存**，编辑器里看到的必须是库里的实时状态。
 * 表不存在时返回 `ready: false`，由后台页面提示先执行建表 SQL，而不是抛 500。
 */
export async function getTroubleshootingAdminData(): Promise<{
  entries: TroubleshootingEntryRow[];
  ready: boolean;
  error?: string;
}> {
  try {
    const entries = await queryRows<TroubleshootingEntryRow>(
      `select ${SELECT_ENTRY_COLUMNS}
         from public.troubleshooting_entries
        order by question_no asc`,
    );
    return { entries, ready: true };
  } catch (error) {
    return {
      entries: [],
      error: error instanceof Error ? error.message : "unknown",
      ready: false,
    };
  }
}
