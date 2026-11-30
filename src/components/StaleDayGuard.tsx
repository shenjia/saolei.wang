"use client";

// 跨天旧页自愈守卫（2026-12-01，张老师定方案）：SSR 页面下发渲染日序号（+08:00
// 天序号，与 practice_daily.day 同式，lib/practice.todayDayIdx），回前台时与本地
// 日序号比对，跨天则一次性 location.reload()——吃新一天 SSR 快照。
//
// 背景（用户 27228 实锤案例）：练习页「今日统计」全是 SSR 一次性注入快照、无客户端
// 刷新通道；浏览器退出再进（标签恢复/bfcache/会话恢复）会还原跨天前渲染的旧页面
// 且不重新请求，旧「今日」数据一直挂着（11-29 回前台显示 11-28 快照：54 局/活跃
// +325/18 BV/15 PB），且 bumpToday 等内存计数在旧基线上继续累加，刷新才自愈。
//
// 触发时机：pageshow(persisted=true)（bfcache 恢复）+ visibilitychange→visible
// （回前台）。不在定时器里轮询——守卫只在「页面重新被看到」的瞬间需要出手。
//
// ⚠️ 不打断对局（张老师定）：练习页正在打时（#gboard[data-started] 存在，含结算
// 面板期间）不 reload，改挂 MutationObserver 等 data-started 撤除（=新局重置回到
// 未开始，见 OnlinePlay startTimer 注）——恰是局间空档，对局零影响。#gboard 不
// 存在（首页等页面）视为无对局直接刷。
//
// 防重载死循环：sessionStorage 按渲染日序号记账，同序号只刷一次——重载后若仍是
// 旧序号（客户端钟异常等）不再刷。客户端钟慢于服务端（localDay < day）也不刷。

import { useEffect } from "react";

const SKEY = "stale_day_reload";

export default function StaleDayGuard({ day }: { day: number }) {
  useEffect(() => {
    if (day <= 0) return;
    const localDay = () => Math.floor((Date.now() / 1000 + 28800) / 86400);
    let armed = false; // MutationObserver 只挂一次，防多轮回前台重复挂
    let mo: MutationObserver | null = null;
    const markAndReload = () => {
      try {
        // 每个渲染日序号只刷一次：重载后 SSR 日序号会更新；若仍同序号（钟异常）不刷
        if (sessionStorage.getItem(SKEY) === String(day)) return;
        sessionStorage.setItem(SKEY, String(day));
      } catch {
        /* 隐私模式等拿不到 sessionStorage：照样刷（最坏情况多刷一次，无死循环——
           刷新后 SSR 序号已是新日，localDay() <= day 不再触发） */
      }
      location.reload();
    };
    const check = () => {
      if (localDay() <= day) return; // 未跨天（含客户端钟偏慢）不刷
      const g = document.getElementById("gboard");
      if (g && g.dataset.started !== undefined) {
        // 对局进行中（含结算面板期）：等 data-started 撤除（局间空档）再刷
        if (armed) return;
        armed = true;
        mo = new MutationObserver(() => {
          if (g.dataset.started === undefined) {
            mo?.disconnect();
            mo = null;
            if (localDay() > day) markAndReload(); // 撤除到回调间可能又跨回当天，复核
          }
        });
        mo.observe(g, { attributes: true, attributeFilter: ["data-started"] });
        return;
      }
      markAndReload();
    };
    const onVis = () => {
      if (document.visibilityState === "visible") check();
    };
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) check();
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
