"use client";

// 军衔徽章（恒隐藏军衔名形态，2026-12-11 张老师定）：只渲染盾形徽章，
// 军衔名整段隐藏（hover 气泡仍出全称，与英文版 hideName 同形态）。
//
// ⚠️ 历史（2026-12-10 03:35 张老师定「宽度自适应」→ 12-11 张老师撤下）：
// 原实现「行宽放得下就显示军衔名，放不下才隐藏」——逐子项克隆进 max-content
// 探针逐个量宽 + ResizeObserver 重测。每行 N 次强制同步回流，首页 60~80 行
// × ~8 子项 = 数百次 layout thrashing，弱机水合期主线程被堵 15s（nova8 点
// 汉堡无响应、电脑看首页卡顿的根因）。批量探针优化（单探针一次回流）上线后
// 6x 节流实测仍 ~8s 阻塞——测量本身（cloneNode 大 DOM + 强制回流）成本不可
// 接受。张老师定：不测量了，凡原本要测量的板块统统隐藏军衔名。
//
// 适用处：排行榜 li、录像表 td.name、动态表 tr 等含 .avatar_link + 徽章的行
// （全站统一只显示徽章）。

import { type ComponentProps, type ReactNode } from "react";
import { TitleBadge } from "./TitleBadge";

export function FitBadge(props: ComponentProps<typeof TitleBadge>) {
  return (
    <span className="fit_badge">
      <TitleBadge {...props} hideName={true} />
    </span>
  );
}

/** 作用域批量隐藏：容器内全部含 .avatar_link + .title 的行（VideoRows 渲染的
 *  TitleBadge 不经 FitBadge）——恒挂 fit_scope_hidden 容器类，军衔名由 CSS
 *  `.fit_scope_hidden .title em` 隐藏（globals.css）。原逐行测量 + ResizeObserver
 *  已随「不测量」决策整体撤下（2026-12-11 张老师定），零 JS 零回流。
 *  调用处：首页录像版块（#video td.name）、比赛页录像表（td.name）。 */
export function FitNamesScope({
  children,
  selector = "td.name, li",
}: {
  children: ReactNode;
  selector?: string;
}) {
  void selector; // 签名兼容保留；隐藏已 CSS 化，不再按选择器逐行挂类
  return <div className="fit_scope_hidden">{children}</div>;
}
