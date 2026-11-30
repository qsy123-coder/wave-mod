import { describe, expect, it } from "vitest";

import {
  insertBlock,
  prefixSelectedLines,
  wrapSelection,
} from "@/features/troubleshooting-admin/markdown-edit";

describe("wrapSelection（加粗 / 链接）", () => {
  it("包住选中的文字，选区保持在被包住的文字上", () => {
    const edit = wrapSelection("前 提高 后", 2, 4, "**");
    expect(edit.text).toBe("前 **提高** 后");
    expect(edit.text.slice(edit.selectionStart, edit.selectionEnd)).toBe("提高");
  });

  it("没有选区时插入占位文字并选中（直接打字即可替换）", () => {
    const edit = wrapSelection("正文", 2, 2, "**");
    expect(edit.text).toBe("正文**文字**");
    expect(edit.text.slice(edit.selectionStart, edit.selectionEnd)).toBe("文字");
  });

  it("链接用不同前后缀", () => {
    const edit = wrapSelection("看这里", 0, 3, "[", "](https://)");
    expect(edit.text).toBe("[看这里](https://)");
  });
});

describe("prefixSelectedLines（列表 / 引用）", () => {
  it("编号列表按非空行递增，空行不编号", () => {
    const value = "第一步\n第二步\n\n第三步";
    const edit = prefixSelectedLines(value, 0, value.length, (i) => `${i + 1}. `);

    expect(edit.text).toBe("1. 第一步\n2. 第二步\n\n3. 第三步");
  });

  it("光标没有选区时只改当前行", () => {
    const value = "一\n二\n三";
    const edit = prefixSelectedLines(value, 2, 2, () => "- ");
    expect(edit.text).toBe("一\n- 二\n三");
  });

  it("引用前缀", () => {
    const edit = prefixSelectedLines("提示", 0, 0, () => "> ");
    expect(edit.text).toBe("> 提示");
  });
});

describe("insertBlock（分隔线）", () => {
  it("前后都有正文时补足空行", () => {
    const edit = insertBlock("上一段\n下一段", 4, 4, "---");
    expect(edit.text).toBe("上一段\n\n---\n\n下一段");
  });

  it("已经在空行处时不重复堆换行", () => {
    const edit = insertBlock("上一段\n\n下一段", 5, 5, "---");
    expect(edit.text).toBe("上一段\n\n---\n\n下一段");
  });

  it("文末插入", () => {
    const edit = insertBlock("正文", 2, 2, "---");
    expect(edit.text).toBe("正文\n\n---");
  });
});
