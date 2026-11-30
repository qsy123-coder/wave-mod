import type { Tables } from "@/types/db";

export type DriveLink = {
  platform: string;
  url: string;
  /**
   * 同一 GameBanana 帖子的附件变体标签，例如 `Slim SFW` / `Thicc Heavy NSFW VIP`。
   *
   * 历史记录没有这个字段，前台按原来的「一个网盘一个按钮」渲染；只有 ≥2 个不同
   * 变体时才进入版本切换 UI。写入方见 `scripts/mod-groups-pure.mjs`。
   */
  variant?: string;
};

export type ModSort = "default" | "latest" | "favorites" | "rating" | "hot";

export type SiteMod = {
  character: string;
  commentsCount: number;
  coverImage: string;
  /**
   * 封面原始宽高（像素），来自 `mods.cover_width/height`。
   *
   * 瀑布流用它**在图片加载之前**算出首帧版式：没有它就只能全部按兜底 3/4 竖屏排，
   * 等图片 load 完再整版重排（2026-10-27 用户报的「骨架屏结束后卡片乱跳」）。
   * 为 null = 取不到（非 COS 源 / 审核封禁 / 未回填），回退到实测比例。
   */
  coverWidth?: number | null;
  coverHeight?: number | null;
  createdAt: string;
  description: string;
  downloadUrl: string | null;
  downloads: number;
  driveLinks: DriveLink[];
  /**
   * 同帖多变体各自的预览图：变体标签 → 图片 URL 数组。
   * 历史行 / 单版本 mod 是空对象，前台回退到 `images`。
   */
  variantImages?: Record<string, string[]>;
  favorites: number;
  gameKey: string;
  gameVersion: string;
  id: string;
  images: string[];
  isFavorited?: boolean;
  isFeatured: boolean;
  featuredOrder?: number | null;
  isLiked?: boolean;
  likes: number;
  modAuthorUrl: string | null;
  nsfw: boolean;
  ratingAverage: number;
  ratingCount: number;
  title: string;
  userRating?: number | null;
  version: string;
  videoUrl: string | null;
  views: number;
  xxmiInstallGuide: string;
};

export type ViewerModState = {
  isFavorited: boolean;
  isLiked: boolean;
  userRating: number | null;
};

export type FavoriteMod = SiteMod & {
  favoritedAt: string;
};

export type AdminMod = SiteMod & {
  isPublished: boolean;
};

export type ModCommentSort = "newest" | "oldest" | "most-liked";

export type ModComment = {
  id: string;
  content: string;
  createdAt: string;
  isPinned?: boolean;
  likesCount?: number;
  dislikesCount?: number;
  parentId?: string | null;
  replies?: ModComment[];
  userReaction?: 1 | -1 | null;
  user: {
    avatarUrl: string | null;
    displayName: string;
    id: string | null;
    role?: "admin" | "creator" | "user" | null;
  };
};

export type ModRow = Tables<"mods">;

export type FavoriteRow = Pick<Tables<"favorites">, "created_at" | "mod_id">;

export type CommentRow = Omit<Pick<Tables<"comments">, "id" | "content" | "created_at" | "is_pinned" | "parent_id" | "user_id">, "user_id"> & {
  user_id: string | null;
  profiles:
    | {
        avatar_url: string | null;
        display_name: string | null;
        role: "admin" | "user" | "vip";
      }
    | {
        avatar_url: string | null;
        display_name: string | null;
        role: "admin" | "user" | "vip";
      }[]
    | null;
};

export type PublicModsFilters = {
  character?: string;
  /**
   * 只看有直链下载的（download_url 非空）。
   *
   * 别和 driveLinks（网盘：夸克/迅雷…）搞混 —— 全库 5285 条**每条都有网盘链接**，
   * 而直链只有个位数（入库脚本一律写 download_url: null，直链是手工补的）。
   * 这个筛选因此必然是小结果集，见 applyModQueryFilters。
   */
  direct?: boolean;
  gameKey?: string;
  /** 只看有真预览图的（排除 COS 占位图与兜底图，见 preview-image.ts） */
  preview?: boolean;
  query?: string;
  sort?: ModSort;
};

export type PaginatedResult<T> = {
  hasMore: boolean;
  items: T[];
  nextPage: number | null;
  page: number;
  pageSize: number;
  totalPages: number;
};

/**
 * mod 列表分页：比通用分页多一个**真总数**。
 *
 * 单独一个类型而不是给 `PaginatedResult` 加必填字段：评论分页（getModCommentsPage）
 * 从来就没有真总数，硬塞一个字段只能编个假值出来。这里用交叉类型把它限定在
 * `getPublicModsPage` 上，客户端读 `totalCount` 时编译器就能确认服务端真的填了。
 *
 * 列表页工具栏那句「共 N 个资源」要的就是它。非默认筛选时页面没有预渲染的种子，
 * 客户端只能等第一页回来才知道总数（见 mods-page-client）。
 *
 * `relaxed`：多关键词严格取交集一个都没中，于是放宽成「命中任一关键词」并把结果按
 * 命中数排序 —— 前端据此渲染那条「没有精确匹配」的提示。**它是当次结果的属性，不是
 * 用户的意图**，所以不进 URL，由服务端每次按同一份筛选重算（因此每页的值一致）。
 * 只有显式打开 `relaxQuery` 的路径（/api/mods）才可能为 true。
 *
 * `degraded`：这一页是不是**降级数据**（数据库读失败、回退到兜底快照）。
 * 它不是给前端显示用的，而是给 `/api/mods` 决定缓存头：降级响应绝不能进
 * 反代/共享缓存，否则一次 5 秒的数据库抖动会被 nginx 钉住 6 小时 ——
 * 2026-11-30 角色分类页「今天的新 mod 不出现」就是这条链路。
 * 正常路径不带这个字段；出口前会被剥掉，不出现在 JSON 里。
 */
export type ModsPage = PaginatedResult<SiteMod> & {
  relaxed: boolean;
  totalCount: number;
  degraded?: boolean;
};
