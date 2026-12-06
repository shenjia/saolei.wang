"use client";

// 旧页自愈守卫（2026-12-01 跨天版；2026-12-05 扩展「从历史记录回来显示旧数据」）
//
// 背景：练习页「今日统计/今日已收集/比赛成绩」与首页「今日练习」块全是 SSR 一次性
// 注入快照（OnlinePlay 的 todayW/todayP/rtState 是 effect 闭包变量，只在局终自增，
// 没有从 props 重同步的通道），客户端无刷新通道。以下情况会把**渲染那一刻**的旧页面
// 原样端回来、不重新请求：
//   ① 跨天（27228 案例，2026-12-01）：浏览器退出再进/标签恢复还原的是昨天渲染的快照
//      （11-29 回前台显示 11-28 的 54 局/活跃 +325/18 BV/15 PB），且 bumpToday 等内存
//      计数在旧基线上继续累加；
//   ② bfcache 恢复（2026-12-05 张老师报「从 Chrome 历史记录打开练习页还是之前的数据，
//      刷新一次才更新」）：整页跳走再后退/从历史记录回来，页面从内存原样解冻——
//      pageshow.persisted=true，文档请求 0 次，闭包变量停在冻结前。全站无 unload/
//      beforeunload 监听（bfcache 头号失格项），练习页是 bfcache 合格页。
// 服务端与 CDN 均无辜（/online 登录态 X-Cache-Status: BYPASS、Cache-Control: no-cache,
// must-revalidate、CDN DYNAMIC；Next 文档明示「页面在浏览器后退/前进导航时被复用」，
// staleTimes 改不了）——只能在客户端检测到「旧页被重新看到」时 reload 一次吃新 SSR。
//
// 两条规则（均受对局保护约束）：
//   R1 跨天：本地日序号 > 渲染日序号 → reload（既有口径不变）。触发点：
//      pageshow(persisted) + visibilitychange→visible；
//   R2 bfcache 恢复：pageshow(persisted=true) → reload，不论是否跨天、离开多久。
//
// ⚠️ 不打断对局（2026-12-01 张老师定）：练习页正在打时（#gboard[data-started] 存在，含
// 结算面板期间）不 reload，改挂 MutationObserver 等 data-started 撤除（=新局重置回到
// 未开始，见 OnlinePlay startTimer 注）——恰是局间空档，对局零影响。R2 同受此约束：
// bfcache 恢复时若对局中，权威通道会自行重连（ranked-authority-client onclose），
// 此时 reload 会毁掉进行中的对局。#gboard 不存在（首页等页面）视为无对局直接刷。
//
// 延迟后的复核：R1 是「状态判定」——对局可能打很久，撤除时重新比对日序号（原口径）；
// R2 是「一次性意图」——页面确系从内存解冻的旧快照，这一事实不随对局时长改变，
// 撤除时直接刷。
//
// 防重载死循环：sessionStorage 按渲染时刻记账，同一份渲染只刷一次——重载后
// performance.timeOrigin 必然变化（新文档）。客户端钟慢于服务端（localDay < day）
// 不触发 R1。

import { useEffect } from "react";

const SKEY = "stale_reload_at";

export default function StaleDayGuard({ day }: { day: number }) {
  useEffect(() => {
    const localDay = () => Math.floor((Date.now() / 1000 + 28800) / 86400);
    /** 本次渲染的记账键：文档起点时刻 + 日序号。reload 得到新文档 → timeOrigin 变 → 键变 */
    const stamp = `${Math.round(performance.timeOrigin)}:${day}`;
    let armed = false; // MutationObserver 只挂一次，防多次触发重复挂
    let mo: MutationObserver | null = null;

    const reload = () => {
      try {
        // 同一份渲染只刷一次：防「reload 后仍拿到同一份页面」时死循环
        if (sessionStorage.getItem(SKEY) === stamp) return;
        sessionStorage.setItem(SKEY, stamp);
      } catch {
        /* 隐私模式等拿不到 sessionStorage：照样刷。无死循环——R1 重载后 SSR 日序号
           已是新日（localDay() <= day）；R2 只在 bfcache 恢复那一下触发，reload 得到的
           是全新文档（非 bfcache 恢复），不会再触发 R2 */
      }
      location.reload();
    };
    /** 对局中 → 挂观察等局间空档（撤除时按 reason 复核）；否则立即刷 */
    const reloadWhenIdle = (reason: "day" | "bfcache") => {
      const g = document.getElementById("gboard");
      if (g && g.dataset.started !== undefined) {
        if (armed) return;
        armed = true;
        mo = new MutationObserver(() => {
          if (g.dataset.started === undefined) {
            mo?.disconnect();
            mo = null;
            if (reason === "day" && localDay() <= day) return; // 撤除到回调间可能又跨回当天，复核
            reload();
          }
        });
        mo.observe(g, { attributes: true, attributeFilter: ["data-started"] });
        return;
      }
      reload();
    };
    const crossedDay = () => day > 0 && localDay() > day;

    const onVis = () => {
      // 回前台（切标签/最小化回来）：只判 R1。R2 由 pageshow(persisted) 独占——
      // 页面若未经 bfcache 而是被重新加载，visibilitychange 不会多触发一次 visible
      if (document.visibilityState === "visible" && crossedDay()) reloadWhenIdle("day");
    };
    const onPageShow = (e: PageTransitionEvent) => {
      if (!e.persisted) return; // 首次加载/普通导航：全新文档，无需自愈
      if (crossedDay()) {
        reloadWhenIdle("day"); // 跨天 + bfcache：按 R1 走（多一道复核，无害）
        return;
      }
      reloadWhenIdle("bfcache"); // R2
    };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pageshow", onPageShow);
      mo?.disconnect();
    };
  }, [day]);
  return null; // 纯守卫，零 DOM
}
