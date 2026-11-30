export const COS_MAX_IMAGE_BYTES = 20 * 1024 * 1024; // 20MB

export const COS_IMAGE_CONTENT_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;

/** STS 临时密钥有效期（秒），COS 上传最长 1800-7200 秒 */
export const COS_STS_DURATION_SECONDS = 1800;

/**
 * 图片对象的缓存策略。**故意不用 immutable**：对象键没有内容哈希，换图是原地覆盖
 * 同一个键（见 scripts/reupload-mod-image.mjs），永久缓存会让换掉的图再也刷不出来。
 * 与 next.config.ts 里 character-imgs 的策略一致，也对应 docs/mods-image-optimization-prd.md:148。
 *
 * 一周 + 一天 stale-while-revalidate：正常浏览完全命中缓存，换图一周内自然过期；
 * 过期后也是先返回缓存、后台校验，用户侧看不到延迟。
 *
 * 通过 STS 直传的脚本无法 import TS，在 scripts/upload-daily-by-date.mjs 里复制了一份，
 * 改这里要同步改那边。
 */
export const COS_IMAGE_CACHE_CONTROL = "public, max-age=604800, stale-while-revalidate=86400";

/**
 * 构建 COS 公开访问 URL。
 * 格式：https://{bucket}.cos.{region}.myqcloud.com/{objectKey}
 */
export function buildCosPublicUrl({
  bucket,
  region,
  objectKey,
}: {
  bucket: string;
  region: string;
  objectKey: string;
}) {
  // 兼容已带 appid 后缀的 bucket（如 my-bucket-1234567890）
  const b = bucket.trim();
  const r = region.trim();
  return `https://${b}.cos.${r}.myqcloud.com/${objectKey}`;
}

/**
 * 判断 URL 是否是腾讯云 COS 的公开对象地址
 */
export function isCosStorageUrl(url: string): boolean {
  return url.includes(".cos.") && url.includes(".myqcloud.com/");
}

/**
 * 数据万象（COS 图片处理）的尺寸档位。
 *
 * 站里所有图都是 2560×1600 原图直出 —— `next.config.ts` 的 `images.unoptimized: true`
 * 配一个恒等 loader（见 src/lib/image-loader.ts），等于没有任何按屏适配：列表卡位显示
 * 170 CSS px、榜单位 28px、首页 hero 位 270×492，拿到的都是同一张 452KB 的图。
 * 2026-10-16 实测：手机冷启动首页要下 2480KB，其中图片占 1898KB（76%）。
 *
 * COS 的数据万象是开着的，加 query 参数就能现场缩图（同一张图实测）：
 *   原图 452KB → 1280px 71KB / 800px 36KB / 320px 10KB
 * 变换后的响应带 `Cache-Control: max-age=604800`，浏览器缓存 7 天，不会每次回源重算。
 *
 * 分档按「那个位的实际显示宽度」取，不按组件名取。宁可先量一眼再填。
 */
export const COS_IMG_THUMB = 320;
/**
 * 抽屉缩略图条用的档位。
 *
 * 缩略图位只有 56 CSS px，3x 屏也只要 168 设备像素；原来统一用 320 档，
 * 一张约 25KB，20 多图的帖子光缩略图条就要下 500KB，和首图抢带宽。
 * 160 档约 8–10KB，肉眼在 56px 的方框里分辨不出差别。
 */
export const COS_IMG_THUMB_SMALL = 160;
export const COS_IMG_CARD = 800;
export const COS_IMG_HERO = 1280;

/**
 * 大图位用的 `srcset` 档位。
 *
 * 单档（只给 `src`）是个跨设备的折中：同一张图发给所有设备，必然有一头不合适。
 * 2026-10-16 实测首页 hero 位：手机需要 1170 设备像素、1280 刚好；1440 桌面
 * 只需要 ~683（多发了近一倍）、1920 Retina 却需要 1647（1280 被放大 1.28 倍，发虚）。
 * 给浏览器三档让它自己挑，两头都能修。
 *
 * ⚠️ 只能用在**原生 `<img>`** 上：`next/image` 的 `getImgProps` 里有
 * `delete rest.srcSet`（实测 next 16.2.12），自定义 srcSet 会被丢掉。
 */
export const COS_IMG_SRCSET = [640, 960, 1280, 1920] as const;

/**
 * COS 图片的对外基址。默认空 = 直接用 COS 源站域名（广州，HTTP/1.1）。
 *
 * ## 为什么默认不再指向境外 CDN（2026-11-24 实测）
 *
 * 2026-10-19 曾把 `NEXT_PUBLIC_COS_IMAGE_BASE` 设成 `https://cdn.sunnyrose.xyz`
 * （腾讯云**境外**加速，域名未备案只能选境外节点），目的是绕开 COS 默认域名
 * 6 条并发限制。但境外节点对大陆访客是绕路：
 *
 *   同一张 960 档图（125KB），大陆直连实测
 *     COS 广州源站：connect 0.08s / ttfb 0.30s / total 0.36s
 *     境外 CDN 各节点：connect 0.47–1.75s / ttfb 1.4–5.0s / total 2.1–7.9s
 *     （43.175.44.11 直接 15s 不可用；且 CDN 实际回的是 HTTP/1.1，并没有 h2）
 *
 * 详情页首图 / 多图切换 / 列表卡片图全走这个域名，2–8 秒的首图延迟就是
 * 「预览图加载很慢」的来源。所以图片默认回源站；需要时仍可用这个变量覆盖
 * （换成备案后的境内 CDN 即可，代码不用改）。
 *
 * 必须是 NEXT_PUBLIC_*：卡片图、头像、预览图都会在客户端拼 URL。
 */
const COS_PUBLIC_IMAGE_BASE = process.env.NEXT_PUBLIC_COS_IMAGE_BASE?.trim().replace(/\/+$/, "") ?? "";

/**
 * 视频/封面的对外基址，**与图片分开配置**。
 *
 * COS 源站给 `tutorial/` 下的对象回了 `Content-Disposition: attachment` +
 * `x-cos-force-download: true`：Chrome/Edge 在 <video> 里忽略它，
 * **Safari / iOS / 微信内置浏览器会当成下载**，表现为「教程视频播放不了」。
 * CDN 域名不透传这两个头（实测 206 + Content-Range），所以视频必须留在 CDN 上，
 * 即使图片已经改回源站。
 *
 * 默认空 = 不改写（本地/CI 没有视频素材）；生产在 `.env.production` 里设成
 * `https://cdn.sunnyrose.xyz`。
 */
const COS_PUBLIC_VIDEO_BASE = process.env.NEXT_PUBLIC_COS_VIDEO_BASE?.trim().replace(/\/+$/, "") ?? "";

/** 把 COS 源站 URL 改写到指定基址（保留对象路径与原有查询串）。基址为空时原样返回。 */
function rewriteToBase<T extends string | null | undefined>(url: T, baseUrl: string): T {
  if (!url || !baseUrl || !isCosStorageUrl(url)) return url;

  try {
    const parsed = new URL(url);
    const base = new URL(baseUrl);
    const prefix = base.pathname.replace(/\/+$/, "");
    return `${base.origin}${prefix}${parsed.pathname}${parsed.search}` as T;
  } catch {
    return url;
  }
}

/**
 * 把 COS 图片 URL 改写到图片基址（`NEXT_PUBLIC_COS_IMAGE_BASE`）。
 * 未配置时原样返回（= 直接用 COS 源站）。
 */
export function withCosImageHost<T extends string | null | undefined>(url: T): T {
  return rewriteToBase(url, COS_PUBLIC_IMAGE_BASE);
}

/**
 * 把 COS 视频/封面 URL 改写到视频基址（`NEXT_PUBLIC_COS_VIDEO_BASE`）。
 * 未配置时原样返回。
 */
export function withCosVideoHost<T extends string | null | undefined>(url: T): T {
  return rewriteToBase(url, COS_PUBLIC_VIDEO_BASE);
}

/**
 * 历史名字：以前图片和视频共用一个 CDN 基址。
 * 现在语义是「视频/封面」，图片请用 `withCosImageHost`。
 *
 * @deprecated 用 `withCosImageHost` / `withCosVideoHost`
 */
export const withCosPublicHost = withCosVideoHost;

/** 已配置的图片基址；未配置返回 null（= COS 源站）。用于 SSR 的 preconnect。 */
export function getCosPublicBaseUrl(): string | null {
  return COS_PUBLIC_IMAGE_BASE || null;
}

/** 已配置的视频基址；未配置返回 null。用于教程页的 preconnect。 */
export function getCosVideoBaseUrl(): string | null {
  return COS_PUBLIC_VIDEO_BASE || null;
}

/**
 * 给 COS 图片 URL 拼上「缩到 width 宽」的处理参数；配置了图片基址时先把 host 换过去。
 *
 * ⚠️ **只在渲染层用，不要把结果写回数据库。** 库里 `images` 的值被好几处按精确字符串比较：
 * `isPlaceholderImage` 的 `===`（src/lib/mods-domain/preview-image.ts）、
 * `getZenlessGallery` 的按 URL 去重、后台把 images join 成 textarea 回填、
 * 以及 scripts/*.mjs 里的占位图判据。改了数据这些判定会**静默**失效。
 *
 * 非 COS 地址原样返回：Supabase Storage、mappers.ts 的 unsplash 兜底图、本地
 * /character-imgs 的 host 都不支持 imageMogr2。
 *
 * 幂等：已经带 imageMogr2 的 URL 再调一次不会重复叠加。
 */
export function withCosImageTransform<T extends string | null | undefined>(url: T, width: number): T {
  if (!url || !isCosStorageUrl(url) || url.includes("imageMogr2")) {
    return withCosImageHost(url);
  }

  const source = withCosImageHost(url);

  // 已有的查询串要留着（比如 mod-card 失败重试拼的 `_retry=`）：实测
  // `?imageMogr2/thumbnail/800x&_retry=123` 与调换顺序的结果完全一致，COS 只挑自己认识的参数。
  const separator = source.includes("?") ? "&" : "?";

  // `%3E` 就是 `>`，**不能省**：不带它时 thumbnail 会**放大**小图 ——
  // 实测把 2560×1600 的图请求成 `thumbnail/4000x` 真的返回了 4000×2500。
  // 带上 `>` 等于「只在比 width 大时才缩」，小图不会被撑大。
  return `${source}${separator}imageMogr2/thumbnail/${width}x%3E/format/webp` as T;
}

/**
 * 生成 `srcset` 字符串，配合 `sizes` 让浏览器按屏幕自己挑档。
 *
 * 非 COS 地址返回 `undefined` —— React 会直接不渲染这个属性，元素回落到 `src`，
 * 所以调用方不需要自己判断。
 */
export function cosImageSrcSet<T extends string | null | undefined>(
  url: T,
  widths: readonly number[] = COS_IMG_SRCSET,
): string | undefined {
  if (!url || !isCosStorageUrl(url)) {
    return undefined;
  }

  return widths.map((width) => `${withCosImageTransform(url, width)} ${width}w`).join(", ");
}

/**
 * 详情抽屉大图的 `sizes`（抽屉桌面端约 45% 宽、图片位约 720 CSS px）。
 *
 * ⚠️ **preload 与真正渲染的 `<img>` 必须共用这份描述**：浏览器按 `sizes × DPR`
 * 从 srcset 里挑一个候选 URL，两边写得不一致就会挑到两个资源 —— preload 白下一遍，
 * 图片还要再下一次，切换时表现为「先等 2 秒，再等 2 秒，然后图才出来」。
 * 2026-11-14 用户反馈「多图预览加载很慢」就是这么来的：preload 固定 1280，
 * 实际显示按 DPR 挑的是 960 / 1920。
 */
export const DRAWER_HERO_SIZES = "(max-width: 640px) 100vw, 720px";

/**
 * 抽屉大图的 `src` / `srcSet` / `sizes` 三元组。
 *
 * preload（`<link rel=preload>`、隐藏的测量图）与可见的 `<img>` 都从这里取，
 * 禁止各处自己拼一份 —— 见 `DRAWER_HERO_SIZES` 的说明。
 */
export function cosImageHeroAttrs(url: string | null | undefined): {
  src: string;
  srcSet?: string;
  sizes: string;
} | null {
  if (!url) return null;

  return {
    // 1280 是「没有 srcset 时的兜底」；支持 srcset 的浏览器按 sizes 自己挑
    src: withCosImageTransform(url, COS_IMG_HERO),
    srcSet: cosImageSrcSet(url, COS_IMG_SRCSET),
    sizes: DRAWER_HERO_SIZES,
  };
}

/**
 * 构建 COS 对象路径（与 Supabase Storage 路径结构保持一致）。
 * 格式：mods/{safe-char}/{modId}/{filename}
 */
export function buildCosObjectKey({
  character,
  modId,
  filename,
}: {
  character: string;
  modId: string;
  filename: string;
}) {
  const safeChar =
    character
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 30) || "mod";

  const lastDot = filename.lastIndexOf(".");
  const ext = lastDot >= 0 ? filename.slice(lastDot).toLowerCase() : "";
  const base =
    (lastDot >= 0 ? filename.slice(0, lastDot) : filename)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48);

  return `mods/${safeChar}/${modId}/${base || "mod-image"}${ext}`;
}

/**
 * 构建教程图片的 COS 对象路径。
 * 格式：tutorial/{chapter-key}/{modId}/{filename}
 */
export function buildTutorialObjectKey({
  chapterKey,
  modId,
  filename,
}: {
  chapterKey: string;
  modId: string;
  filename: string;
}) {
  const safeChapter = chapterKey
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 10) || "00";

  const lastDot = filename.lastIndexOf(".");
  const ext = lastDot >= 0 ? filename.slice(lastDot).toLowerCase() : "";
  const base =
    (lastDot >= 0 ? filename.slice(0, lastDot) : filename)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48);

  return `tutorial/${safeChapter}/${modId}/${base || "step-image"}${ext}`;
}

/**
 * 构建问题解答图片的 COS 对象路径。
 * 格式：troubleshooting/{entry-key}/{uploadId}/{filename}
 *
 * entry-key 用题号或 `shared` 这类短标识，uploadId 是本次上传的随机串 ——
 * 对象键不含内容哈希，同名文件也不会互相覆盖。
 */
export function buildTroubleshootingObjectKey({
  entryKey,
  modId,
  filename,
}: {
  entryKey: string;
  modId: string;
  filename: string;
}) {
  const safeEntry =
    entryKey
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 24) || "entry";

  const safeUpload =
    modId
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "upload";

  const lastDot = filename.lastIndexOf(".");
  const ext = lastDot >= 0 ? filename.slice(lastDot).toLowerCase() : "";
  const base =
    (lastDot >= 0 ? filename.slice(0, lastDot) : filename)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48);

  return `troubleshooting/${safeEntry}/${safeUpload}/${base || "image"}${ext}`;
}

export function formatCosFileSize(bytes: number) {
  if (bytes >= 1024 * 1024 * 1024) {
    return `${Math.round((bytes / 1024 / 1024 / 1024) * 10) / 10}GB`;
  }

  return `${Math.round(bytes / 1024 / 1024)}MB`;
}
