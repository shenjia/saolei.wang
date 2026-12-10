"use client";

// 首页侧栏「开始练习」「传录像」按钮的 hover 气泡（2026-11-30 张老师要求）：
//  · 「开始练习」按钮**下方**出「X人正在练习」——X 亮灰 #b1b1a4、其余深灰 #939387
//  · 「传录像」按钮**下方**出「你还可以上传 X 个录像」——同配色
// 11:03 二轮张老师定：「按钮的 hover 气泡也改下面吧，统一视觉」+ 加上指小三角指向源头
//   ——与导航「练习」气泡同向同形，本组是全站「气泡朝上」铁律的例外（CSS 块有注）。
// 两者都是 <Link>（RSC page.tsx 渲染）里的实元素子节点——page.tsx 是服务端组件，
// 轮询/拉取封装进本 client 组件，由 page.tsx 作为 children 塞进 <Link>。
// 「开始练习」：复用 usePracticeCount（与导航「练习」绿字/气泡同用页面级共享轮询
//   单例——一个定时器、一份 count，同一页面任意两处数字永远同帧，2026-11-30 三期）。
//   未登录也渲染（按钮未登录就在）——usePracticeCount 不依赖登录态；未登录走 nginx
//   整页缓存时页面是静态 HTML，挂载后第一拍才出气泡（设计：首帧无数据不显空文案）。
// 「传录像」：仅登录态渲染（page.tsx 把关，未登录无此按钮）。数据源
//   /api/account/upload-quota（登录态，与上传页「还能上传 N 个」同源），**hover 时拉**、
//   不轮询——额度只在成功上传后变化，首页停留期间几乎不变，没必要定时打接口；
//   拉到后缓存到组件生命周期内，再次 hover 不重拉（上传要离开首页，回来是重挂载自然刷新）。

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { PracticeCountText, usePracticeCount } from "./PracticeNavHint";
import { useT } from "./LocaleProvider";

/** 气泡壳：hover/focus-visible 才显（CSS .entry_bubble，朝下弹 + ::before 上指三角）；
 *  数据未到不渲染——父级 <Link> 由 CSS 加 position:relative 作锚（#play_row a / #play_entry） */
function EntryBubble({ children }: { children: ReactNode }) {
  return (
    <span className="entry_bubble" aria-hidden="true">
      {children}
    </span>
  );
}

/** 「开始练习」气泡：全站正在练习人数（含自己）。
 *  数据未到（null）或 **没人练习（0）** 都不渲染（2026-11-30 11:5x 张老师定：hover 出个
 *  「0人正在练习」很奇怪，与导航「练习」气泡同闸）——轮询照常，有人了自然出。 */
export function PracticeEntryTip() {
  const count = usePracticeCount();
  if (!count) return null;
  return (
    <EntryBubble>
      <PracticeCountText count={count} />
    </EntryBubble>
  );
}

/** 「传录像」气泡：每周上传剩余额度，hover 宿主按钮时拉一次。
 *  数据未到时本组件渲染 null（无 DOM）——hover 监听不能挂在自己身上，
 *  改挂宿主 <a>（本组件在 <Link> 内，用 ref 取 .closest("a")）。 */
export function UploadEntryTip() {
  const t = useT();
  const [remaining, setRemaining] = useState<number | null>(null);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const aliveRef = useRef(true);
  const loadingRef = useRef(false);

  /* 哨兵 span：只为拿宿主 <a>；数据到了换成真气泡 */
  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  const load = useCallback(async () => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    try {
      const r = await fetch("/api/account/upload-quota", { cache: "no-store" });
      if (!r.ok) return;
      const j = (await r.json()) as { ok?: boolean; remaining?: number };
      if (!aliveRef.current || !j.ok || typeof j.remaining !== "number") return;
      setRemaining(j.remaining);
    } catch { /* 静默：拉不到就不显气泡 */ }
    finally { loadingRef.current = false; }
  }, []);

  /* 首次 hover 宿主按钮 → 拉额度（一次性监听，拉过即拆） */
  useEffect(() => {
    const host = anchorRef.current?.closest("a");
    if (!host) return;
    const onEnter = () => { void load(); };
    host.addEventListener("mouseenter", onEnter);
    return () => host.removeEventListener("mouseenter", onEnter);
  }, [load]);

  if (remaining === null) {
    return <span ref={anchorRef} className="entry_bubble_probe" aria-hidden="true" />;
  }
  return (
    <EntryBubble>
      {t("你还可以上传")}<b className="bt_num">{remaining}</b> {t("个录像")}</EntryBubble>
  );
}
