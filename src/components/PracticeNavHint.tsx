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
//
// 2026-11-30 二期（张老师要求）：hover 导航「练习」在**下方**出气泡「X人正在练习」——
// X＝全站当前正在练习的玩家人数（含自己，张老师定与导航绿字同口径）、亮灰 #b1b1a4，
// 其余文字深灰 #939387。方向朝下是张老师对导航的明确指定（全站铁律「气泡一律朝上」
// 的例外：导航贴页顶，上方没有空间）。
// 实现：轮询抽成通用 usePracticeCount（返回人数 number|null，null＝尚无数据）；
// usePracticeLive 保留原 boolean 签名（MobileNav 零改动），内部改调 usePracticeCount。
// 气泡是 <a> 内的实元素 span.nav_bubble（data-tip::after 的 content 是纯文本没法分色），
// hover/focus-visible 才显；数据未到（count===null）时不渲染气泡——宁可晚 10s 也不显空文案。
// 2026-11-30 11:5x 张老师定：**没人练习（count===0）时同样不渲染气泡**——hover 出个
// 「0人正在练习」很奇怪。与绿字同闸（live＝count>0）：有人＝绿字+气泡，没人＝灰字无气泡。
// 定位锚类 has_nav_bubble 一并只在有人时挂（无气泡就不需要锚，<a> 保持原样）。

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

const POLL_MS = 10_000;

/** 全站当前正在练习的玩家人数（含自己；不论是否可旁观）——轮询 /api/watch/online-count。
 *  返回 number|null：null＝尚无数据（SSR 首帧 / enabled=false / 请求尚未返回）。
 *  enabled=false（游客）不轮询、恒 null——hook 不能条件调用，用参数关闸。
 *  active：可选谓词（MobileNav 传 pollWhenMobile ≤960）——桌面断点下该组件被 CSS 隐藏，
 *  不重复轮询。失败/404 保持上一拍（增强链路，静默）。 */
export function usePracticeCount(enabled = true, active?: () => boolean): number | null {
  const [count, setCount] = useState<number | null>(null);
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
      setCount(typeof j.count === "number" ? j.count : 0);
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

  return enabled ? count : null;
}

/** 「全站有人在练习」——usePracticeCount 的 boolean 投影（count>0）。签名与一期一致，
 *  MobileNav 的调用不动。 */
export function usePracticeLive(enabled = true, active?: () => boolean): boolean {
  const count = usePracticeCount(enabled, active);
  return enabled && count !== null && count > 0;
}

/** 「X人正在练习」气泡文案的分色片段（导航「练习」与首页「开始练习」共用）：
 *  数字亮灰 .bt_num，其余文字继承气泡默认深灰。 */
export function PracticeCountText({ count }: { count: number }) {
  return (
    <>
      <b className="bt_num">{count}</b> 人正在练习
    </>
  );
}

/** 桌面导航「练习」入口（layout.tsx 是 RSC，轮询封装进本 client 组件）。
 *  只在登录态挂载——游客导航渲染普通 <Link>，零客户端 JS。 */
export function PracticeNavLink() {
  const count = usePracticeCount();
  const live = count !== null && count > 0;
  /* has_nav_bubble：有人练习时才给 <a> 加定位锚（CSS ① 块）——与气泡同闸，无气泡不需锚 */
  const cls = live ? "nav_practice_live has_nav_bubble" : undefined;
  return (
    <Link prefetch={false} href="/online" className={cls}>
      练习
      {live && (
        <span className="nav_bubble" aria-hidden="true">
          <PracticeCountText count={count} />
        </span>
      )}
    </Link>
  );
}
