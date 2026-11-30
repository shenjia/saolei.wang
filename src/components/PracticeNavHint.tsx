"use client";

// 导航「练习」绿字指示器（2026-11-30 张老师定）。
// 口径（09:29 改定，推翻首版「全站有人练习就绿」）：**「已登录用户自己开始游戏就变绿」**
//   ——游客恒灰（页面吃 nginx 游客整页缓存，不为指示器破缓存、也不装轮询）；他人在线
//   与否与本机导航无关，纯客户端本地判定，零网络请求。
// **09:41 张老师纠偏「F2 重开/切级别不应该回灰。只要开过并停留在练习页，本地就一直绿」**：
//   绿字＝「在练习页**开过至少一局**」的锁存态——首开置绿后，局内重开/切级别/局终都不
//   回灰；**离开练习页**才回灰，再进来要重新首开才算。
// 数据源：练习页 OnlinePlay.startTimer 在 #gboard 打 data-started="1"（所有模式·所有开局
//   路径的唯一收口，排行/练习/自定义盘同源），reset()（重开/切级别）清掉——所以本 hook
//   **只认置 1、忽略清除**（锁存），不能拿 data-started 的瞬时值当绿字。与 11-29 20:55
//   「开局自动折叠练习名单」OnlineWatchBar 监听的是同一个 DOM 信号。
// 为什么不走服务端（/api/watch/heartbeat → livePracticers）：心跳只在**排行局且开旁观**
//   时才发（sendLiveHeartbeat 首行 !ranked 即 return、!spectateOn 也 return）——拿它当
//   「我在玩」会让练习局/关旁观的人永远不绿，口径对不上；而且自己「在不在玩」本机就知道，
//   没必要绕服务端一圈。
// 首帧不绿：#gboard 由练习页客户端挂载后才有，layout 在它之前渲染——useEffect 挂载后
//   同步一次 + MutationObserver 盯属性变化即可，无 SSR 不一致问题（初始态双方都是 false）。
// 桌面 layout.tsx（PracticeNavLink，仅 session 存在时挂载）与移动 MobileNav（usePracticeLive
//   + 登录态）共用本文件，逻辑只此一份；游客两处都不挂载本组件/不调 hook。

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

/** 「我在练习页开过至少一局」（锁存）——盯 #gboard[data-started]，只认置 1、忽略清除。
 *  enabled=false（游客）时不装 observer、恒 false——hook 不能条件调用，用参数关闸。
 *  游客页面是整页缓存，不为指示器装任何客户端监听。
 *  ⚠️ 依赖 pathname：本 hook 挂在 layout 级组件（PracticeNavLink / MobileNav），软导航
 *  （如首页点「练习」）时 layout 不重挂、effect 不会重跑——不加 pathname 依赖的话
 *  #gboard 是导航后才出现的，observer 永远挂不上（2026-11-30 实测：首开 data-started=1
 *  但导航不绿）。usePathname 变化驱动 effect 重跑，commit 后 #gboard 已在 DOM。 */
export function usePracticeLive(enabled = true): boolean {
  const [live, setLive] = useState(false);
  const pathname = usePathname();
  /* 「在练习页」纯渲染期派生（#gboard 只由 OnlinePlay 创建，OnlinePlay 只挂在 /online）——
     离开练习页后即便 live 残留 true，返回也恒 false，不必在 effect 里 setState 清态
     （项目 react-hooks/set-state-in-effect 禁止 effect 内同步 setState） */
  const onPracticePage = pathname === "/online";
  /* 锁存复位：每次「进入」练习页都要从灰开始（上一轮残留的 true 不能带进来——否则离开
     再回来不首开就绿）。渲染期对比上次 onPracticePage（MobileNav 收菜单同模式），false→true
     跳变即复位；不用 effect，不触发 set-state-in-effect */
  const [wasOnPage, setWasOnPage] = useState(onPracticePage);
  if (onPracticePage !== wasOnPage) {
    setWasOnPage(onPracticePage);
    if (onPracticePage) setLive(false);
  }
  useEffect(() => {
    if (!enabled || !onPracticePage) return;
    const board = document.getElementById("gboard");
    if (!board) return;
    /* 只锁存置 1：reset() 清 data-started 时 observer 照常回调，但此处不置 false */
    const sync = () => { if (board.dataset.started === "1") setLive(true); };
    sync();
    const mo = new MutationObserver(sync);
    mo.observe(board, { attributes: true, attributeFilter: ["data-started"] });
    return () => mo.disconnect();
  }, [enabled, onPracticePage]);
  return enabled && onPracticePage && live;
}

/** 桌面导航「练习」入口（layout.tsx 是 RSC，DOM 监听封装进本 client 组件）。
 *  只在登录态挂载——游客导航渲染普通 <Link>，零客户端 JS。 */
export function PracticeNavLink() {
  const live = usePracticeLive();
  return (
    <Link prefetch={false} href="/online" className={live ? "nav_practice_live" : undefined}>
      练习
    </Link>
  );
}
