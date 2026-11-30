import "server-only";

import COS from "cos-nodejs-sdk-v5";

import { getServerCosEnv } from "@/lib/cos/server-config";

/** 问题解答图片统一放在这个前缀下；删除只允许动这个前缀内的对象 */
export const TROUBLESHOOTING_COS_PREFIX = "troubleshooting/";

/**
 * 从 COS 公开 URL 反推对象键；域名不是本站 bucket 时返回 null。
 *
 * 纯函数：只做「是不是我们 bucket 的地址 + 路径转对象键」，不碰网络。
 * URL 上的 `?imageMogr2/...` 查询串会被忽略（那是渲染层拼的，不是对象键的一部分）。
 */
export function cosObjectKeyFromPublicUrl(
  publicUrl: string,
  bucket: string,
  region: string,
): string | null {
  if (!publicUrl) return null;

  try {
    const parsed = new URL(publicUrl);
    const expectedHost = `${bucket.trim()}.cos.${region.trim()}.myqcloud.com`;
    if (parsed.hostname !== expectedHost) return null;

    const key = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
    return key || null;
  } catch {
    return null;
  }
}

/**
 * 删除一张问题解答图片。
 *
 * 只接受本站 COS bucket、且对象键位于 `troubleshooting/` 之下的地址 —— 后台表单
 * 是管理员可输入的，不能让它变成一个「填任意 COS 地址就能删对象」的接口。
 */
export async function deleteTroubleshootingImageByUrl(publicUrl: string): Promise<void> {
  const env = getServerCosEnv();
  if (!env) {
    throw new Error("缺少 COS 服务端配置（COS_SECRET_ID / COS_SECRET_KEY / COS_BUCKET / COS_REGION）。");
  }

  const key = cosObjectKeyFromPublicUrl(publicUrl, env.bucket, env.region);
  if (!key) {
    throw new Error("只允许删除本站 COS 上的图片。");
  }
  if (!key.startsWith(TROUBLESHOOTING_COS_PREFIX)) {
    throw new Error("只允许删除问题解答目录（troubleshooting/）下的图片。");
  }

  const cos = new COS({ SecretId: env.secretId, SecretKey: env.secretKey });

  await new Promise<void>((resolve, reject) => {
    cos.deleteObject({ Bucket: env.bucket, Region: env.region, Key: key }, (error) => {
      if (error) {
        reject(new Error(`COS 删除失败：${error.message}`));
        return;
      }
      resolve();
    });
  });
}
