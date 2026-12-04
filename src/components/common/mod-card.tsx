"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { ArrowUpRight, Eye, Heart, ImageOff } from "lucide-react";

import { CardFavoriteButton } from "@/components/common/card-favorite-button";
import { Badge } from "@/components/ui/badge";
import { useAdminViewer } from "@/lib/admin/use-admin-viewer";
import { COS_IMG_CARD, COS_IMG_THUMB, cosImageSrcSet, withCosImageTransform } from "@/lib/cos/shared";
import { useEngagement } from "@/lib/engagement/use-engagement";
import { appendImageRetryParam, appendImageRetryParamToSrcSet } from "@/lib/image-retry";
import { normalizeCharacterName } from "@/lib/mods-domain/sorting";
import { isPlainLeftClick } from "@/lib/navigation-url";
import type { SiteMod } from "@/lib/mods";
import { cn } from "@/lib/utils";

type MetaBadgeTone = "default" | "site";
type LinkMode = "card" | "split" | "none";
type ModCardVariant = "default" | "home" | "list";

/**
 * 卡片封面加载失败后的重试节奏（毫秒），合计约 1 分钟。
 *
 * 放模块级是为了让 `scheduleRetry` 的依赖数组保持稳定（组件内常量会让
 * useCallback 每次渲染都换一个新引用）。
 */
const IMAGE_RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 15000, 30000] as const;

type ModCardProps = {
  mod: SiteMod;
  href?: string;
  linkMode?: LinkMode;
  variant?: ModCardVariant;
  className?: string;
  mediaClassName?: string;
  imageAspectClassName?: string;
  imageClassName?: string;
  imageSizes?: string;
  imagePriority?: boolean;
  imageFetchPriority?: "auto" | "high" | "low";
  /**
   * 瀑布流由**布局方**指定的宽高比，优先级高于卡片自己量到的 `imageRatio`。
   *
   * 卡片高度是离线算好的（masonry-packing.ts 的 `masonryCardHeight`），渲染必须用
   * **同一份比例**；两边各记一份就会漂移。实测（2026-10-25）漂移方向是「布局已知道
   * 真实比例、卡片还在 3/4」⇒ 卡片比预留的高出一截 ⇒ 溢出的卡片把「下一页加载中」
   * 的骨架块顶上去，骨架绘制在绝对定位卡片之下，于是从没有卡片挡住的那一列露出来
   * （用户看到的是「某一列突然变成骨架」）。由布局把关后两边恒等。
   */
  imageAspectRatio?: number;
  titleClassName?: string;
  contentClassName?: string;
  titleTag?: "h2" | "h3";
  showInteractionBar?: boolean;
  showTags?: boolean;
  showMetaBadges?: boolean;
  /**
   * PC 端「海报」式呈现：鼠标没悬停时只露浏览量/点赞量，悬停才淡入标题、
   * 下载按钮、收藏按钮等其余信息（手机/平板没有 hover，保持原样）。
   *
   * 主站 `/mods`（导航里的「角色分类」）整页都用：不悬停时卡片只剩预览图和
   * 浏览/点赞计数，左上角角色标识也一起悬停才出现。
   */
  revealOnHover?: boolean;
  metaBadgeTone?: MetaBadgeTone;
  extraMetaBadges?: ReactNode;
  mediaTopLeft?: ReactNode;
  mediaTopLeftClassName?: string;
  mediaTopRight?: ReactNode;
  mediaTopRightClassName?: string;
  mediaBottomLeft?: ReactNode;
  /** 点击封面图时回调（后台管理列表用于直接打开打码） */
  onImageClick?: () => void;
  /**
   * 图片加载后把真实宽高比报给外面。瀑布流要靠它决定卡片高度、
   * 以及横屏图要不要横跨两列（比例在服务端拿不到，只能等图片加载）。
   */
  onImageRatioChange?: (ratio: number) => void;
  showCheckbox?: boolean;
  checkboxChecked?: boolean;
  onCheckboxChange?: (checked: boolean) => void;
  bodyAfterDescription?: ReactNode;
  bodyBottom?: ReactNode;
  actions?: ReactNode;
  /**
   * @deprecated 互动（点赞/收藏）已不再要求登录，这个 prop 不再被 ModCard 使用。
   * 保留是为了不改动十余处调用方；下次动到那些文件时顺手删掉。
   */
  isLoggedIn?: boolean;
  /** 点击整张卡时回调（列表页/更新页用来就地在右侧开详情抽屉），卡片本身仍是真链接 */
  onCardClick?: (modId: string) => void;
  /**
   * 卡片**不是链接**、点击只回调的场景（目前只有后台批量选择）。
   * 与 onCardClick 分开，是因为这时的 href 只是给 split 模式标题链接的备用值，
   * 拿它当导航目标会把用户送错页（后台选择模式下 href 指向的是编辑页）。
   */
  onCardSelect?: (modId: string) => void;
};

const metaBadgeStyles: Record<MetaBadgeTone, { character: string; version: string; nsfw: string }> = {
  default: {
    character: "bg-[var(--neo-secondary)] text-black hover:bg-[var(--neo-secondary)]",
    version: "bg-[var(--neo-accent)] text-black hover:bg-[var(--neo-accent)]",
    nsfw: "bg-[var(--neo-muted)] text-black hover:bg-[var(--neo-muted)]",
  },
  site: {
    character: "bg-[var(--neo-secondary)] text-black hover:bg-[var(--neo-secondary)]",
    version: "bg-[var(--neo-accent)] text-black hover:bg-[var(--neo-accent)]",
    nsfw: "bg-[var(--neo-muted)] text-black hover:bg-[var(--neo-muted)]",
  },
};

const textLimits: Record<ModCardVariant, { title: number; description: number }> = {
  default: { title: 6, description: 36 },
  home: { title: 6, description: 22 },
  list: { title: 6, description: 16 },
};

/** 标题白色实心描边：8 方向 text-shadow 勾边，提升在图片上的可读性 */
const TITLE_TEXT_OUTLINE =
  "[text-shadow:-1px_-1px_0_#fff,1px_-1px_0_#fff,-1px_1px_0_#fff,1px_1px_0_#fff,-1px_0_0_#fff,1px_0_0_#fff,0_-1px_0_#fff,0_1px_0_#fff]";

/**
 * 悬停淡入：默认透明，`group-hover/mod-card` 时淡入。
 *
 * 用 `@media (hover: hover)` 而不是 `lg:` —— 平板横屏也有 1024px 但没有鼠标，
 * 按断点隐藏会让标题永远出不来。`group-hover` 的选择器权重更高，能盖过
 * 媒体查询里的 opacity-0，不依赖 Tailwind 的输出顺序。
 */
const HOVER_REVEAL_CLASS =
  "[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:transition-opacity [@media(hover:hover)]:duration-200 group-hover/mod-card:opacity-100";

/** 同上，并额外关掉不可见时的点击（下载/收藏按钮） */
const HOVER_REVEAL_INTERACTIVE_CLASS =
  `${HOVER_REVEAL_CLASS} [@media(hover:hover)]:pointer-events-none group-hover/mod-card:pointer-events-auto`;

const variantStyles: Record<
  ModCardVariant,
  {
    title: string;
    description: string;
    content: string;
    tagWrap: string;
    titleLinkWrap: string;
    detailLink: string;
    topLeft: string;
    statsWrap: string;
    renderInlineDetailWithStats: boolean;
    defaultTopRight: string | null;
  }
> = {
  default: {
    title: "line-clamp-2 max-w-[13rem] text-[0.9rem] font-black uppercase leading-[1.04] tracking-[0.16em] text-black/60 group-hover/mod-card:text-black group-hover/mod-card:line-clamp-none transition-colors",
    description: "hidden max-w-[14rem] text-[11px] font-bold leading-4 text-black/70 md:block",
    content: "absolute inset-x-0 bottom-0 px-4 pb-4 pt-24 text-black",
    tagWrap: "hidden flex-wrap gap-1.5 md:flex",
    titleLinkWrap: "block space-y-2",
    detailLink:
      "inline-flex items-center gap-1.5 self-start border-2 border-black bg-white/95 px-2.5 py-1 text-[10px] font-black uppercase tracking-[0.14em] text-black shadow-[3px_3px_0px_0px_#000] transition-all duration-200 group-hover/mod-card:-translate-y-0.5 group-hover/mod-card:shadow-[4px_4px_0px_0px_#000]",
    topLeft: "absolute left-3 top-3 z-20 flex max-w-[calc(100%-4.5rem)] flex-wrap items-start gap-1.5",
    statsWrap: "flex flex-wrap items-center gap-2",
    renderInlineDetailWithStats: true,
    defaultTopRight: null,
  },
  home: {
    title: "line-clamp-2 max-w-[13rem] text-[0.85rem] font-black uppercase leading-[1.03] tracking-[0.16em] text-black/60 group-hover/mod-card:text-black group-hover/mod-card:line-clamp-none transition-colors",
    description: "hidden max-w-[14rem] text-[11px] font-bold leading-4 text-black/70 md:block",
    content: "absolute inset-x-0 bottom-0 px-4 pb-4 pt-24 text-black",
    tagWrap: "hidden",
    titleLinkWrap: "block space-y-1",
    detailLink:
      "inline-flex items-center gap-1.5 self-start border-2 border-black bg-white/95 px-2.5 py-1 text-[10px] font-black uppercase tracking-[0.14em] text-black shadow-[3px_3px_0px_0px_#000] transition-all duration-200 group-hover/mod-card:-translate-y-0.5 group-hover/mod-card:shadow-[4px_4px_0px_0px_#000]",
    topLeft: "absolute left-3 top-3 z-20 flex max-w-[calc(100%-4.75rem)] flex-wrap items-start gap-1.5",
    statsWrap: "flex flex-wrap items-center gap-2",
    renderInlineDetailWithStats: true,
    defaultTopRight: null,
  },
  list: {
    title: "line-clamp-1 max-w-[10.5rem] text-[0.75rem] font-black uppercase leading-[1.02] tracking-[0.16em] text-black/60 group-hover/mod-card:text-black group-hover/mod-card:line-clamp-none transition-colors",
    description: "hidden max-w-[10.5rem] text-[10px] font-bold leading-3 text-black/66 md:block",
    content: "absolute inset-x-0 bottom-0 px-2.5 pb-2.5 pt-20 text-black",
    tagWrap: "hidden",
    titleLinkWrap: "block space-y-1",
    detailLink:
      "inline-flex items-center gap-1 border-2 border-black bg-white/95 px-2 py-1 text-[9px] font-black uppercase tracking-[0.14em] text-black shadow-[3px_3px_0px_0px_#000] transition-all duration-200 group-hover/mod-card:-translate-y-0.5 group-hover/mod-card:shadow-[4px_4px_0px_0px_#000]",
    topLeft: "absolute left-3 top-3 z-20 flex max-w-[calc(100%-8rem)] flex-wrap items-start gap-1.5",
    statsWrap: "mt-1 flex flex-wrap items-center gap-2",
    renderInlineDetailWithStats: false,
    defaultTopRight: "absolute right-3 top-3 z-20",
  },
};

function shortenText(text: string, max: number) {
  if (text.length <= max) {
    return text;
  }

  return `${text.slice(0, max).trimEnd()}...`;
}

export function ModCard({
  mod,
  href,
  linkMode = "card",
  variant = "default",
  className,
  mediaClassName,
  imageAspectClassName,
  imageClassName,
  // 断点如实描述卡片宽度（窄屏 2 列 / 中屏 3 列 / 宽屏 5 列，另有 240px 侧栏）：
  // 写大了浏览器会挑大档、白花字节，写小了会糊。调用方有更准的值就传 imageSizes 覆盖。
  // （这个 prop 此前一直被解构却没用上，等于让 sizes 缺省 —— 与 srcSet 一起补上。）
  imageSizes = "(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 18vw",
  imagePriority = false,
  imageFetchPriority = imagePriority ? "high" : "auto",
  imageAspectRatio,
  titleClassName,
  contentClassName,
  titleTag = "h2",
  showInteractionBar = true,
  showTags = false,
  showMetaBadges = true,
  revealOnHover = false,
  metaBadgeTone = "default",
  extraMetaBadges,
  mediaTopLeft,
  mediaTopLeftClassName,
  mediaTopRight,
  mediaTopRightClassName,
  mediaBottomLeft,
  onImageClick,
  onImageRatioChange,
  showCheckbox = false,
  checkboxChecked = false,
  onCheckboxChange,
  bodyAfterDescription,
  bodyBottom,
  actions,
  onCardClick,
  onCardSelect,
}: ModCardProps) {
  const badgeTone = metaBadgeStyles[metaBadgeTone];
  const styles = variantStyles[variant];
  const limits = textLimits[variant];

  // 互动计数：先用服务端快照里的值打底，客户端批量拉到新值后无缝替换（拉不到就一直是它）
  const { counts, mine, favorite } = useEngagement(mod.id, {
    likes: mod.likes,
    favorites: mod.favorites,
    views: mod.views,
  });

  // 浏览 / 收藏量只对后台登录的那台机器显示，访客看到的卡片只有图（数值本身照常统计）
  const showCounts = useAdminViewer();

  // hover 卡片时标题显示全称（默认 6 字缩写）；竖排换行见 styles.title 的 group-hover:line-clamp-none
  const [isTitleExpanded, setIsTitleExpanded] = useState(false);
  const cardHoverHandlers = {
    onMouseEnter: () => setIsTitleExpanded(true),
    onMouseLeave: () => setIsTitleExpanded(false),
  };
  const displayTitle = isTitleExpanded ? mod.title : shortenText(mod.title, limits.title);
  const TitleTag = titleTag;
  const canLink = Boolean(href);
  const canUseInnerLinks = canLink && linkMode !== "card";
  const resolvedHref = href ?? "#";

  const metaBadges = showMetaBadges ? (
    <>
      <Badge className={cn("neo-sticker -rotate-2 px-2 py-0.5 text-[10px] font-black uppercase tracking-[0.16em] max-sm:hidden", badgeTone.character)}>
        {normalizeCharacterName(mod.character ?? "")}
      </Badge>
      {extraMetaBadges}
    </>
  ) : null;

  const topLeftContent = mediaTopLeft ?? (showMetaBadges ? metaBadges : null);

  const titleAndDescription = (
    <>
      {/*
       * 手机端卡片只留预览图（用户 2026-10-29 要求）：名称与收藏按钮都收进详情页。
       *
       * ⚠️ `split` 版式例外：那种卡片的名称**本身就是唯一的链接**（媒体不包 Link），
       * 隐藏后手机上整张卡就点不进去了，所以保留名称。
       */}
      <TitleTag
        className={cn(
          styles.title,
          TITLE_TEXT_OUTLINE,
          titleClassName,
          !canUseInnerLinks && "max-md:hidden",
        )}
      >
        {displayTitle}
      </TitleTag>
    </>
  );

  const compactStats = showInteractionBar && showCounts ? (
    <div className="flex flex-wrap items-center gap-1.5 max-sm:hidden px-1.5 py-0.5 text-xs font-bold text-black/80 bg-[var(--neo-panel)]/20">
      <span className="inline-flex items-center gap-1">
        <Eye className="size-3.5" />{counts.views}
      </span>
      <span className="inline-flex items-center gap-1">
        <Heart className="size-3.5" />{counts.favorites}
      </span>
    </div>
  ) : null;

  const inlineDetailLink = canUseInnerLinks ? (
    <span className={styles.detailLink}>
      查看详情
      <ArrowUpRight className="size-3.5" />
    </span>
  ) : null;

  const topRightContent = mediaTopRight ??
    (styles.defaultTopRight && inlineDetailLink ? <div className={styles.defaultTopRight}>{inlineDetailLink}</div> : null);

  const isAutoAspect = imageAspectClassName === "auto";

  // 瀑布流：读取图片真实宽高，锁定容器 aspect-ratio。
  // object-contain 落在 bg-black 容器上，若容器宽高比 ≠ 图片宽高比，两侧/上下会留黑边。
  // 刷新命中缓存时，load 事件可能在 React 水合前就已触发，onLoad 不会再被调用，
  // 因此额外用 ref 回调兜底：挂载时若 img.complete 已为 true，直接读取 naturalWidth/Height。
  const [imageRatio, setImageRatio] = useState<number | null>(null);
  // 图片是否已就位：用于把加载期间的纯黑占位换成骨架动画。
  // 存的是「哪一张封面加载好了」，而不是布尔值 —— 后台换图后 URL 变了，
  // 旧封面留下的 true 会自动失效，不需要在 effect 里清状态。
  const [loadedCover, setLoadedCover] = useState<string | null>(null);
  const imageLoaded = loadedCover === mod.coverImage;

  /**
   * 渲染用的比例：**布局给的优先**，其次是自己量到的，最后是 3/4。
   *
   * 见 `imageAspectRatio` 的注释：瀑布流里两者必须恒等，否则卡片实际高度会和
   * 布局预留的高度对不上（骨架块因此会从列的空档里露出来）。非瀑布流（网格版式）
   * 走固定比例，这里的值用不上。
   */
  const renderAspectRatio =
    imageAspectRatio && imageAspectRatio > 0 ? imageAspectRatio : imageRatio;

  const readImageRatio = useCallback((img: HTMLImageElement | null) => {
    if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
      const ratio = img.naturalWidth / img.naturalHeight;
      setImageRatio(ratio);
      setLoadedCover(mod.coverImage);
      onImageRatioChange?.(ratio);
    }
  }, [mod.coverImage, onImageRatioChange]);

  const handleImageLoad = useCallback(
    (e: React.SyntheticEvent<HTMLImageElement>) => {
      readImageRatio(e.currentTarget);
    },
    [readImageRatio],
  );

  // ref 回调：元素挂载时，若图片已完成加载（缓存命中），同步读取尺寸
  const handleImageRef = useCallback(
    (img: HTMLImageElement | null) => {
      if (img && img.complete) readImageRatio(img);
    },
    [readImageRatio],
  );

  /**
   * 图片加载失败后的自动重试（1s → 2s → 4s → 8s → 15s → 30s，共约 1 分钟）。
   *
   * 为什么要退避到 30s：卡片图走 CDN，后台换图/编辑后的几十秒里，边缘节点可能持续
   * 命中旧的失败结果；以前只重试 3 次（约 7s）就放弃并永久显示 ImageOff，用户看到
   * 「封面图又没了」，过一阵手动刷新才好（2026-11-07 反馈）。现在重试窗口覆盖这段
   * 时间，且标签页重新可见时会再给一轮，不刷新也能自己恢复。
   */
  const retryBudget = useRef({ cover: mod.coverImage, attempt: 0 });
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 记录「哪一张封面失败了」而不是布尔值：后台换了封面 URL 后，旧封面的失败状态
  // 和重试预算会自动作废，不需要在 effect 里 setState 清状态。
  const [failedCover, setFailedCover] = useState<string | null>(null);
  const [blurFailedCover, setBlurFailedCover] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);

  const imageError = failedCover === mod.coverImage;
  const blurFailed = blurFailedCover === mod.coverImage;

  const clearRetryTimer = useCallback(() => {
    if (retryTimer.current) {
      clearTimeout(retryTimer.current);
      retryTimer.current = null;
    }
  }, []);

  const scheduleRetry = useCallback(() => {
    // 已经有一次重试排队时不再叠加：blur 底图和前景图都会触发失败回调，
    // 不拦住的话一轮失败会吃掉两份重试预算。
    if (retryTimer.current) return;

    // 换过封面就把预算重置：旧图的重试次数不该算到新图头上
    if (retryBudget.current.cover !== mod.coverImage) {
      retryBudget.current = { cover: mod.coverImage, attempt: 0 };
    }

    const attempt = retryBudget.current.attempt;
    if (attempt >= IMAGE_RETRY_DELAYS_MS.length) {
      setFailedCover(mod.coverImage);
      return;
    }

    retryBudget.current.attempt = attempt + 1;
    retryTimer.current = setTimeout(() => {
      retryTimer.current = null;
      setRetryToken((token) => token + 1);
    }, IMAGE_RETRY_DELAYS_MS[attempt]);
  }, [mod.coverImage]);

  const handleImageError = useCallback(() => {
    scheduleRetry();
  }, [scheduleRetry]);

  // 模糊底图是装饰层：它自己失败只隐藏自己，不占用前景图的重试预算
  const handleBlurError = useCallback(() => {
    setBlurFailedCover(mod.coverImage);
  }, [mod.coverImage]);

  // 标签页重新可见 / 网络恢复时再给一轮：手机切后台再回来是最常见的使用路径，
  // 这时代 CDN 通常已经恢复，不该逼用户手动刷新。
  useEffect(() => {
    if (!imageError) return;

    const retryNow = () => {
      if (document.visibilityState !== "visible") return;
      retryBudget.current = { cover: mod.coverImage, attempt: 0 };
      setFailedCover(null);
      setRetryToken((token) => token + 1);
    };

    document.addEventListener("visibilitychange", retryNow);
    window.addEventListener("online", retryNow);
    return () => {
      document.removeEventListener("visibilitychange", retryNow);
      window.removeEventListener("online", retryNow);
    };
  }, [imageError, mod.coverImage]);

  useEffect(() => clearRetryTimer, [clearRetryTimer]);


  // 原始图是 2560px 直出（452KB），卡片位只显示一两百 CSS px，先按卡片档缩一档再渲染。
  // 变换必须在拼 `_retry` 之前做：实测 `?imageMogr2/...&_retry=` 两种顺序结果一致。
  const coverImage = withCosImageTransform(mod.coverImage, COS_IMG_CARD);
  // 模糊背景只需低分辨率；用 800 档会在网格模式（非瀑布流）多下一份大图
  const blurImage = withCosImageTransform(mod.coverImage, COS_IMG_THUMB) ?? coverImage;

  /**
   * 卡片图的 `srcset` 档位，按「槽位实际需要多少设备像素」取。
   *
   * 竖屏卡在 /mods 瀑布流里约 175–260 CSS px，2x 屏 350–520，320/480/560 足够。
   * **横屏卡在瀑布流里横跨两列**：手机约 355 CSS px、桌面 5 列约 490 CSS px，
   * 2x 屏分别要 ~710 / ~980 设备像素 —— 只给到 800 桌面大卡仍会被放大 1.2 倍
   * （2026-10-19 与 10-22 两次用户反馈「图片糊」）。桌面切 3 列时单卡就约 427 CSS px，
   * 2x 屏也要 854，所以 1000 档对大卡和 3 列版式都不是空档。
   *
   * 档位只是「能拿到的上限」：图源多宽由入库决定（2026-10-22 起新上传为 1000px，
   * 之前的存量多为 560）。`%3E` 不放大，源图小于档位时返回原图，字节数与低档一致，
   * 不会因为多一档而多花流量。
   */
  const CARD_IMAGE_WIDTHS = [320, 480, 560, 800, 1000] as const;

  // 重试要绕过缓存，src 与 srcSet **都得带** `_retry` —— 只给 src 的话浏览器会从 srcSet
  // 里挑回那张已经失败的。srcSet 必须由**未变换**的原 URL 现算：已经把 imageMogr2 拼进去的
  // URL 再喂给 cosImageSrcSet 会被它幂等短路，每个档返回同一个地址。
  //
  // ⚠️ `_retry` 必须逐条加到候选 URL 上，不能拼在整串尾部：那会把描述符写成
  // `1000w&_retry=...`，浏览器视作非法描述符后会**整条丢弃** srcSet。
  const withRetry = (url: string | undefined) =>
    !url || retryToken === 0 ? url : appendImageRetryParam(url, retryToken);

  const imageSrc = withRetry(coverImage) ?? coverImage;
  const imageSrcSet = (() => {
    const computed = cosImageSrcSet(mod.coverImage, CARD_IMAGE_WIDTHS);
    if (!computed || retryToken === 0) return computed;
    return appendImageRetryParamToSrcSet(computed, retryToken);
  })();

  const media = (
    // 内层预览图不再叠第二层硬阴影：卡片本身已有 neo-card 的边框 + 阴影，
    // 再套一层就是两块黑板叠在一起，这正是「厚阴影难看」的主要来源。
    <div className={cn("relative overflow-hidden border-4 border-black bg-black", mediaClassName)}>
      {/*
        ⚠️ 这里**不能**给尺寸加 transition（曾经有过 `transition-[aspect-ratio] duration-300`）。
        瀑布流的列分配与卡片高度是**离线算好的**（masonry-packing.ts 的 masonryCardHeight），
        卡片盒子的实际高度必须与它逐像素一致：图片加载后比例从 3/4 跳到真实值时，这一跳必须
        在同一帧完成。加了过渡的话，卡片真实高度会在 300ms 内停在旧比例的尺寸上，比布局算出来的
        高出一截 —— 溢出的卡片把「下一页加载中」那块骨架顶上去，骨架块绘制在绝对定位卡片之下，
        于是从没有卡片挡住的那一列（常常是最左侧）露出来，看起来就是「某一列突然变成骨架」
        （2026-10-25 用户反馈；实测重叠最高 879px，去掉过渡后归零）。
      */}
      <div
        className={cn(
          "relative w-full",
          isAutoAspect
            ? "h-auto"
            : "min-h-72 aspect-[4/5] sm:aspect-[3/4] xl:aspect-[4/5]",
          !isAutoAspect && imageAspectClassName,
          onImageClick && "cursor-crosshair",
        )}
        style={isAutoAspect ? { aspectRatio: renderAspectRatio ? String(renderAspectRatio) : "3/4" } : undefined}
        onClick={
          onImageClick
            ? (event) => {
                event.preventDefault();
                event.stopPropagation();
                onImageClick();
              }
            : undefined
        }
        role={onImageClick ? "button" : undefined}
        tabIndex={onImageClick ? 0 : undefined}
        aria-label={onImageClick ? `打码：${mod.title}` : undefined}
        onKeyDown={
          onImageClick
            ? (event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  event.stopPropagation();
                  onImageClick();
                }
              }
            : undefined
        }
      >
        {/* 模糊放大背景图，填充 object-contain 产生的空白区域 */}
        {imageError ? (
          <div className="flex h-full min-h-[120px] items-center justify-center">
            <ImageOff className="size-8 text-white/30" />
          </div>
        ) : isAutoAspect ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={imageSrc}
            srcSet={imageSrcSet}
            sizes={imageSizes}
            alt={mod.title}
            loading={imagePriority ? "eager" : "lazy"}
            fetchPriority={imageFetchPriority}
            decoding="async"
            referrerPolicy="no-referrer"
            ref={handleImageRef}
            onLoad={handleImageLoad}
            onError={handleImageError}
            className={cn("absolute inset-0 h-full w-full object-contain object-center transition-transform duration-500 ease-out group-hover/mod-card:scale-[1.06]", imageClassName)}
          />
        ) : (
          <>
            {/* 模糊底图是装饰层：它失败只隐藏自己，不占用前景图的重试预算 */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={blurImage}
              alt=""
              loading="lazy"
              fetchPriority="low"
              decoding="async"
              referrerPolicy="no-referrer"
              onError={handleBlurError}
              className={cn(
                "absolute inset-0 h-full w-full scale-110 object-cover blur-xl",
                blurFailed && "hidden",
              )}
              aria-hidden="true"
            />
            {/* 前景图必须跟随 imagePriority：无限滚动每次追加 16 张卡，若一律 eager，
                视口里那几张会排在一堆屏幕外图片后面抢 6 个并发连接，越滑越堵。 */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={imageSrc}
              srcSet={imageSrcSet}
              sizes={imageSizes}
              alt={mod.title}
              loading={imagePriority ? "eager" : "lazy"}
              fetchPriority={imageFetchPriority}
              decoding="async"
              referrerPolicy="no-referrer"
              ref={handleImageRef}
              onLoad={handleImageLoad}
              onError={handleImageError}
              className={cn("absolute inset-0 h-full w-full object-contain object-center transition-transform duration-500 ease-out group-hover/mod-card:scale-[1.06]", imageClassName)}
            />
          </>
        )}
        {/* 加载期间占位：图片到位前 bg-black 容器是一块纯黑，看起来像黑屏或坏图。
            内层独占 animate-pulse —— pulse 动画直接改写 opacity，若与淡出写在同一元素上，
            opacity-0 会被动画覆盖，占位永远不会消失。 */}
        <div
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute inset-0 transition-opacity duration-300",
            imageLoaded || imageError ? "opacity-0" : "opacity-100",
          )}
        >
          <div className="h-full w-full animate-pulse bg-[var(--neo-muted)]" />
        </div>
        {onImageClick ? (
          <span className="pointer-events-none absolute bottom-2 left-2 z-30 border-2 border-black bg-[#ffd84f] px-2 py-0.5 text-[10px] font-black text-black shadow-[2px_2px_0_0_#000]">
            打码
          </span>
        ) : null}
      </div>
      {/* 批量操作复选框 */}
      {showCheckbox ? (
        <div className="absolute left-2 top-2 z-30" onClick={(e) => e.stopPropagation()}>
          <label className="flex size-4 cursor-pointer items-center justify-center border-2 border-black bg-white shadow-[2px_2px_0px_0px_#000] transition hover:-translate-y-0.5">
            <input
              type="checkbox"
              checked={checkboxChecked}
              onChange={(e) => onCheckboxChange?.(e.target.checked)}
              className="sr-only"
            />
            {checkboxChecked ? (
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12" /></svg>
            ) : null}
          </label>
        </div>
      ) : null}
      {topLeftContent ? (
        <div
          className={cn(
            styles.topLeft,
            showCheckbox && "left-7",
            // 角色标识也归入「悬停才显示」的那一组（用户 2026-11-02 要求）。
            // 它是纯展示元素，不需要像下载/收藏那样关掉 pointer-events。
            revealOnHover && HOVER_REVEAL_CLASS,
            mediaTopLeftClassName,
          )}
        >
          {topLeftContent}
        </div>
      ) : null}
      {topRightContent ? (
        <div
          className={cn(
            "z-20 max-sm:hidden",
            revealOnHover && HOVER_REVEAL_INTERACTIVE_CLASS,
            mediaTopRightClassName,
          )}
        >
          {topRightContent}
        </div>
      ) : null}
      {mediaBottomLeft}

      {/* 手机端不显示卡片收藏（用户 2026-10-29）：收藏入口只留在详情页 */}
      <CardFavoriteButton
        isFavorited={mine.favorited}
        onToggle={favorite}
        className={cn("max-md:hidden", revealOnHover && HOVER_REVEAL_INTERACTIVE_CLASS)}
      />

      <div className={cn(styles.content, contentClassName)}>
        <div className="max-w-sm space-y-1.5">
          {canUseInnerLinks && linkMode === "split" ? (
            <Link href={resolvedHref} className={styles.titleLinkWrap}>
              <div className={cn(revealOnHover && HOVER_REVEAL_CLASS)}>{titleAndDescription}</div>
            </Link>
          ) : (
            <div className={cn(revealOnHover && HOVER_REVEAL_CLASS)}>{titleAndDescription}</div>
          )}
          {showTags ? null : null}
          {bodyAfterDescription}
          {compactStats ? (
            <div className={styles.statsWrap}>
              {compactStats}
              {styles.renderInlineDetailWithStats ? inlineDetailLink : null}
            </div>
          ) : styles.renderInlineDetailWithStats ? (
            inlineDetailLink
          ) : null}
          {bodyBottom}
          {actions}
        </div>
      </div>
    </div>
  );

  if (canLink && linkMode === "card") {
    // 批量选择模式：卡片是勾选框，不是链接，href 在这个模式下没有意义（见 onCardSelect 注释）
    if (onCardSelect) {
      return (
        <article {...cardHoverHandlers} className={cn("group/mod-card neo-card neo-card-lift h-full p-3", className)}>
          <button type="button" onClick={() => onCardSelect(mod.id)} className="block h-full w-full cursor-pointer text-left">
            {media}
          </button>
        </article>
      );
    }

    /**
     * 整张卡就是一个真链接。
     *
     * 从 `<button onClick={openDrawer}>` 换成 `<a href>`，图的是**水合之前**那一段：
     * 那时 button 上的事件处理器还不存在，点了完全没反应；真链接则会走浏览器原生跳转，
     * 自带加载指示。坏网络下这个死窗口实测有 11~23 秒（memory: prerender-click-dead-window）。
     * 水合之后仍然由我们自己接管 —— preventDefault 后就地开抽屉，不跳走。
     *
     * 因此 prefetch 一律关掉：一次点击压根不会导航过去，预取那些 RSC 负载纯属浪费带宽，
     * 还要和用户正在看的这一页抢（无限滚动一次就是十几张卡）。
     */
    const handleCardClick = onCardClick
      ? (event: MouseEvent<HTMLAnchorElement>) => {
          // 带修饰键的点击（Ctrl/Cmd/中键 → 新标签页）放行给浏览器，见 isPlainLeftClick
          if (!isPlainLeftClick(event)) return;
          event.preventDefault();
          onCardClick(mod.id);
        }
      : undefined;

    return (
      <article {...cardHoverHandlers} className={cn("group/mod-card neo-card neo-card-lift h-full p-3", className)}>
        <Link
          href={resolvedHref}
          prefetch={false}
          onClick={handleCardClick}
          // 按下反馈：纯 CSS，水合前按下去就有反应，不依赖任何 JS
          className="block h-full transition-transform duration-150 active:scale-[0.98]"
        >
          {media}
        </Link>
      </article>
    );
  }

  return (
    <article {...cardHoverHandlers} className={cn("group/mod-card neo-card neo-card-lift h-full p-3", className)}>
      {media}
    </article>
  );
}
