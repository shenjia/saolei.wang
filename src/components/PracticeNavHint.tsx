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
// 2026-11-30 三期（张老师报「导航气泡与首页『开始练习』气泡人数对不上」）：病根是
// usePracticeCount 每个挂载点各自 useState+setInterval——同一页两个 10s 定时器各打各的
// 拍，人数一变两边就差一拍。改成**模块级共享轮询单例**：一个定时器、一次 fetch、一份
// count，所有订阅者（桌面导航绿字/气泡、首页「开始练习」气泡、MobileNav 绿字）走
// useSyncExternalStore 读同一快照——同页任意两处数字永远同帧。SPA 站内导航时共享
// count 保留，重挂载的组件立刻显示上一拍数字并在下一拍刷新（旧实现要干等最多 10s）。
// active 谓词由「任一订阅者要求数据即轮询」合并：桌面 PracticeNavLink 无谓词 →
// MobileNav 桌面隐藏（active()=false）也不影响轮询照常。

import Link from "next/link";
import { useCallback, useSyncExternalStore } from "react";
import { useT, useLocale } from "./LocaleProvider";

const POLL_MS = 10_000;

/* ── 共享轮询单例 ─────────────────────────────────────────────────────────── */

type PracticeCountSub = { enabled: boolean; active?: () => boolean };
const subs = new Set<PracticeCountSub>();
const listeners = new Set<() => void>();
let sharedCount: number | null = null;
let sharedFirst: ReturnType<typeof setTimeout> | null = null;
let sharedTimer: ReturnType<typeof setInterval> | null = null;
let sharedSeq = 0;
let sharedOnVisible: (() => void) | null = null;

function emitShared() {
  for (const l of [...listeners]) l();
}

function pollShared() {
  if (document.visibilityState === "hidden") return; /* 后台标签页不打 */
  /* 任一订阅者要求数据才打（active 谓词合并：桌面断点 MobileNav 不算数） */
  let wanted = false;
  for (const s of subs) {
    if (s.enabled && (!s.active || s.active())) {
      wanted = true;
      break;
    }
  }
  if (!wanted) return;
  const seq = ++sharedSeq;
  void (async () => {
    try {
      const r = await fetch("/api/watch/online-count", { cache: "no-store" });
      if (!r.ok) return; /* 404 开关关闭：保持上一次状态 */
      const j = (await r.json()) as { ok?: boolean; count?: number };
      if (!j.ok || seq !== sharedSeq) return; /* 过期响应/失败保持上一拍 */
      const c = typeof j.count === "number" ? j.count : 0;
      if (c !== sharedCount) {
        sharedCount = c;
        emitShared();
      }
    } catch {
      /* 静默：增强链路，失败保持上一拍 */
    }
  })();
}

function startShared() {
  if (sharedTimer !== null) return;
  /* 首拍推到下一个宏任务（沿用二期理由：不在 effect 体内同步拉起） */
  sharedFirst = setTimeout(() => {
    pollShared();
  }, 0);
  sharedTimer = setInterval(() => {
    pollShared();
  }, POLL_MS);
  /* 页面不可见暂停；回前台立即补一拍 */
  sharedOnVisible = () => {
    if (document.visibilityState === "visible") pollShared();
  };
  document.addEventListener("visibilitychange", sharedOnVisible);
}

function stopSharedIfIdle() {
  if (subs.size > 0) return;
  if (sharedFirst !== null) {
    clearTimeout(sharedFirst);
    sharedFirst = null;
  }
  if (sharedTimer !== null) {
    clearInterval(sharedTimer);
    sharedTimer = null;
  }
  if (sharedOnVisible !== null) {
    document.removeEventListener("visibilitychange", sharedOnVisible);
    sharedOnVisible = null;
  }
  sharedCount = null; /* 无人订阅即重置，下次挂载重新首拍 */
  sharedSeq++; /* 作废在途响应 */
}

const getSharedSnapshot = () => sharedCount;

/** 全站当前正在练习的玩家人数（含自己；不论是否可旁观）——共享单例轮询
 *  /api/watch/online-count。返回 number|null：null＝尚无数据（SSR 首帧 / enabled=false /
 *  请求尚未返回）。enabled=false（游客）不参与「要求数据」判定、恒 null——hook 不能
 *  条件调用，用参数关闸。active：可选谓词（MobileNav 传 pollWhenMobile ≤960）——桌面
 *  断点下该组件被 CSS 隐藏；任一其他订阅者（如桌面导航）要求数据时轮询照常。
 *  失败/404 保持上一拍（增强链路，静默）。 */
export function usePracticeCount(enabled = true, active?: () => boolean): number | null {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const sub: PracticeCountSub = { enabled, active };
      subs.add(sub);
      listeners.add(onChange);
      startShared();
      return () => {
        subs.delete(sub);
        listeners.delete(onChange);
        stopSharedIfIdle();
      };
    },
    [enabled, active],
  );
  const count = useSyncExternalStore(subscribe, getSharedSnapshot, getSharedSnapshot);
  return enabled ? count : null;
}

/** 「全站有人在练习」——usePracticeCount 的 boolean 投影（count>0）。签名与一期一致，
 *  MobileNav 的调用不动。 */
export function usePracticeLive(enabled = true, active?: () => boolean): boolean {
  const count = usePracticeCount(enabled, active);
  return enabled && count !== null && count > 0;
}

/** 「X人正在练习」气泡文案的分色片段（导航「练习」与首页「开始练习」共用）：
 *  数字亮灰 .bt_num，其余文字继承气泡默认深灰。
 *  英文站文案「X players are playing」（2026-12-11 张老师定 practicing→playing；
 *  单人用单数键）——键带前导空格，zh 走原键原样回落，中文站逐字节不变。 */
export function PracticeCountText({ count }: { count: number }) {
  const t = useT();
  const isEn = useLocale() === "en";
  return (
    <>
      <b className="bt_num">{count}</b>
      {isEn
        ? t(count === 1 ? " player is playing" : " players are playing")
        : t(" 人正在练习")}
    </>
  );
}

/** 桌面导航「练习」入口（layout.tsx 是 RSC，轮询封装进本 client 组件）。
 *  只在登录态挂载——游客导航渲染普通 <Link>，零客户端 JS。 */
export function PracticeNavLink() {
  const t = useT();
  const count = usePracticeCount();
  const live = count !== null && count > 0;
  /* has_nav_bubble：有人练习时才给 <a> 加定位锚（CSS ① 块）——与气泡同闸，无气泡不需锚 */
  const cls = live ? "nav_practice_live has_nav_bubble" : undefined;
  return (
    <Link prefetch={false} href="/online" className={cls}>
      {t("练习")}
      {live && (
        <span className="nav_bubble" aria-hidden="true">
          <PracticeCountText count={count} />
        </span>
      )}
    </Link>
  );
}
