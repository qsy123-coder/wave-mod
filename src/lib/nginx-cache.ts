import "server-only";

import { promises as fs } from "node:fs";
import { join } from "node:path";

import { logger } from "@/lib/logger";

/**
 * 香港反代缓存目录的主动失效（应用内版本）。
 *
 * 为什么应用自己也要清：`scripts/purge-hk-api-cache.mjs` 只在**每日上传脚本**跑完后
 * 远程 ssh 清一次；后台 `/admin/upload`、`/admin/batch-upload`、编辑/上下架全走
 * Server Action，它们只清得到 Next 那一层。而反代 `location = /api/mods` 是
 * `proxy_cache_valid 200 21600s` + `proxy_ignore_headers Cache-Control`，不清的话
 * 后台刚上架的 mod 在角色分类页最多要等 6 小时（2026-11-30 的具体表现）。
 *
 * 做法与脚本一致：**只删文件、保留目录结构**。nginx 的缓存目录是按 levels=1:2
 * 预先建好的，删掉目录要 reload 才恢复；删文件后下一次请求 MISS，自然回源重建。
 *
 * 只在服务器上生效：由 `NGINX_CACHE_DIR` 打开（本地开发/CI 没有这个变量，直接 no-op）。
 * 这个函数永远不抛错 —— 清缓存失败不该让一次成功的上传显示成失败，只记一条告警。
 */

/**
 * 递归删除 root 下的所有普通文件，保留目录。
 * 返回删掉的文件数；目录不存在或不可读时返回 0。
 */
export async function clearNginxCache(root: string): Promise<number> {
  let entries;
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch {
    // 目录不存在（非自托管环境）、权限不足：当作没有缓存要清
    return 0;
  }

  let removed = 0;
  for (const entry of entries) {
    const full = join(root, entry.name);
    if (entry.isDirectory()) {
      removed += await clearNginxCache(full);
      continue;
    }

    if (!entry.isFile()) continue; // 符号链接等一律不碰

    try {
      // 并发的清理/nginx 自己淘汰同一文件时 unlink 会 ENOENT，忽略即可
      await fs.unlink(full);
      removed += 1;
    } catch {
      // 同上：已经被别人删掉了
    }
  }

  return removed;
}

/**
 * 同一进程内合并重复调用。
 *
 * 批量上传会多次触发 revalidate；一次清理通常几十到几百毫秒，没必要排队重删。
 * 正在清理时又来的调用只记一个「待补跑」，等当前这轮结束再清一次，
 * 避免把清理期间新写进来的条目漏掉。
 */
let purgeInFlight: Promise<void> | null = null;
let purgeQueued = false;

export function purgeNginxCacheBestEffort(): void {
  const dir = process.env.NGINX_CACHE_DIR?.trim();
  if (!dir) return;

  if (purgeInFlight) {
    purgeQueued = true;
    return;
  }

  purgeInFlight = clearNginxCache(dir)
    .catch((error: unknown) => {
      logger.warn("[nginx-cache] 清理反代缓存失败", {
        error: error instanceof Error ? error.message : "unknown",
      });
      return 0;
    })
    .then((removed) => {
      if (removed > 0) {
        logger.debug(`[nginx-cache] 已清理 ${removed} 条反代缓存`);
      }
    })
    .finally(() => {
      purgeInFlight = null;
      if (purgeQueued) {
        purgeQueued = false;
        purgeNginxCacheBestEffort();
      }
    });
}
