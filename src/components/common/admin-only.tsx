"use client";

import type { ReactNode } from "react";

import { useAdminViewer } from "@/lib/admin/use-admin-viewer";

/**
 * 只有后台登录的浏览器才渲染子节点。
 *
 * 给服务端组件里的计数用：SSR 一律输出 fallback（默认什么都不渲染），客户端探测到
 * 登录态后再补出真实值。这样共享缓存的 HTML 对访客永远不含计数。
 */
export function AdminOnly({
  children,
  fallback = null,
}: {
  children: ReactNode;
  fallback?: ReactNode;
}) {
  return useAdminViewer() ? <>{children}</> : <>{fallback}</>;
}
