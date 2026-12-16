// 军衔玩家列表（2026-09-24 张老师要求改版）：
// - 顶部：完整大徽章（与军衔页卡片一致的 RankBadge 大图，由服务端页渲染）
// - 表格：照搬排行榜 RankingTable 编排（排名/姓名/军衔/8 列成绩），
//   仅截选本军衔区间的玩家，名次=全局总时间名次
// - 每页 20 条，「加载更多」走 /api/titles/more 增量渲染
// - 登录后显示「我在哪里?」按钮：服务端预算 offset，客户端补齐中间页后滚动定位
// 预备役：无成绩列，序号/姓名/注册时间

"use client";

import { useState, useRef } from "react";
import Link from "next/link";
import type { TitleMemberRow } from "@/lib/queries";
import { scoreTime, formatDate } from "@/lib/format";
import { INVALID_3BVS_TIP, LEVEL_SHORT, type Level } from "@/lib/config";
import { RankingName, TitleBadge } from "./Cells";
import { RankCell } from "./RankingRows";
import { SystemText } from "./SystemText";
import { noFocusJump } from "./useKeepScroll";
import { TotalCount } from "./TotalCount";
import { useLocale, useT } from "./LocaleProvider";

const COLS: { by: string; label: string; cls: string }[] = [
  { by: "beg_time", label: "初级", cls: "c_beg" },
  { by: "beg_3bvs", label: "3BV/s", cls: "c_3bvs" },
  { by: "int_time", label: "中级", cls: "c_int" },
  { by: "int_3bvs", label: "3BV/s", cls: "c_3bvs" },
  { by: "exp_time", label: "高级", cls: "c_exp" },
  { by: "exp_3bvs", label: "3BV/s", cls: "c_3bvs" },
  { by: "sum_time", label: "总计", cls: "c_sum" },
  { by: "sum_3bvs", label: "3BV/s", cls: "c_3bvs" },
];

function ScoreCell({ row, col }: { row: TitleMemberRow; col: (typeof COLS)[number] }) {
  const t = useT();
  const v = row.scores[col.by];
  const isTime = col.by.endsWith("_time");
  // 有初级时间但 3BV 未达限界时，初级 3BV/s=0 是有效零纪录
  if (!v && !(col.by === "beg_3bvs" && row.scores.beg_time > 0)) return <td className={col.cls}>-</td>;
  const neg = !isTime && v < 0;
  const text = isTime ? scoreTime(v) : ((neg ? -v : v) / 1000).toFixed(3);
  const videoId = row.videos[col.by];
  // 无效成绩 hover 弹自定义气泡（2026-10-13 张老师要求，同录像详情页文案）；
  // neg 时不再挂 <a> 的「点击查看录像」原生 title，免得两种提示叠在一起
  const inner = neg ? (
    <del data-tip={t(INVALID_3BVS_TIP)} aria-label={t(INVALID_3BVS_TIP)}>
      {text}
    </del>
  ) : (
    text
  );
  return (
    <td className={col.cls}>
      {videoId ? (
        <Link href={`/video/${videoId}`} target="_blank" prefetch={false} title={neg ? undefined : t("点击查看录像")}>
          {inner}
        </Link>
      ) : (
        inner
      )}
    </td>
  );
}

export function TitleMemberList({
  title,
  memberTitle,
  initial,
  initialHasMore,
  total,
  myId,
  myOffset,
}: {
  title: string;
  /** 本军衔显示名（客户端无 distribution，由服务端传入用于 TitleBadge） */
  memberTitle: string;
  initial: TitleMemberRow[];
  initialHasMore: boolean;
  /** 本军衔玩家总数（「加载更多」括号内显示剩余条数用） */
  total: number;
  /** 登录用户 id（未登录=null） */
  myId: number | null;
  /** 我在本军衔列表的行偏移（不在本军衔=-1/null 不显示按钮） */
  myOffset: number | null;
}) {
  const [rows, setRows] = useState(initial);
  const [cursor, setCursor] = useState(initial.length);
  const [hasMore, setHasMore] = useState(initialHasMore);
  const [loading, setLoading] = useState(false);
  const [locating, setLocating] = useState(false);
  const [located, setLocated] = useState(false);
  const locale = useLocale();
  // 表头级别名（2026-12-09 张老师定：级别名统一用 Beg/Int/Exp）：时间列 = 级别名，英文站
  // 显示短名 LEVEL_SHORT，中文站仍显示 label；3BV/s 非级别名原样
  const headerLabel = (c: (typeof COLS)[number]): string =>
    c.label === "3BV/s" || locale !== "en" ? c.label : LEVEL_SHORT[c.by.slice(0, 3) as Level];

  async function fetchPage(cur: number): Promise<{ rows: TitleMemberRow[]; hasMore: boolean }> {
    const res = await fetch(
      `/api/titles/more?title=${encodeURIComponent(title)}&cursor=${cur}&size=20`
    );
    return await res.json();
  }

  async function loadMore() {
    if (loading) return;
    setLoading(true);
    try {
      const data = await fetchPage(cursor);
      setRows((prev) => [...prev, ...data.rows]);
      setCursor((prev) => prev + data.rows.length);
      setHasMore(data.hasMore);
    } finally {
      setLoading(false);
    }
  }

  // 「我在哪里」：一次取到包含本人的最后一页（中间页合并丢弃边界处理：直接逐页补齐更稳）
  async function locateMe() {
    if (loading || locating || myId == null || myOffset == null || myOffset < 0) return;
    setLocating(true);
    try {
      let cur = cursor;
      let acc: TitleMemberRow[] = [];
      // 逐页取，直到覆盖本人位置或没有更多
      while (rows.length + acc.length < myOffset + 1) {
        const data = await fetchPage(cur);
        if (!data.rows.length) break;
        acc = [...acc, ...data.rows];
        cur += data.rows.length;
        if (!data.hasMore) {
          setHasMore(false);
          break;
        }
      }
      if (acc.length) {
        setRows((prev) => [...prev, ...acc]);
        setCursor(cur);
      }
      setLocated(true);
      // 等 React 提交后滚动到本人行
      setTimeout(() => {
        document.getElementById(`id_${myId}`)?.scrollIntoView({ block: "center", behavior: "smooth" });
      }, 120);
    } finally {
      setLocating(false);
    }
  }

  const isReserve = title === "预备役";
  const t = useT();

  return (
    <>
      <table cellPadding={0} cellSpacing={0} className="ranking_table title_members">
        <thead>
          <tr>
            <th>{t("排名")}</th>
            <th className="name">{t("姓名")}</th>
            <th>
              <SystemText />
            </th>
            {isReserve ? <th>{t("注册时间")}</th> : COLS.map((c) => <th key={c.by}>{headerLabel(c)}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((u, i) => (
            <tr
              key={u.id}
              id={`id_${u.id}`}
              className={myId != null && u.id === myId ? "highlight" : undefined}
            >
              <td className="rank">
                {/* 名次格（2026-12-10 i18n）：排行局=RankCell（en=No.N 数字金色，与排行榜统一）；
                    预备役序号 zh 仍「第 N 名」，en 同样走 No.N 口径 */}
                {isReserve ? (
                  locale === "en" ? (
                    <>No.&nbsp;<em>{i + 1}</em></>
                  ) : (
                    <>第&nbsp;<em>{i + 1}</em>&nbsp;名</>
                  )
                ) : (
                  <RankCell n={u.rank} />
                )}
              </td>
              <td className="name">
                <RankingName id={u.id} name={u.chineseName} englishName={u.englishName} sex={u.sex} avatar={u.avatar} act={u.act} actTip={u.actTip} />
              </td>
              <td className="miltitle">
                <TitleBadge title={memberTitle} classic={u.classic} link />
              </td>
              {isReserve ? (
                <td className="tac">{u.createTime ? formatDate(u.createTime, "Y-n-j") : "-"}</td>
              ) : (
                COLS.map((c) => <ScoreCell key={c.by} row={u} col={c} />)
              )}
            </tr>
          ))}
          {rows.length === 0 && (
            <tr>
              <td colSpan={isReserve ? 4 : 11} style={{ textAlign: "center" }}>
                {t("暂无数据")}
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <div className="more_loader title_members_actions">
        {hasMore && (
          <button
            type="button"
            className="button small"
            disabled={loading}
            onMouseDown={noFocusJump}
            onClick={loadMore}
          >
            {loading ? t("加载中…") : t("加载更多")}
          </button>
        )}
        {/* 2026-09-26 张老师要求：显示剩余条数而非总数 */}
        <TotalCount total={total} loaded={rows.length} unit="人" />
        {myId != null && myOffset != null && myOffset >= 0 && !located && (
          <button type="button" className="button small" disabled={locating} onClick={locateMe}>
            {locating ? t("定位中…") : t("我在哪里?")}
          </button>
        )}
      </div>
    </>
  );
}
