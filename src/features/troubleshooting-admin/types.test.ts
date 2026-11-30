import { describe, expect, it } from "vitest";

import { troubleshootingEntryInputSchema } from "@/features/troubleshooting-admin/types";

const valid = {
  bodyMd: "**解决方法**\n\n1. 重装。",
  categoryKey: "installation",
  isPublished: true,
  questionNo: 12,
  title: "安装失败怎么办？",
};

describe("troubleshootingEntryInputSchema", () => {
  it("接受合法输入", () => {
    expect(troubleshootingEntryInputSchema.safeParse(valid).success).toBe(true);
  });

  it("拒绝不存在的分类（防止写进前台永远不显示的孤儿条目）", () => {
    const result = troubleshootingEntryInputSchema.safeParse({ ...valid, categoryKey: "nope" });
    expect(result.success).toBe(false);
  });

  it("题号必须是正整数", () => {
    expect(troubleshootingEntryInputSchema.safeParse({ ...valid, questionNo: 0 }).success).toBe(false);
    expect(troubleshootingEntryInputSchema.safeParse({ ...valid, questionNo: 1.5 }).success).toBe(false);
  });

  it("标题不能为空或全空白", () => {
    expect(troubleshootingEntryInputSchema.safeParse({ ...valid, title: "   " }).success).toBe(false);
  });

  it("正文长度上限 200k", () => {
    expect(
      troubleshootingEntryInputSchema.safeParse({ ...valid, bodyMd: "a".repeat(200_001) }).success,
    ).toBe(false);
  });

  it("id 可选；给了就必须是 uuid", () => {
    expect(troubleshootingEntryInputSchema.safeParse({ ...valid, id: "not-a-uuid" }).success).toBe(false);
    expect(
      troubleshootingEntryInputSchema.safeParse({
        ...valid,
        id: "0d3d9359-0000-4000-8000-000000000000",
      }).success,
    ).toBe(true);
  });
});
