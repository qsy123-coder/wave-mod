import type { DriveLink } from "@/lib/mods-domain/types";

/**
 * 后台「合并 mod 卡片」的纯逻辑。
 *
 * 与每日上传脚本的 3g 合并分支保持同一口径（`scripts/upload-daily-by-date.mjs`）：
 * - 主卡保留 title / character，所有网盘链接打上 `variant` 标签；
 * - 每个变体的预览图写进 `variant_images[label]`，主卡 `images` 作为封面；
 * - 没有自己图片的变体回退到主卡图片，避免切到该版本时画廊是空的。
 *
 * 额外处理「已经在合并卡里的行」：如果某行本身带有变体标签（`drive_links[].variant`
 * 或 `variant_images`），保留它原有的变体，而不是把整张合并卡压成一个新变体。
 */

const MAX_IMAGES = 20;
const MAX_LABEL_LENGTH = 80;

export type MergeModRow = {
  id: string;
  title: string;
  images: string[];
  driveLinks: DriveLink[];
  variantImages: Record<string, string[]>;
};

/** 参与合并的一张卡片；label 只对「单版本卡」生效 */
export type MergeModInput = MergeModRow & {
  label?: string;
};

export type MergedVariantCard = {
  /** 主卡封面（images 列） */
  images: string[];
  /** 变体标签 → 该变体的预览图 */
  variantImages: Record<string, string[]>;
  /** 带 variant 标签的全部网盘链接，按变体顺序排列 */
  driveLinks: DriveLink[];
  /** 合并后的变体标签（顺序即前台版本按钮顺序） */
  labels: string[];
};

function trimText(value: unknown): string {
  return String(value ?? "").trim();
}

function cleanImages(images: readonly string[] | null | undefined): string[] {
  return (images ?? [])
    .map((url) => trimText(url))
    .filter(Boolean)
    .slice(0, MAX_IMAGES);
}

function normalizeLabel(value: unknown): string {
  return trimText(value).slice(0, MAX_LABEL_LENGTH);
}

/** 一行自己的变体标签：先按链接顺序，再补上只有图片的变体键 */
function labelsOfRow(row: MergeModRow): string[] {
  const labels: string[] = [];
  const seen = new Set<string>();

  const push = (raw: unknown) => {
    const label = normalizeLabel(raw);
    if (!label) return;
    const key = label.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    labels.push(label);
  };

  for (const link of row.driveLinks ?? []) push(link.variant);
  for (const key of Object.keys(row.variantImages ?? {})) push(key);

  return labels;
}

function uniqueLabel(raw: string, used: Set<string>): string {
  const root = normalizeLabel(raw) || "默认";
  let next = root;
  let index = 2;

  while (used.has(next.toLowerCase())) {
    next = `${root} #${index}`;
    index += 1;
  }

  used.add(next.toLowerCase());
  return next;
}

type RowVariant = {
  label: string;
  images: string[];
  links: DriveLink[];
};

/** 把一行展开成若干变体；已是合并卡时保留原变体，否则整行算一个变体 */
function variantsOfRow(row: MergeModInput, fallbackLabel: string): RowVariant[] {
  const links = (row.driveLinks ?? []).filter((link) => trimText(link?.url));

  const existingLabels = labelsOfRow(row);

  if (existingLabels.length > 0) {
    const buckets = new Map<string, DriveLink[]>(existingLabels.map((label) => [label, []]));

    // 已合并卡上偶尔混有无标签的旧链接（手工补的）。归到第一个变体，
    // 否则前台会多出一个「默认」分组；逐条按原顺序分配，保持作者录入的链接顺序。
    for (const link of links) {
      const raw = normalizeLabel(link.variant);
      const label =
        existingLabels.find((item) => item.toLowerCase() === raw.toLowerCase()) ?? existingLabels[0];
      buckets.get(label)!.push(link);
    }

    return existingLabels.map((label) => ({
      label,
      images: cleanImages(row.variantImages?.[label]),
      links: buckets.get(label) ?? [],
    }));
  }

  return [
    {
      label: fallbackLabel,
      images: cleanImages(row.images),
      links,
    },
  ];
}

/**
 * 合并多张卡片。`rows[0]` 必须是主卡片。
 *
 * 返回的 `labels` 至少 2 个才会被调用方接受 —— 只合并一张卡没有意义。
 */
export function buildMergedVariantCard(rows: MergeModInput[]): MergedVariantCard {
  const base = rows[0];
  const used = new Set<string>();
  const variants: RowVariant[] = [];

  for (const row of rows) {
    const fallbackLabel = normalizeLabel(row.label) || trimText(row.title) || "默认";
    for (const variant of variantsOfRow(row, fallbackLabel)) {
      variants.push({ ...variant, label: uniqueLabel(variant.label, used) });
    }
  }

  // 既没有链接也没有图片的变体没有展示价值（典型：空行被误选进来）
  const active = variants.filter(
    (variant) => variant.images.length > 0 || variant.links.some((link) => trimText(link.url)),
  );

  const baseImages = cleanImages(base?.images);
  const fallbackImages =
    baseImages.length > 0 ? baseImages : (active.find((variant) => variant.images.length > 0)?.images ?? []);

  const variantImages: Record<string, string[]> = {};
  for (const variant of active) {
    const images = variant.images.length > 0 ? variant.images : fallbackImages;
    if (images.length > 0) variantImages[variant.label] = images;
  }

  const seenLinks = new Set<string>();
  const driveLinks: DriveLink[] = [];

  for (const variant of active) {
    for (const link of variant.links) {
      const platform = trimText(link.platform);
      const url = trimText(link.url);
      if (!url) continue;

      const key = `${variant.label.toLowerCase()}|${platform}|${url}`;
      if (seenLinks.has(key)) continue;
      seenLinks.add(key);
      driveLinks.push({ platform, url, variant: variant.label });
    }
  }

  return {
    images: baseImages.length > 0 ? baseImages : fallbackImages,
    variantImages,
    driveLinks,
    labels: active.map((variant) => variant.label),
  };
}
