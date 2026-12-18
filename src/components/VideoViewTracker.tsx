"use client";

import { useEffect } from "react";

/**
 * 录像浏览上报客户端组件（2026-12-18 张老师定：点击计数从页面渲染剥离）
 * - 详情页挂载时异步上报一次；服务端 uniqueVideoAction 保留
 *   「相邻同 IP 只计一次」闸门，这里只是省流量的第一道客户端去重
 * - 不带 JS 的爬虫（含攻击流量）不执行本组件，天然不计数
 * - 发送失败静默忽略（浏览计数是尽力而为的统计）
 */
export function VideoViewTracker({ videoId }: { videoId: number }) {
  useEffect(() => {
    if (!Number.isInteger(videoId) || videoId <= 0) return;
    // 页内去重：同一页面会话内同一录像只报一次（StrictMode 双执行/重挂载不计）
    const key = `video-view:${videoId}`;
    try {
      if (sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, "1");
    } catch {
      // 隐私模式等 sessionStorage 不可用：照常上报，服务端闸门兜底
    }
    fetch("/api/video/view", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ videoId }),
      keepalive: true,
    }).catch(() => {});
  }, [videoId]);
  return null;
}
