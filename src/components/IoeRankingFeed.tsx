// IOE 榜表格 + 「加载更多」（2026-12-11 张老师需求：排在 STNB 榜后，展示形态仿
// StnbRankingFeed）。列：排名 | 姓名 | 军衔 | 初级 | 中级 | 高级 | 总计——基础三列
// 复刻 RankingRowLine 的真实渲染（第 N 位 / 白链+性别图标 / TitleBadge 徽章+气泡），
// 成绩列为 pbar 进度条（渲染方式与 BV/STNB 榜一致——上 IOE 数值、下 3px 细条，
// 分母=该级别全站最高记录；数值白链跳对应录像 + hover 气泡「高级 xx.xxx 秒 NF 3月前」；
// 当前排序列金黄 #fdc61d）。
// 表头即排序切换（同 BV/STNB 榜列头 Link 模式）；总计=三级历史最高 IOE 之和，缺级不上总计榜。
// 定位/翻页/滑条全套沿用 STNB 榜语义，仅数据源（/api/ranking/ioe/more）与数值精度不同
// （IOE 落库 3 位小数，与录像列表 IOE 列同款 toFixed(3)；STNB 为 1 位）。

"use client";

import { useT } from "./LocaleProvider";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { StnbBestVideo, StnbRankingRow } from "@/lib/queries";
import { LEVEL_NAMES, LEVEL_SHORT, type BvRankingBy, type VideoLevel } from "@/lib/config";
import { timeOpposite, TIME_NEVER } from "@/lib/format";
import { RankingName, TitleBadge } from "./Cells";
import { RankCell } from "./RankingRows";
import { SystemText } from "./SystemText";
import { PageSlider, nextBatchSize, PageCache } from "./PageSlider";
import { captureViewportAnchor, restoreViewportAnchor } from "./useNoJump";
import { toast, toastLoadingDone } from "./Toast";
import { useLocale } from "./LocaleProvider";
import type { Locale, TFunction } from "@/lib/i18n/core";
import { BV_COL_WIDTHS, BV_COL_WIDTHS_EN } from "./BvRankingFeed";

export type IoeTitledRow = StnbRankingRow & { title: string; classic?: { name: string; color: string } | null };

const SORT_COLS: BvRankingBy[] = ["beg", "int", "exp", "total"];

/** IOE 数值显示：3 位小数（ioe 落库即 3 位，与录像列表 IOE 列 toFixed(3) 同款） */
function ioeValue(v: number): string {
  return v.toFixed(3);
}

/** 成绩秒数显示：xx.xx（秒，毫秒精确到百分位；与站内成绩显示同款） */
function ioeSeconds(timeMs: number): string {
  return (timeMs / 1000).toFixed(2);
}

/** hover 气泡文案（与 STNB 榜同格式）：「高级 xx.xx 秒 NF 3月前」
 *  ——级别 + 成绩秒；NF 盘插 NF 标记；结尾相对上传时间（timeOpposite 永久相对口径）。
 *  走翻译层模板；相对时间按 locale 出中/英文。 */
function bestTip(level: VideoLevel, b: StnbBestVideo, t: TFunction, locale: Locale): string {
  return t("{lv} {sec} 秒{nf} {ago}", {
    lv: t(LEVEL_NAMES[level]),
    sec: ioeSeconds(b.timeMs),
    nf: b.nf ? " NF" : "",
    ago: timeOpposite(b.ct, TIME_NEVER, "Y年n月j日 H:i", locale),
  });
}

/** IOE 进度条单元格（与 STNB/BV 榜 pbar 同形态）：
 *  上 IOE 数值（白链跳对应录像 /video/<id> 新标签页 + hover 气泡「高级 xx.xx 秒 NF 3月前」）、
 *  下 3px 细进度条（分母=该级别全站最高记录）；无成绩 → 灰「—」无条。
 *  当前排序列金黄（.pbar.current 同 BvBar）。 */
function IoeBar({ level, v, b, den, active }: {
  level: VideoLevel;
  v: number;
  b: StnbBestVideo | null;
  den: number;
  active: boolean;
}) {
  const t = useT();
  const locale = useLocale();
  if (!(v > 0) || !b) {
    return (
      <td>
        <span className="pbar">
          <span className="pnum">
            <em>—</em>
          </span>
        </span>
      </td>
    );
  }
  const pct = den > 0 ? (v / den) * 100 : 0;
  return (
    <td>
      {/* 进度条 title 气泡走翻译层 */}
      <span
        className={`pbar${active ? " current" : ""}`}
        title={t("{lv}最高 {v}（全站纪录 {r}）", { lv: t(LEVEL_NAMES[level]), v: ioeValue(v), r: ioeValue(den) })}
      >
        <span className="pnum">
          <Link href={`/video/${b.vid}`} target="_blank" prefetch={false} data-tip={bestTip(level, b, t, locale)}>
            <em>{ioeValue(v)}</em>
          </Link>
        </span>
        <span className="ptrack">
          <span className="pfill" style={{ width: `${pct}%` }} />
        </span>
      </span>
    </td>
  );
}

export function IoeRankingFeed({
  initial,
  by,
  pageSize,
  total,
  den,
  totalDen,
  initialHl,
  nf = false,
}: {
  initial: IoeTitledRow[];
  by: BvRankingBy;
  pageSize: number;
  total: number;
  /** 各级别全站最高 IOE（进度条分母）与总计分母（与 STNB 榜同口径） */
  den: Record<VideoLevel, number>;
  totalDen: number;
  /** 定位落地行（whereami 302 携带 hl=<uid>，SSR 即高亮，无 JS 也可见） */
  initialHl?: number;
  /** 仅统计 NF 录像 */
  nf?: boolean;
}) {
  const router = useRouter();
  const locale = useLocale();
  const nfQuery = nf ? "&nf=1" : "";
  const t = useT();
  function rankingHref(sort: BvRankingBy) {
    const qs = new URLSearchParams({ view: "ioe" });
    if (sort !== "total") qs.set("by", sort);
    if (nf) qs.set("nf", "1");
    return `/ranking?${qs}`;
  }
  const [rows, setRows] = useState(initial);
  // 下页 = 已加载末行的下一页（`?page=N` 直接落地时首行不是第 1 位，硬编码 2 会拉错页）
  const nextPage = useRef(Math.floor((initial.at(-1)?.rank ?? 0) / pageSize) + 1);
  const [loadedAll, setLoadedAll] = useState(initial.length >= total);
  const [loading, setLoading] = useState(false);
  const [locating, setLocating] = useState(false);
  const [hlUid, setHlUid] = useState<number | undefined>(initialHl);

  // ---- 滑条窗口状态（同 StnbRankingFeed 语义）----
  const tableRef = useRef<HTMLTableElement>(null);
  const winStart = Math.floor(((rows[0]?.rank ?? 1) - 1) / pageSize) + 1;
  const winEnd = rows.length ? Math.floor((rows.at(-1)!.rank - 1) / pageSize) + 1 : winStart;
  const [curPage, setCurPage] = useState(Math.floor(((initial[0]?.rank ?? 1) - 1) / pageSize) + 1);
  const [batchStep, setBatchStep] = useState(0); // 递增批量序号（驱动按钮文案，换页重置）
  const pageCache = useRef(new PageCache<IoeTitledRow[]>());
  const reqSeq = useRef(0);
  const maxPage = Math.max(1, Math.ceil(total / pageSize));

  useEffect(() => {
    const pg = Math.floor(((initial[0]?.rank ?? 1) - 1) / pageSize) + 1;
    pageCache.current.set(pg, initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const hlRow = hlUid === undefined ? undefined : rows.find((r) => r.id === hlUid);
  // 已加载窗口的首位名次：>1 说明当前不在榜首（落地深页或往下翻过），需要「回到榜首」出口
  const startRank = rows[0]?.rank ?? 1;

  function scrollToRow(id: number): boolean {
    const el = document.getElementById(`id_${id}`);
    if (!el) return false;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    return true;
  }

  async function loadMore() {
    if (loading || loadedAll) return;
    setLoading(true);
    const seq = ++reqSeq.current;
    try {
      const size = nextBatchSize(batchStep, pageSize);
      const reqPage = nextPage.current;
      const res = await fetch(
        `/api/ranking/ioe/more?by=${by}&page=${reqPage}&size=${size}${nfQuery}`
      );
      if (!res.ok) throw new Error();
      const data = (await res.json()) as { rows: IoeTitledRow[] };
      if (seq !== reqSeq.current) return;
      if (!data.rows.length) {
        setLoadedAll(true);
        return;
      }
      // 加载即翻页（2026-11-12 张老师定，同全站 Feed）：当前页码 +1 指向新加载的
      // 首个新页并滚动定位到新页首行——否则数据追加在视口外、页码停在原页，
      // 观感是「点加载更多页面没变」。
      flushSync(() => {
        setRows((prev) => [...prev, ...data.rows]);
      });
      scrollToRow(data.rows[0].id);
      setCurPage(reqPage);
      // 新覆盖的整页入缓存
      const firstPage = nextPage.current;
      for (let pg = firstPage; pg <= Math.floor(data.rows.at(-1)!.rank / pageSize); pg++) {
        const off = (pg - firstPage) * pageSize;
        if (off + pageSize <= data.rows.length) {
          pageCache.current.set(pg, data.rows.slice(off, off + pageSize));
        }
      }
      setBatchStep((s) => s + 1);
      nextPage.current += Math.ceil(data.rows.length / pageSize);
      const lastRank = data.rows.at(-1)!.rank;
      if (lastRank >= total) setLoadedAll(true);
    } catch {
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  }

  /** 滑条换页（严格一页语义）：窗口内滚动定位 / 缓存零请求 / 拉一页替换 */
  async function gotoPage(p: number) {
    if (loading) return;
    p = Math.min(maxPage, Math.max(1, p));
    if (p === curPage) return;
    if (p >= winStart && p <= winEnd) {
      const first = (p - winStart) * pageSize;
      const row = rows[first];
      if (row) {
        setCurPage(p);
        scrollToRow(row.id);
        return;
      }
    }
    setCurPage(p);
    const cached = pageCache.current.get(p);
    if (cached) {
      const anchor = captureViewportAnchor(tableRef.current);
      flushSync(() => setRows(cached));
      restoreViewportAnchor(tableRef.current, anchor);
      setBatchStep(0);
      nextPage.current = p + 1;
      return;
    }
    const seq = ++reqSeq.current;
    setLoading(true);
    try {
      const res = await fetch(`/api/ranking/ioe/more?by=${by}&page=${p}${nfQuery}`);
      if (!res.ok) throw new Error();
      const data = (await res.json()) as { rows: IoeTitledRow[] };
      if (seq !== reqSeq.current) return;
      if (!data.rows.length) {
        setLoadedAll(true);
        return;
      }
      pageCache.current.set(p, data.rows);
      const anchor = captureViewportAnchor(tableRef.current);
      flushSync(() => setRows(data.rows));
      restoreViewportAnchor(tableRef.current, anchor);
      setBatchStep(0);
      nextPage.current = p + 1;
      setLoadedAll(data.rows.at(-1)!.rank >= total);
    } catch {
      /* 失败静默，重试可再拖 */
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  }

  // 302 接口需要整页导航语义（带 page 与 # 锚点、可分享可回退），用 router.push 走客户端路由
  function jumpToWhereami(uid: number) {
    const qs = new URLSearchParams({ id: String(uid), view: "ioe" });
    if (by !== "total") qs.set("by", by);
    if (nf) qs.set("nf", "1");
    router.push(`/ranking/whereami?${qs}`);
  }

  /** 定位到指定玩家：已在已加载行内 → 滚动高亮；否则问 whereami 要页码后整页跳过去 */
  async function locateRow(uid: number) {
    if (locating) return;
    setHlUid(uid);
    // 搜索等待气泡（同 STNB 榜）：已加载行直接滚动 / 未入榜两个不跳转分支在此收气泡；
    // whereami 整页导航由 URL 变化自动渐隐
    let navigated = false;
    if (scrollToRow(uid)) {
      toastLoadingDone();
      return;
    }
    setLocating(true);
    try {
      const qs = new URLSearchParams({ id: String(uid), view: "ioe", format: "json" });
      if (by !== "total") qs.set("by", by);
      if (nf) qs.set("nf", "1");
      const res = await fetch(`/ranking/whereami?${qs}`);
      if (!res.ok) throw new Error();
      const { page } = (await res.json()) as { page: number };
      if (page <= 0) {
        // 全局居中气泡（与成绩榜「暂无成绩」同款交互），不跳转
        toast(t("该玩家暂无有效 IOE 成绩，未加入 IOE 排行"));
        setHlUid(undefined);
        toastLoadingDone();
        return;
      }
      navigated = true;
      jumpToWhereami(uid);
    } catch {
      navigated = true;
      jumpToWhereami(uid); // 探测失败走导航兜底
    } finally {
      setLocating(false);
      if (!navigated) toastLoadingDone();
    }
  }

  // 搜索框事件（RankingNav 无按钮化后经自定义事件委托定位）
  useEffect(() => {
    function onLocate(e: Event) {
      const { id } = (e as CustomEvent<{ id: number }>).detail;
      void locateRow(id);
    }
    window.addEventListener("ranking:locate", onLocate);
    return () => window.removeEventListener("ranking:locate", onLocate);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, locating, by, nf]);

  // 落地补一次滚动：whereami 302 带 hl + #id_ 锚点，硬导航靠锚点、软导航下补滚动更稳
  useEffect(() => {
    if (initialHl) scrollToRow(initialHl);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <>
      {hlRow && (
        <div className="locate_bar">
          <span>
            {t("已定位到 ")}
            <em>{t("第 {n} 位", { n: hlRow.rank })}</em>
            {t("（第 {p} 页）· ", { p: Math.ceil(hlRow.rank / pageSize) })}
            <em>{hlRow.chineseName}</em>
          </span>
          {startRank > 1 && (
            <Link
              className="back"
              href={rankingHref(by)}
              title={t("返回 IOE 排行第一页")}
            >
              {t("回到榜首")}
            </Link>
          )}
        </div>
      )}
      {/* rank_scroll：同 BV/STNB 榜——表格与翻页控件同宽，窄屏盒内横滑时一起滚 */}
      <div className="rank_scroll">
        <table
          ref={tableRef}
          cellPadding={0}
          cellSpacing={0}
          className="ranking_table rank_fixed"
          style={{ tableLayout: "fixed" }}
        >
          {/* 列宽钉死（与 BV/STNB 榜同款 colgroup） */}
          <colgroup>
            {(locale === "en" ? BV_COL_WIDTHS_EN : BV_COL_WIDTHS).map((w, i) => (
              <col key={i} style={{ width: w }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th>{t("排名")}</th>
              <th className="name">{t("姓名")}</th>
              <th>
                <SystemText />
              </th>
              {SORT_COLS.map((c) => (
                <th key={c}>
                  <Link
                    href={rankingHref(c)}
                    prefetch={false}
                    className={c === by ? "current" : ""}
                    title={
                      locale === "en"
                        ? `Sort by ${c === "total" ? "Total" : LEVEL_SHORT[c]} IOE`
                        : `按${c === "total" ? "总计" : LEVEL_NAMES[c]}IOE 排列`
                    }
                  >
                    {/* 表头级别名（同 STNB 榜：英文站短名 Beg/Int/Exp；title 整句不动） */}
                    {locale === "en" ? LEVEL_SHORT[c === "total" ? "sum" : c] : c === "total" ? "总计" : LEVEL_NAMES[c]}
                  </Link>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((u) => (
              <tr key={u.id} id={`id_${u.id}`} className={u.id === hlUid ? "hl" : undefined}>
                <td className="rank">
                  <RankCell n={u.rank} />
                </td>
                <td className="name">
                  <RankingName id={u.id} name={u.chineseName} englishName={u.englishName} sex={u.sex} avatar={u.avatar} act={u.act} actTip={u.actTip} />
                </td>
                <td className="miltitle">
                  <TitleBadge title={u.title} classic={u.classic} link />
                </td>
                <IoeBar level="beg" v={u.beg} b={u.best.beg} den={den.beg} active={by === "beg"} />
                <IoeBar level="int" v={u.int} b={u.best.int} den={den.int} active={by === "int"} />
                <IoeBar level="exp" v={u.exp} b={u.best.exp} den={den.exp} active={by === "exp"} />
                <IoeBar level="exp" v={u.total} b={u.best.exp} den={totalDen} active={by === "total"} />
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={7} style={{ textAlign: "center" }}>
                  {t("暂无数据")}
                </td>
              </tr>
            )}
          </tbody>
        </table>
        <div className="list_footer">
          <PageSlider
            page={curPage}
            pages={maxPage}
            loading={loading}
            onGoto={gotoPage}
            hasMore={!loadedAll}
            onMore={loadMore}
          />
        </div>
      </div>
      {/* 排行规则板块在页面层独立 box（同 BV/STNB 榜），不由本组件渲染 */}
    </>
  );
}
