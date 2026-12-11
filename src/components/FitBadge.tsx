"use client";

// 军衔徽章（纯透传形态，2026-12-12 张老师定「中文版永久显示军衔名，只有英文版隐藏」）：
// hideName 语义回归调用方（e469fd3f 起调用方传 hideName={locale === "en"}）——
// 中文版恒显示军衔名（零测量零回流），英文版仍只渲染盾形徽章（hover 气泡出全称）。
//
// ⚠️ 历史（2026-12-10 03:35 张老师定「宽度自适应」→ 12-11 张老师撤下 → 12-12 改口径）：
// 原实现「行宽放得下就显示军衔名，放不下才隐藏」——逐子项克隆进 max-content
// 探针逐个量宽 + ResizeObserver 重测。每行 N 次强制同步回流，首页 60~80 行
// × ~8 子项 = 数百次 layout thrashing，弱机水合期主线程被堵 15s（nova8 点
// 汉堡无响应、电脑看首页卡顿的根因）。批量探针优化（单探针一次回流）上线后
// 6x 节流实测仍 ~8s 阻塞——测量本身（cloneNode 大 DOM + 强制回流）成本不可
// 接受。12-11 张老师定：不测量了，FitBadge 一度恒传 hideName=true（中英全隐）；
// 12-12 张老师定：中文版军衔名应永久显示，只英文版隐藏——撤掉恒传，恢复透传。
//
// 适用处：排行榜 li、录像表 td.name、动态表 tr 等含 .avatar_link + 徽章的行。

import { type ComponentProps, type ReactNode } from "react";
import { TitleBadge } from "./TitleBadge";

export function FitBadge(props: ComponentProps<typeof TitleBadge>) {
  return (
    <span className="fit_badge">
      <TitleBadge {...props} />
    </span>
  );
}

/** 作用域批量隐藏（仅英文版，2026-12-12 张老师定「中文版永久显示军衔名」）：
 *  容器内全部含 .avatar_link + .title 的行（VideoRows 渲染的 TitleBadge 不经
 *  FitBadge）——恒挂 fit_scope_hidden 容器类，英文版军衔名由 CSS
 *  `body.en .fit_scope_hidden .title em` 隐藏（globals.css）；中文版不隐藏。
 *  原逐行测量 + ResizeObserver 已随「不测量」决策整体撤下（2026-12-11 张老师定），
 *  零 JS 零回流。调用处：首页录像版块（#video td.name）、比赛页录像表（td.name）。 */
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
