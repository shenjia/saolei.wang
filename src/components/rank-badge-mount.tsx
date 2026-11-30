"use client";

// 命令式 DOM 内挂一枚军衔徽章（2026-11-30 张老师需求「旁观页和练习页『XX来了』文案
// 在名字后加军衔徽章（人神界体系不加），尺寸和人名一致」）。
//
// 为什么要单独一个文件：RankBadge.tsx 被服务端组件（titles/page.tsx 等）直接 import，
// 不能在它顶层引 react-dom/client（RSC 构建会拒）。这里只服务客户端命令式场景。
//
// 「来了」行堆是命令式节点（透明度阶梯依赖节点复用，不能改成 React 状态渲染），JSX
// 挂不进去——与练习页雷达 VideoAnalysisRadar 同一手法：createRoot + flushSync 把
// <RankBadge> 同步落地到 parent 内（flushSync 保证调用方紧接着量几何时 DOM 已在）。

import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { RankBadge } from "./RankBadge";

/**
 * 在 parent 内挂一枚军衔徽章，返回 dispose。宿主 remove 行之前**必须调用** dispose
 * （卸 React root，防泄漏；幂等）。title 为空串＝不挂任何东西，dispose 为空操作。
 */
export function mountRankBadge(parent: Element, title: string): () => void {
  if (!title) return () => { /* 无军衔：不挂 */ };
  const host = document.createElement("span");
  host.className = "rank-badge-host";
  parent.appendChild(host);
  const root = createRoot(host);
  flushSync(() => root.render(<RankBadge title={title} />));
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    try { root.unmount(); } catch { /* 已卸载 */ }
    host.remove();
  };
}
