import { beforeEach, describe, expect, it, vi } from "vitest";

// 这些模块都要拦：测试跑在 node 环境，且不碰真库 / 真 COS / 真缓存
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  unstable_cache: (fn: unknown) => fn,
}));

const db = vi.hoisted(() => ({
  execute: vi.fn(),
  queryOne: vi.fn(),
  queryRows: vi.fn(),
}));
vi.mock("@/lib/db/query", () => db);

const nginx = vi.hoisted(() => ({ purgeNginxCacheBestEffort: vi.fn() }));
vi.mock("@/lib/nginx-cache", () => nginx);

const cos = vi.hoisted(() => ({ deleteTroubleshootingImageByUrl: vi.fn() }));
vi.mock("@/lib/cos/server-objects", () => cos);

import { revalidatePath, revalidateTag } from "next/cache";

import {
  deleteTroubleshootingEntry,
  saveTroubleshootingEntry,
} from "@/actions/admin/troubleshooting-actions";

const IMAGE_URL =
  "https://wave-mod-preview-1327973389.cos.ap-guangzhou.myqcloud.com/troubleshooting/q12/abc/image.webp";

function row(overrides: Record<string, unknown> = {}) {
  return {
    body_md: "**解决方法**\n\n1. 重装。",
    category_key: "installation",
    created_at: "2026-11-30T00:00:00.000Z",
    id: "0d3d9359-0000-4000-8000-000000000000",
    is_published: true,
    question_no: 12,
    title: "安装失败怎么办？",
    updated_at: "2026-11-30T00:00:00.000Z",
    ...overrides,
  };
}

const input = {
  bodyMd: "**解决方法**\n\n1. 重装。",
  categoryKey: "installation",
  isPublished: true,
  questionNo: 12,
  title: "安装失败怎么办？",
};

beforeEach(() => {
  vi.clearAllMocks();
  db.queryOne.mockReset();
  db.execute.mockReset();
  cos.deleteTroubleshootingImageByUrl.mockResolvedValue(undefined);
});

describe("saveTroubleshootingEntry", () => {
  it("新建：写入并触发 Next / 反代缓存失效", async () => {
    db.queryOne.mockResolvedValueOnce(row());

    const result = await saveTroubleshootingEntry(input);

    expect(result.ok).toBe(true);
    expect(db.queryOne).toHaveBeenCalledTimes(1);
    expect(revalidateTag).toHaveBeenCalledWith("troubleshooting:content", "default");
    expect(revalidatePath).toHaveBeenCalledWith("/troubleshooting");
    expect(revalidatePath).toHaveBeenCalledWith("/admin/troubleshooting");
    expect(nginx.purgeNginxCacheBestEffort).toHaveBeenCalled();
  });

  it("保存失败时不做任何缓存失效", async () => {
    db.queryOne.mockRejectedValueOnce(Object.assign(new Error("boom"), { code: "23505" }));

    const result = await saveTroubleshootingEntry(input);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("Q12");
    expect(revalidateTag).not.toHaveBeenCalled();
    expect(nginx.purgeNginxCacheBestEffort).not.toHaveBeenCalled();
  });

  it("更新：正文里删掉的图片，没人引用时删 COS 对象", async () => {
    db.queryOne
      .mockResolvedValueOnce({ body_md: `前\n\n![](${IMAGE_URL})\n\n后` }) // 旧正文
      .mockResolvedValueOnce(row({ body_md: "前\n\n后" })) // update returning
      .mockResolvedValueOnce({ n: 0 }); // 其它条目的引用数

    const result = await saveTroubleshootingEntry({
      ...input,
      bodyMd: "前\n\n后",
      id: row().id,
    });

    expect(result.ok).toBe(true);
    expect(cos.deleteTroubleshootingImageByUrl).toHaveBeenCalledWith(IMAGE_URL);
  });

  it("图片还被别的条目引用时不删 COS 对象", async () => {
    db.queryOne
      .mockResolvedValueOnce({ body_md: `前\n\n![](${IMAGE_URL})` })
      .mockResolvedValueOnce(row({ body_md: "前" }))
      .mockResolvedValueOnce({ n: 2 });

    await saveTroubleshootingEntry({ ...input, bodyMd: "前", id: row().id });

    expect(cos.deleteTroubleshootingImageByUrl).not.toHaveBeenCalled();
  });

  it("COS 删除失败不影响保存结果", async () => {
    db.queryOne
      .mockResolvedValueOnce({ body_md: `![](${IMAGE_URL})` })
      .mockResolvedValueOnce(row({ body_md: "" }))
      .mockResolvedValueOnce({ n: 0 });
    cos.deleteTroubleshootingImageByUrl.mockRejectedValueOnce(new Error("cos down"));

    const result = await saveTroubleshootingEntry({ ...input, bodyMd: "", id: row().id });

    expect(result.ok).toBe(true);
  });
});

describe("deleteTroubleshootingEntry", () => {
  it("删除条目后清理它引用且无人共享的图片", async () => {
    db.queryOne
      .mockResolvedValueOnce({ body_md: `![](${IMAGE_URL})` }) // 旧正文
      .mockResolvedValueOnce({ n: 0 }); // 清图片时查引用
    db.execute.mockResolvedValueOnce(1);

    const result = await deleteTroubleshootingEntry(row().id);

    expect(result.ok).toBe(true);
    expect(cos.deleteTroubleshootingImageByUrl).toHaveBeenCalledWith(IMAGE_URL);
    expect(revalidateTag).toHaveBeenCalledWith("troubleshooting:content", "default");
  });

  it("条目不存在时返回错误且不失效缓存", async () => {
    db.queryOne.mockResolvedValueOnce(null);
    db.execute.mockResolvedValueOnce(0);

    const result = await deleteTroubleshootingEntry(row().id);

    expect(result.ok).toBe(false);
    expect(revalidateTag).not.toHaveBeenCalled();
  });

  it("非法 id 直接拒绝", async () => {
    const result = await deleteTroubleshootingEntry("not-a-uuid");
    expect(result.ok).toBe(false);
    expect(db.execute).not.toHaveBeenCalled();
  });
});
