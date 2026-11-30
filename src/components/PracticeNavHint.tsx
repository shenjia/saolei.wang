"use client";

// 导航「练习」绿字指示器（2026-11-30 张老师需求，口径 10:13 三定——前两版把「他一进去
// 开玩就变绿」的「他」读成了「我」，整个口径反了）：
// **「只要全站有 ≥1 人在练习（不论是谁、不论是否可旁观），所有已登录用户的导航『练习』
// 变绿」**；没人练习回灰。游客走 nginx 整页缓存、不装指示器（恒灰）。
// 数据源 /api/watch/online-count（公开接口，只回人数、零查库，复用 livePracticers 3s 缓存）
// ——口径「不论是谁、不论可旁观」由接口保证。
// 节拍 10s（与练习页名单 .owb 同拍）；页面不可见（后台标签页）时暂停，回前台立即补一拍。
// 首帧不绿（SSR 无数据；登录态页面也有缓存层，服务端渲染会把某一刻的在线态冻进 HTML，
// 所以指示只能客户端拉），挂载后第一拍到达即变色——与 VsNavLink「SSR 首帧 false、挂载后
// 校准」同模式。
// 桌面 layout.tsx（PracticeNavLink，仅 session 存在时挂载）与移动 MobileNav（usePracticeLive
// + enabled=登录态）共用本文件，逻辑只此一份；游客两处都不挂载本组件/不调 hook。

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

const POLL_MS = 10_000;

/** 「全站有人在练习」——轮询 /api/watch/online-count，count>0 即 true。
 *  enabled=false（游客）不轮询、恒 false——hook 不能条件调用，用参数关闸。
 *  active：可选谓词（MobileNav 传 pollWhenMobile ≤960）——桌面断点下该组件被 CSS 隐藏，
 *  不重复轮询。失败/404 保持上一拍（增强链路，静默）。 */
export function usePracticeLive(enabled = true, active?: () => boolean): boolean {
  const [live, setLive] = useState(false);
  /* 代次号：丢弃过期响应；卸载后不再 setState */
  const seqRef = useRef(0);
  const aliveRef = useRef(true);

  const poll = useCallback(async () => {
    if (!enabled) return;
    if (document.visibilityState === "hidden") return; /* 后台标签页不打 */
    if (active && !active()) return;
    const seq = ++seqRef.current;
    try {
      const r = await fetch("/api/watch/online-count", { cache: "no-store" });
      if (!r.ok) return; /* 404 开关关闭：保持上一次状态 */
      const j = (await r.json()) as { ok?: boolean; count?: number };
      if (!aliveRef.current || seq !== seqRef.current || !j.ok) return;
      setLive(typeof j.count === "number" && j.count > 0);
    } catch { /* 静默：增强链路，失败保持上一拍 */ }
  }, [enabled, active]);

  useEffect(() => {
    if (!enabled) return;
    aliveRef.current = true;
    /* 首拍推到下一个宏任务：①首帧不绿是设计（SSR 无数据），不在 effect 体内同步拉起；
       ②react-hooks/set-state-in-effect 对「effect 内直接调用含 setState 的函数」报 error
       （静态分析，不辨 async）——走定时器与后续节拍同一条路径，语义等价 */
    const t0 = window.setTimeout(() => { void poll(); }, 0);
    const t = window.setInterval(() => { void poll(); }, POLL_MS);
    const onVis = () => { if (document.visibilityState === "visible") void poll(); };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      aliveRef.current = false;
      window.clearTimeout(t0);
      window.clearInterval(t);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [enabled, poll]);

  return enabled && live;
}

/** 桌面导航「练习」入口（layout.tsx 是 RSC，轮询封装进本 client 组件）。
 *  只在登录态挂载——游客导航渲染普通 <Link>，零客户端 JS。 */
export function PracticeNavLink() {
  const live = usePracticeLive();
  return (
    <Link prefetch={false} href="/online" className={live ? "nav_practice_live" : undefined}>
      练习
    </Link>
  );
}
