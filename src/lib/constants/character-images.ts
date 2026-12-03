/**
 * 角色名 → 头像图片路径（对外入口）。
 *
 * 数据本体已搬到 `character-registry.ts`（与角色名单合并成唯一源头）。
 * 本文件保留原名导出与 `getCharacterImagePath`，因为 8 个组件都在 import 它。
 *
 * ⚠️ 加角色请改 `character-registry.ts` 的 CHARACTER_AVATARS，**不要**在这里加。
 */
import { CHARACTER_AVATARS } from "@/lib/constants/character-registry";

export const characterImageMap: Record<string, string> = CHARACTER_AVATARS;

/**
 * 头像存储根地址。必须是 NEXT_PUBLIC_*，因为这个函数会被客户端组件调用；
 * 默认值就是当前公开预览桶，与卡片图同一个域名（连接可以复用）。
 */
const CHARACTER_AVATAR_BASE =
  process.env.NEXT_PUBLIC_CHARACTER_AVATAR_BASE?.trim().replace(/\/+$/, "") ||
  process.env.NEXT_PUBLIC_COS_IMAGE_BASE?.trim().replace(/\/+$/, "") ||
  "https://wave-mod-preview-1327973389.cos.ap-guangzhou.myqcloud.com";

/**
 * 把 `/character-imgs/<文件名>` 本地路径解析成 COS 地址。
 *
 * 供「不在角色清单里、但同样要头像」的条目使用（目前是侧栏/drawer 的「全部」），
 * 避免在组件里重复拼 COS 前缀、绕开 NEXT_PUBLIC_* 的环境差异。
 */
export function getCharacterImageAssetUrl(localPath: string): string {
  // 映射表里是 /character-imgs/<原文件名>；COS 键保留中文原名，只做 URL 编码
  const prefix = "/character-imgs/";
  if (!localPath.startsWith(prefix)) return localPath;

  const filename = localPath.slice(prefix.length);
  return `${CHARACTER_AVATAR_BASE}/character-imgs/${encodeURIComponent(filename)}`;
}

/** 根据角色名获取头像 URL，无头像时返回 null */
export function getCharacterImagePath(label: string): string | null {
  const localPath = characterImageMap[label];
  if (!localPath) return null;
  return getCharacterImageAssetUrl(localPath);
}

/**
 * 「全部」分类的合成头像（四名角色 2×2 合影）。
 *
 * 它不是数据库里的 character 值，**不能**登记进 CHARACTER_AVATARS ——
 * `characters` 由那张表派生，登记后会凭空多出一个叫「全部」的分类。
 */
export function getAllCategoryImagePath(): string {
  return getCharacterImageAssetUrl("/character-imgs/全部.webp");
}
