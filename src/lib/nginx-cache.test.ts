import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

// nginx-cache.ts 是 server-only 模块；不拦掉 import 会直接抛。
vi.mock("server-only", () => ({}));

import { clearNginxCache } from "@/lib/nginx-cache";

let roots: string[] = [];

function tempRoot() {
  const root = mkdtempSync(join(tmpdir(), "wavemod-nginx-cache-"));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots) rmSync(root, { force: true, recursive: true });
  roots = [];
});

describe("clearNginxCache", () => {
  // 与 scripts/purge-hk-api-cache.mjs 一致：只删文件、保留目录结构。
  // 目录是 nginx 启动时按 levels=1:2 建好的，删掉要 reload 才能恢复。
  it("删掉所有层级里的文件，但保留子目录", async () => {
    const root = tempRoot();
    mkdirSync(join(root, "6", "af"), { recursive: true });
    writeFileSync(join(root, "6", "af", "hash-a"), "x");
    writeFileSync(join(root, "6", "af", "hash-b"), "x");
    writeFileSync(join(root, "top-level"), "x");

    const removed = await clearNginxCache(root);

    expect(removed).toBe(3);
    expect(existsSync(join(root, "6", "af"))).toBe(true);
    expect(existsSync(join(root, "6", "af", "hash-a"))).toBe(false);
    expect(existsSync(join(root, "top-level"))).toBe(false);
  });

  it("目录不存在时返回 0，不抛错（本地开发没有这个目录）", async () => {
    const missing = join(tmpdir(), `wavemod-missing-${Date.now()}-${Math.random()}`);
    await expect(clearNginxCache(missing)).resolves.toBe(0);
  });
});
