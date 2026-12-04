import { cookies } from "next/headers";
import { NextResponse } from "next/server";

import { ADMIN_SESSION_COOKIE, verifyAdminSessionToken } from "@/lib/admin/session";

/**
 * 前台是否应该显示「浏览量 / 收藏量」。
 *
 * 只有持有后台登录 Cookie 的浏览器返回 `admin: true`；其余访客一律 false。
 * 计数本身照常统计（浏览上报、收藏写入都不受影响），这里只管**要不要显示**。
 *
 * 为什么用 **POST** 而不是 GET：香港 nginx 的 `location /` 会把 GET 响应按
 * `$host$request_uri` 共享缓存 600 秒，而且 `proxy_ignore_headers Cache-Control`
 * 会无视 Next 发的 `no-store` —— 用 GET 的话，第一个请求的结果会被存下来发给所有人。
 * POST 不在 nginx 默认的 `proxy_cache_methods`（GET/HEAD）里，永远回源，不需要额外改反代。
 */
export async function POST() {
  const cookieStore = await cookies();
  const admin = await verifyAdminSessionToken(cookieStore.get(ADMIN_SESSION_COOKIE)?.value);

  return NextResponse.json(
    { admin },
    { headers: { "Cache-Control": "no-store, max-age=0" } },
  );
}
