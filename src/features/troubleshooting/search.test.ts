import { describe, expect, it } from "vitest";

import {
  buildSnippet,
  filterCategories,
  matchesQuestion,
  normalizeQuery,
  splitHighlight,
  type SearchableCategory,
  type SearchableQuestion,
} from "./search";

const qa = (id: string, title: string, markdown = ""): SearchableQuestion => ({
  id,
  title,
  markdown,
});

describe("normalizeQuery", () => {
  it("去掉首尾空白并转小写", () => {
    expect(normalizeQuery("  DX12 ")).toBe("dx12");
    expect(normalizeQuery("闪退")).toBe("闪退");
  });

  it("全空白得到空串", () => {
    expect(normalizeQuery("   ")).toBe("");
  });
});

describe("matchesQuestion", () => {
  const item = qa("Q2", "解压不了？", "按解压教程操作");

  it("命中标题", () => {
    expect(matchesQuestion(item, "解压")).toBe(true);
  });

  it("命中正文", () => {
    expect(matchesQuestion(item, "教程")).toBe(true);
  });

  it("大小写不敏感", () => {
    expect(matchesQuestion(qa("Q9", "缺少 C++ 运行库"), "c++")).toBe(true);
  });

  it("没命中返回 false", () => {
    expect(matchesQuestion(item, "显卡驱动")).toBe(false);
  });

  it("空查询视为全部命中", () => {
    expect(matchesQuestion(item, "")).toBe(true);
  });
});

describe("filterCategories", () => {
  const categories: SearchableCategory[] = [
    { key: "a", label: "安装", questions: [qa("Q1", "安装失败"), qa("Q2", "闪退")] },
    { key: "b", label: "贴图", questions: [qa("Q3", "贴图发白")] },
  ];

  it("空查询原样返回", () => {
    expect(filterCategories(categories, "  ")).toBe(categories);
  });

  it("只保留命中的 Q&A，并丢掉空分类", () => {
    const result = filterCategories(categories, "闪退");
    expect(result).toHaveLength(1);
    expect(result[0].key).toBe("a");
    expect(result[0].questions.map((q) => q.id)).toEqual(["Q2"]);
  });

  it("保持原有分类与题目顺序", () => {
    const result = filterCategories(categories, "装");
    expect(result.map((cat) => cat.key)).toEqual(["a"]);
    expect(result[0].questions.map((q) => q.id)).toEqual(["Q1"]);
  });

  it("全都没有命中时返回空数组", () => {
    expect(filterCategories(categories, "完全不存在的词")).toEqual([]);
  });
});

describe("splitHighlight", () => {
  it("切出命中片段，大小写不敏感", () => {
    expect(splitHighlight("先装 C++ 运行库", "c++")).toEqual([
      { text: "先装 ", match: false },
      { text: "C++", match: true },
      { text: " 运行库", match: false },
    ]);
  });

  it("多处命中都切出来", () => {
    expect(splitHighlight("闪退，还是闪退", "闪退")).toEqual([
      { text: "闪退", match: true },
      { text: "，还是", match: false },
      { text: "闪退", match: true },
    ]);
  });

  it("查询词按字面量处理，不当正则", () => {
    expect(splitHighlight("价格 (a+b)", "(a+b)")).toEqual([
      { text: "价格 ", match: false },
      { text: "(a+b)", match: true },
    ]);
  });

  it("没有查询词 / 没有命中时返回整段", () => {
    expect(splitHighlight("普通文本", "")).toEqual([{ text: "普通文本", match: false }]);
    expect(splitHighlight("普通文本", "找不到")).toEqual([
      { text: "普通文本", match: false },
    ]);
  });
});

describe("buildSnippet", () => {
  it("正文命中时截取包含关键词的上下文", () => {
    const md = "**解决方法**\n\n1. 安装微软官方的 VC++ 运行库（x64），下载后双击安装即可。";
    const snippet = buildSnippet(md, "vc++");
    expect(snippet).toContain("VC++");
    expect(snippet).toContain("运行库");
  });

  it("长文本两侧加省略号", () => {
    const md = `${"前面很远的内容".repeat(20)}关键词${"后面很远的内容".repeat(20)}`;
    const snippet = buildSnippet(md, "关键词");
    expect(snippet?.startsWith("…")).toBe(true);
    expect(snippet?.endsWith("…")).toBe(true);
    expect(snippet).toContain("关键词");
  });

  it("忽略图片地址、保留链接文字", () => {
    const md = "![](https://example.com/a.png)\n\n[解压教程](https://go.example.com/guide) 里写了步骤";
    const snippet = buildSnippet(md, "解压教程");
    expect(snippet).toContain("解压教程");
    expect(snippet).not.toContain("https://");
  });

  it("只命中图片 URL 时返回 null", () => {
    const md = "![](https://example.com/unique-token.png)\n\n正文";
    expect(buildSnippet(md, "unique-token")).toBeNull();
  });

  it("空查询返回 null", () => {
    expect(buildSnippet("正文", "")).toBeNull();
  });
});
