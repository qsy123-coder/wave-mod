import { describe, expect, it } from "vitest";

import {
  buildTroubleshootingMarkdown,
  extractImageUrls,
  parseTroubleshootingMarkdown,
  removeImageFromMarkdown,
} from "@/features/troubleshooting/content-source";

const SAMPLE = `## Q1 · 有弹窗显示软件包下载失败？

![](https://example.cos.ap-guangzhou.myqcloud.com/troubleshooting/v1/a.jpeg)

**解决方法**

1. 挂梯子更新即可。

---

## Q37 · 怎么添加杀毒白名单？

管理器可能被误报。

---

## 不是问答的小节

这里不该被解析。
`;

describe("parseTroubleshootingMarkdown", () => {
  it("按 ## Qn 切开，题号/标题/正文与客户端解析一致", () => {
    const items = parseTroubleshootingMarkdown(SAMPLE);

    expect(items).toHaveLength(2);
    expect(items[0].questionNo).toBe(1);
    expect(items[0].title).toBe("有弹窗显示软件包下载失败？");
    expect(items[0].bodyMd).toContain("**解决方法**");
    expect(items[1].questionNo).toBe(37);
    // 最后一个 Q 之后的内容（直到下一个 "## Q" 或文件结束）都属于它 ——
    // 与客户端 parseQuestions 的口径一致，所以这里不做「非 Q 小节被丢弃」的假设。
    expect(items[1].bodyMd).toContain("管理器可能被误报。");
    expect(items[1].bodyMd).toContain("## 不是问答的小节");
  });

  it("没有 Q 标题时返回空数组", () => {
    expect(parseTroubleshootingMarkdown("# 随便写点\n\n正文")).toEqual([]);
  });
});

describe("buildTroubleshootingMarkdown", () => {
  it("按题号升序拼回，且能原样解析回来（往返稳定）", () => {
    const items = parseTroubleshootingMarkdown(SAMPLE);
    const md = buildTroubleshootingMarkdown([...items].reverse());

    const reparsed = parseTroubleshootingMarkdown(md);
    expect(reparsed).toEqual(items);
    expect(md.indexOf("Q1 ")).toBeLessThan(md.indexOf("Q37 "));
  });

  it("正文为空时只输出标题行", () => {
    expect(buildTroubleshootingMarkdown([{ bodyMd: "  ", questionNo: 5, title: "空正文" }])).toBe(
      "## Q5 · 空正文",
    );
  });
});

describe("图片提取 / 移除", () => {
  const md = "前\n\n![a](https://x/troubleshooting/1.png)\n\n中\n\n![b](https://x/other.png)\n\n![a2](https://x/troubleshooting/1.png)";

  it("按出现顺序去重提取图片地址", () => {
    expect(extractImageUrls(md)).toEqual([
      "https://x/troubleshooting/1.png",
      "https://x/other.png",
    ]);
  });

  it("只删目标图片的所有引用，不误伤别的图", () => {
    const next = removeImageFromMarkdown(md, "https://x/troubleshooting/1.png");

    expect(next).not.toContain("troubleshooting/1.png");
    expect(next).toContain("https://x/other.png");
    expect(next).not.toMatch(/\n{3,}/);
  });

  it("URL 里的正则元字符按字面匹配", () => {
    const url = "https://x/troubleshooting/a+b(c).png";
    const text = `![x](${url})`;
    expect(removeImageFromMarkdown(text, url)).toBe("");
  });
});
