
"use client";

// ⚠️ 两栖组件：同时被服务端页面（首页 PracticeToday）与客户端组件（练习页 OnlinePlay）引用，
// 出现在客户端 bundle 里——必须用 useT() 取翻译，绝不能用 getI18n()（会带进 next/headers，
// 整站 500，2026-12-09 实证）。

import { useT } from "./LocaleProvider";

// 「今日已收集 x BV / 创造 y PB　活跃+z」行内段（2026-11-08 张老师统一版式）：
// 首页 PracticeToday 的 pt_ranked 行与练习页 OnlinePlay 的 op_ranked 行共用，
// 版式一次定稿两处同步。颜色类（bv/zero/pbv/actv）不带样式——由各页自己的
// 选择器（.practice_today .pt_ranked / #online_play .op_ranked）按各自的
// 字号灰阶口径着色。数值直接渲染（SSR 初值即真值）；练习页传 id* 挂点供
// paintRanked 命令式直写（局终/上传成功实时自增，同 op_today 口径）。
export function RankedTodayLine({
  beg,
  int,
  exp,
  pb,
  act,
  idBv,
  idPb,
  idAct,
}: {
  /** 初/中/高级今日新收集 BV 数（渲染为三者合计单值） */
  beg: number;
  int: number;
  exp: number;
  /** 今日创造 PB 次数（打破本BV最好成绩，与列表黄点 pb_bv 同源） */
  pb: number;
  /** 今日活跃值（活跃榜 active_points 同口径的当日值：练习点+登录 1+观看+录像+评论，
   *  2026-11-11 张老师定：恒 ≥1 不可能加 0） */
  act: number;
  /** 练习页命令式直写挂点 id（首页不传） */
  idBv?: string;
  idPb?: string;
  idAct?: string;
}) {
  const t = useT();
  const bv = beg + int + exp;
  return (
    <>
      <span className="lead">{t("今日已收集")}</span>
      <b className={`bv${bv > 0 ? "" : " zero"}`} id={idBv}>
        {bv}
      </b>
      <span className="lead">BV</span>
      <span className="sep">/</span>
      <span className="pbpart">
        {/* 「创造」后空格（2026-12-12 张老师定）；en.json「创造」="set" 无尾空格，空格统一 JSX 给 */}
        {t("创造")}{" "}<b className={`pbv${pb > 0 ? "" : " zero"}`} id={idPb}>{pb}</b> PB
      </span>
      <span className="actpart">
        {/* 语境键「活跃（今日统计）」=Activity（2026-12-10 张老师定）：这里是「今日活跃值 +N」的数值标签；
            通用键「活跃」→Active 留给排行导航 tab / 排行榜列头（同「活跃（雷达标题）」拆键先例） */}
        {t("活跃（今日统计）")}<b className={`actv${act > 0 ? "" : " zero"}`} id={idAct}>+{act}</b>
      </span>
    </>
  );
}
