"use client";

import { useEffect, useSyncExternalStore } from "react";

/**
 * 「当前浏览器是不是后台登录的那台机器」的客户端判断。
 *
 * 计数在 SSR 里**一律不渲染**：服务端不知道登录态，而且香港 nginx 会把 HTML 共享缓存
 * 给所有访客，按登录态渲染就等于把站长的视图发给别人。所以首屏一律隐藏，挂载后
 * 探测一次登录态，只有站长这台机器才把计数放出来。
 *
 * 整页只发一次探测请求（模块级缓存 + 共享同一个 Promise），所有卡片共用结果。
 */

let adminViewer = false;
let loaded = false;
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function ensureLoaded(): void {
  if (loaded || inflight) return;

  inflight = fetch("/api/viewer/admin", {
    method: "POST",
    // 只读探测：判断当前浏览器是否持有后台登录 Cookie，不读写任何业务数据。
    // 用 POST 的原因见 route.ts —— GET 会被反代共享缓存。
    credentials: "same-origin",
    cache: "no-store",
  })
    .then((response) => (response.ok ? response.json() : { admin: false }))
    .then((data: { admin?: boolean } | null) => {
      adminViewer = Boolean(data?.admin);
    })
    .catch(() => {
      // 探测失败按「不是站长」处理：宁可不显示，也不要把计数漏给访客
      adminViewer = false;
    })
    .finally(() => {
      loaded = true;
      inflight = null;
      emit();
    });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): boolean {
  return adminViewer;
}

/** 服务端渲染与 hydration 阶段一律 false，保证 HTML 上永远没有计数 */
function getServerSnapshot(): boolean {
  return false;
}

export function useAdminViewer(): boolean {
  const value = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  useEffect(() => {
    ensureLoaded();
  }, []);

  return value;
}
