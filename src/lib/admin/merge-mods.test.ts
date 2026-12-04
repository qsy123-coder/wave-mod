import { describe, expect, it } from "vitest";

import { buildMergedVariantCard, type MergeModInput } from "@/lib/admin/merge-mods";

function row(overrides: Partial<MergeModInput> & { id: string }): MergeModInput {
  return {
    title: overrides.id,
    images: [],
    driveLinks: [],
    variantImages: {},
    ...overrides,
  };
}

describe("buildMergedVariantCard", () => {
  it("把两张单版本卡合并成两个变体，链接打上 variant 标签", () => {
    const result = buildMergedVariantCard([
      row({
        id: "base",
        title: "千咲-校服",
        label: "Normal SFW",
        images: ["a1", "a2"],
        driveLinks: [{ platform: "夸克网盘", url: "https://pan.quark.cn/s/a" }],
      }),
      row({
        id: "second",
        title: "千咲-校服 NSFW",
        label: "Thicc NSFW",
        images: ["b1"],
        driveLinks: [{ platform: "夸克网盘", url: "https://pan.quark.cn/s/b" }],
      }),
    ]);

    expect(result.labels).toEqual(["Normal SFW", "Thicc NSFW"]);
    expect(result.images).toEqual(["a1", "a2"]);
    expect(result.variantImages).toEqual({
      "Normal SFW": ["a1", "a2"],
      "Thicc NSFW": ["b1"],
    });
    expect(result.driveLinks).toEqual([
      { platform: "夸克网盘", url: "https://pan.quark.cn/s/a", variant: "Normal SFW" },
      { platform: "夸克网盘", url: "https://pan.quark.cn/s/b", variant: "Thicc NSFW" },
    ]);
  });

  it("变体标签重复时追加 #2，避免前台版本按钮串组", () => {
    const result = buildMergedVariantCard([
      row({ id: "base", label: "Slim SFW", driveLinks: [{ platform: "夸克网盘", url: "https://a" }] }),
      row({ id: "second", label: "Slim SFW", driveLinks: [{ platform: "夸克网盘", url: "https://b" }] }),
    ]);

    expect(result.labels).toEqual(["Slim SFW", "Slim SFW #2"]);
    expect(result.driveLinks.map((link) => link.variant)).toEqual(["Slim SFW", "Slim SFW #2"]);
  });

  it("已在合并卡里的行保留原有变体，而不是压成一个新变体", () => {
    const result = buildMergedVariantCard([
      row({
        id: "base",
        title: "主卡",
        images: ["cover"],
        driveLinks: [
          { platform: "夸克网盘", url: "https://a", variant: "Base SFW" },
          { platform: "夸克网盘", url: "https://b", variant: "Thicc NSFW" },
        ],
        variantImages: { "Base SFW": ["x"], "Thicc NSFW": ["y"] },
      }),
      row({
        id: "second",
        title: "追加卡",
        label: "VIP",
        images: ["z"],
        driveLinks: [{ platform: "夸克网盘", url: "https://c" }],
      }),
    ]);

    expect(result.labels).toEqual(["Base SFW", "Thicc NSFW", "VIP"]);
    expect(result.driveLinks.map((link) => [link.variant, link.url])).toEqual([
      ["Base SFW", "https://a"],
      ["Thicc NSFW", "https://b"],
      ["VIP", "https://c"],
    ]);
    expect(result.variantImages).toEqual({
      "Base SFW": ["x"],
      "Thicc NSFW": ["y"],
      VIP: ["z"],
    });
  });

  it("没有自己图片的变体回退到主卡图片", () => {
    const result = buildMergedVariantCard([
      row({ id: "base", label: "Base", images: ["base-1"] }),
      row({
        id: "second",
        label: "Alt",
        images: [],
        driveLinks: [{ platform: "夸克网盘", url: "https://alt" }],
      }),
    ]);

    expect(result.variantImages.Alt).toEqual(["base-1"]);
  });

  it("已合并卡里没有标签的旧链接归到第一个变体，不产生「默认」分组", () => {
    const result = buildMergedVariantCard([
      row({
        id: "base",
        images: ["cover"],
        driveLinks: [
          { platform: "夸克网盘", url: "https://old" },
          { platform: "夸克网盘", url: "https://tagged", variant: "SFW" },
        ],
        variantImages: { SFW: ["s"] },
      }),
      row({ id: "second", label: "NSFW", driveLinks: [{ platform: "迅雷网盘", url: "https://nsfw" }] }),
    ]);

    expect(result.labels).toEqual(["SFW", "NSFW"]);
    expect(result.driveLinks).toEqual([
      { platform: "夸克网盘", url: "https://old", variant: "SFW" },
      { platform: "夸克网盘", url: "https://tagged", variant: "SFW" },
      { platform: "迅雷网盘", url: "https://nsfw", variant: "NSFW" },
    ]);
  });

  it("同一变体同一平台同一链接只保留一条，不同变体的同平台链接各自保留", () => {
    const result = buildMergedVariantCard([
      row({
        id: "base",
        label: "SFW",
        driveLinks: [
          { platform: "夸克网盘", url: "https://same" },
          { platform: "夸克网盘", url: "https://same" },
        ],
      }),
      row({
        id: "second",
        label: "NSFW",
        driveLinks: [{ platform: "夸克网盘", url: "https://same" }],
      }),
    ]);

    expect(result.driveLinks).toHaveLength(2);
    expect(result.driveLinks.map((link) => link.variant)).toEqual(["SFW", "NSFW"]);
  });

  it("没有链接也没有图片的变体被丢弃", () => {
    const result = buildMergedVariantCard([
      row({ id: "base", label: "Base", images: ["a"] }),
      row({ id: "empty", label: "Empty" }),
    ]);

    expect(result.labels).toEqual(["Base"]);
  });
});
