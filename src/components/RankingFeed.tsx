// 排行榜「加载更多 + 页码滑条」交互（2026-09-24 张老师要求，替代老式分页；
// 2026-10-14 加滑条翻页 + 递增批量，设计稿 design/page-slider-v1.html v1.4）：
// 表格 + 底部两行（上=PageSlider 页码滑条，下=more_loader 加载更多）。
//   · 滑条换页（严格一页语义，2026-10-14 张老师定）：窗口外 → 只拉固定一页整表替换
//     （窗口/批量序列重置）；窗口内 → 滚动定位零请求；缓存命中（LRU≤30 页）→ 零请求替换。
//     松手立即加载（无防抖），在途请求 reqSeq 序号作废（只认最后一次）。
//   · 加载更多：窗口末尾按递增批量追加（+20→+40→+80→+100 封顶，整页倍数）。
//   （2026-10-15 张老师要求：页脚右侧「如何加入排行？」按钮撤下，移入各排行规则板块底部——
//    见 RankingRules.footer，由页面层判登录/入榜条件）
// 定位策略分三档（点击后跳到目标行）：
//   ① 已加载页内 → scrollIntoView 到 #id_{uid} 行
//   ② 未加载但在 30 页内 → 从当前页并发拉缺失页，插入后滚动定位
//   ③ 更远 → 302 跳 /ranking/whereami（带 page= 的整页导航，保留 URL 分享语义）
// 2026-09-24 四轮：定位能力泛化 locateRow(uid)——右上搜索框去按钮化后经
// ranking:locate 自定义事件委托本组件定位；落地行持续高亮（底色 #3e3d32 + 玩家名黄）。
// 行渲染与 /area 共享 RankingRows；军衔与升降由服务端（SSR/API）预算随行传入。

"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useRouter } from "next/navigation";
import type { RankingRow } from "@/lib/queries";
import type { RankingBy } from "@/lib/config";
import { RankingHead, RankingRowLine, RankingEmpty, RANKING_COL_WIDTHS, RANKING_COL_WIDTHS_EN, AREA_COL_WIDTHS, AREA_COL_WIDTHS_EN, type TitledRow } from "./RankingRows";
import { useLocale } from "./LocaleProvider";
import { PageSlider, nextBatchSize, PageCache } from "./PageSlider";
import { captureViewportAnchor, restoreViewportAnchor } from "./useNoJump";
import { toast, toastLoadingDone } from "./Toast";

export interface RankingFeedProps {
  initial: (RankingRow & { title: string })[];
  initialDeltas?: Map<number, number | null>;
  by: RankingBy;
  base: string;
  params: Record<string, string | number | undefined>;
  total: number;
  pageSize: number;
  /** 初始高亮行（whereami 302 携带 hl=<uid>，SSR 即高亮，无 JS 也可见） */
  initialHl?: number;
  /** 升降列占位（2026-10-14 张老师需求）：雷界榜切其它排序列时保留空列，版式不跳动；
      仅 /ranking 雷界榜传 true（2026-10-26 起 NF 模式同样占位防跳动；BV/进步/地区/世界无升降数据，不占位） */
  reserveDelta?: boolean;
  /** 列宽钉死（2026-10-26 张老师要求：NF 开关列宽零变化）。传 RANKING_COL_WIDTHS；
      仅升降列在位（deltaCol）时生效，列数才与 colgroup 一致 */
  colWidths?: number[];
  /** 活跃列显隐（2026-11-10 张老师要求：仅地区内页显示，雷界/NF 隐藏） */
  showAct?: boolean;
  /** 页脚右侧扩展按钮（2026-10-15 地区内页「返回地区排行」）：有值时页脚转 flex 行，
      滑条吃余量、按钮贴右缘（同世界榜 world_pager 口径，CSS 见 globals.css pager_extra） */
  footerExtra?: ReactNode;
}

interface MoreJson {
  rows: TitledRow[];
  deltas?: [number, number | null][];
}

const NEARBY_PAGES = 30; // 未加载时最多并发拉取的页数（每页 20 行 ×30 = 600 行上限）

export function RankingFeed(props: RankingFeedProps) {
  const { by, base, params, total, pageSize, reserveDelta, colWidths, showAct } = props;
  // en 版列宽分流（2026-12-09 张老师定）：Titles 列只留徽章、Player 列加宽。
  // 调用方传 zh 宽度常量，en 在此整体换用 *_EN 版（列数一致，直接替换）。
  const { locale } = { locale: useLocale() };
  const effWidths =
    locale === "en" && colWidths
      ? colWidths === RANKING_COL_WIDTHS
        ? RANKING_COL_WIDTHS_EN
        : colWidths === AREA_COL_WIDTHS
          ? AREA_COL_WIDTHS_EN
          : colWidths
      : colWidths;
  const [rows, setRows] = useState(props.initial);
  const [deltas, setDeltas] = useState<Map<number, number | null> | undefined>(props.initialDeltas);
  const nextPage = useRef(Math.floor((props.initial.at(-1)?.rank ?? 0) / pageSize) + 1);
  const [loadedAll, setLoadedAll] = useState(props.initial.length >= total);
  const [loading, setLoading] = useState(false);
  const [locating, setLocating] = useState(false);
  const [hlUid, setHlUid] = useState<number | undefined>(props.initialHl);
  const tableRef = useRef<HTMLTableElement>(null);
  const router = useRouter();

  // ---- 滑条窗口状态（2026-10-14）----
  // 已加载窗口 [winStart, winEnd]（页）由 rows 首末 rank 推得；curPage = 当前浏览页
  const winStart = Math.floor(((rows[0]?.rank ?? 1) - 1) / pageSize) + 1;
  const winEnd = rows.length ? Math.floor((rows.at(-1)!.rank - 1) / pageSize) + 1 : winStart;
  const [curPage, setCurPage] = useState(
    Math.floor(((props.initial[0]?.rank ?? 1) - 1) / pageSize) + 1
  );
  const [batchStep, setBatchStep] = useState(0); // 递增批量序号（驱动按钮文案，换页重置）
  const pageCache = useRef(new PageCache<TitledRow[]>()); // 页号 → 行数据（LRU≤30）
  const reqSeq = useRef(0); // 在途请求序号（所有拉页操作共用的并发护栏）
  const locatingRef = useRef(false); // 定位同步护栏（state 更新异步，挡不住连点/连续搜索）

  const maxPage = Math.max(1, Math.ceil(total / pageSize));

  // 初始窗口整页入缓存（SSR 行可能不满一页——按页对齐切片）
  useEffect(() => {
    const pg = Math.floor(((props.initial[0]?.rank ?? 1) - 1) / pageSize) + 1;
    pageCache.current.set(pg, props.initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const showDelta = by === "sum_time" && deltas !== undefined;
  const deltaCol = reserveDelta === true;
  // fixed 布局：列宽只由 colgroup 决定（与行内容无关），NF 开关/翻页零跳列。
  // 地区内页（showAct，13 列）colgroup 在升降列缺席时也生效——活跃列同样需要钉宽
  const colGroup = effWidths && (deltaCol || showAct) ? effWidths : undefined;

  function scrollToRow(id: number) {
    const el = document.getElementById(`id_${id}`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      return true;
    }
    return false;
  }

  async function fetchPage(p: number, size?: number): Promise<MoreJson> {
    const qs = new URLSearchParams({ by, page: String(p) });
    if (params.view) qs.set("view", String(params.view));
    if (params.nf) qs.set("nf", String(params.nf));
    // 地区内页（params.name=地区名）：增量接口同样限定地区人口（2026-10-15）
    if (params.name) qs.set("area", String(params.name));
    if (size && size > pageSize) qs.set("size", String(size));
    const res = await fetch(`/api/ranking/more?${qs}`);
    if (!res.ok) throw new Error("加载失败");
    return (await res.json()) as MoreJson;
    // cursor 由调用方从返回行的 rank 推算
  }

  /** 滑条换页（严格一页语义）：窗口内 → 滚动定位零请求；缓存 → 零请求替换；否则拉一页替换 */
  async function gotoPage(p: number) {
    if (loading) return;
    p = Math.min(maxPage, Math.max(1, p));
    if (p === curPage) return;
    // 窗口内：滚动定位零请求（不换表）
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
    // 缓存命中：零请求整表替换（视口零跳动）
    const cached = pageCache.current.get(p);
    if (cached) {
      const anchor = captureViewportAnchor(tableRef.current);
      flushSync(() => setRows(cached));
      restoreViewportAnchor(tableRef.current, anchor);
      setBatchStep(0);
      return;
    }
    // 窗口外：严格拉固定一页整表替换
    const seq = ++reqSeq.current;
    setLoading(true);
    try {
      const data = await fetchPage(p);
      if (seq !== reqSeq.current) return; // 已有更新的请求，丢弃本次响应
      if (!data.rows.length) {
        setLoadedAll(true);
        return;
      }
      pageCache.current.set(p, data.rows);
      const anchor = captureViewportAnchor(tableRef.current);
      flushSync(() => {
        setRows(data.rows);
        if (data.deltas) {
          setDeltas((prev) => {
            const m = prev ? new Map(prev) : new Map();
            for (const [id, d] of data.deltas!) m.set(id, d);
            return m;
          });
        } else if (by === "sum_time" && deltas) {
          setDeltas(new Map()); // 换页无升降数据时清空（保持 showDelta 结构一致）
        }
      });
      restoreViewportAnchor(tableRef.current, anchor);
      setBatchStep(0); // 窗口重置，批量序列从头计
      nextPage.current = p + 1;
      setLoadedAll(data.rows.at(-1)!.rank >= total);
    } catch {
      /* 失败静默，重试可再拖 */
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  }

  async function loadMore() {
    if (loading || loadedAll) return;
    setLoading(true);
    const seq = ++reqSeq.current;
    try {
      const size = nextBatchSize(batchStep, pageSize);
      const reqPage = nextPage.current;
      const data = await fetchPage(reqPage, size);
      if (seq !== reqSeq.current) return;
      if (!data.rows.length) {
        setLoadedAll(true);
        return;
      }
      // 加载即翻页（2026-11-12 张老师定，同全站 Feed）：当前页码 +1 指向新加载的
      // 首个新页并滚动定位到新页首行——否则数据追加在视口外、页码停在原页，
      // 观感是「点加载更多页面没变」。
      // 追加前按 id 去重（2026-11-25 重复名次事故兜底）：任何两路请求撞同一页时，
      // 宁可丢掉重复行也不能让同一名次在表里出现两次。
      flushSync(() => {
        setRows((prev) => appendUniqueRows(prev, data.rows));
      });
      scrollToRow(data.rows[0].id);
      setCurPage(reqPage);
      if (data.deltas) {
        setDeltas((prev) => {
          const m = prev ? new Map(prev) : new Map();
          for (const [id, d] of data.deltas!) m.set(id, d);
          return m;
        });
      }
      // 新覆盖的整页入缓存（页锚点对齐处切片）
      const firstPage = nextPage.current;
      for (let pg = firstPage; pg <= Math.floor(data.rows.at(-1)!.rank / pageSize); pg++) {
        const off = (pg - firstPage) * pageSize;
        if (off + pageSize <= data.rows.length) {
          pageCache.current.set(pg, data.rows.slice(off, off + pageSize));
        }
      }
      setBatchStep((s) => s + 1);
      const lastRank = data.rows.at(-1)!.rank;
      nextPage.current = Math.floor(lastRank / pageSize) + 1;
      if (lastRank >= total) setLoadedAll(true);
    } catch {
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  }

  // 定位到任意玩家（2026-09-24 泛化：搜索框推荐选中后触发）：
  // ① 已加载 → 滚动；② 30 页内 → 并发拉取后滚动；③ 更远 → 跳 whereami 整页导航
  // 落地后该行持续高亮（hlUid），玩家名变黄
  async function locateRow(uid: number) {
    if (locating || locatingRef.current) return;
    setHlUid(uid);
    // 搜索等待气泡（2026-10-27 张老师要求）：RankingNav 定位前已 toastLoading()；
    // 本流程「不跳转」的分支（已加载行滚动 / 拉到缺页后滚动）在 finally 里收气泡，
    // 走 jumpToWhereami 的整页导航由 URL 变化自动渐隐（navigated 标记区分）
    let navigated = false;
    let fetchSeq = 0;
    if (scrollToRow(uid)) {
      toastLoadingDone();
      return;
    }
    const targetPage = Math.ceil(((rowRankById(rows, uid) as number | undefined) ?? 0) / pageSize);
    void targetPage; // 行 rank 未知时按页数并发探测
    locatingRef.current = true;
    setLocating(true);
    try {
      const nextPageNum = nextPage.current;
      if (nextPageNum > maxPage) {
        navigated = true;
        jumpToWhereami(uid);
        return;
      }
      // 估算目标页：先问 whereami 服务端要页码（一次轻量 JSON），再决定拉取或跳转
      const qs = new URLSearchParams({ id: String(uid), by, format: "json" });
      if (params.view) qs.set("view", String(params.view));
      if (params.nf) qs.set("nf", String(params.nf));
      const res = await fetch(`/ranking/whereami?${qs}`);
      if (!res.ok) throw new Error();
      const { page } = (await res.json()) as { page: number };
      if (page <= 0) {
        // 全局居中醒目气泡（2026-09-24 张老师要求：顶部 hint 太不明显）
        toast("该玩家未加入排行榜（暂无成绩）");
            setHlUid(undefined);
        return;
      }
      const lastLoadedRank = rows.at(-1)?.rank ?? 0;
      const targetRank = (page - 1) * pageSize + 1;
      // 目标页在已加载窗口之前（2026-11-15 修复）：原实现落入 scrollToRow 即返回，
      // 但行在窗口上方不在 DOM 里 → 静默失败（张老师实证：排行榜搜索定位无任何反应）。
      // 现改为：缓存命中（LRU，滑条翻过/初始页）→ 整表替换回跳后滚动；否则 whereami
      // 302 整页导航（page+hl 落地）。升降 Map 持久保留，回跳页行仍能取到 delta。
      if (targetRank <= lastLoadedRank) {
        const cached = pageCache.current.get(page);
        if (cached) {
          const anchor = captureViewportAnchor(tableRef.current);
          flushSync(() => setRows(cached));
          restoreViewportAnchor(tableRef.current, anchor);
          setCurPage(page);
          if (!scrollToRow(uid)) toast("未找到该玩家的位置，请稍后重试");
          return;
        }
        navigated = true;
        jumpToWhereami(uid);
        return;
      }
      if (page - Math.floor(lastLoadedRank / pageSize) > NEARBY_PAGES) {
        navigated = true;
        jumpToWhereami(uid);
        return;
      }
      // 并发拉取缺失页（从最后已加载页的下一页到目标页）
      const from = Math.floor(lastLoadedRank / pageSize) + 1;
      const pages: number[] = [];
      for (let p = from; p <= page; p++) pages.push(p);
      // 并发护栏（2026-11-25 重复名次事故）：「加载更多」/滑条翻页与搜索定位可能
      // 同时盯上同一页。这里必须占用全局 reqSeq 作废旧请求——旧请求自身只会检查
      // 它发时的序号，不知道定位已经开始，落地后照样 append 一次 → 整段名次重复两遍
      // （实证：第 29 页 561–580 连出两次，表格 60 行）。被作废的请求不再收 loading，
      // 由本流程 finally 统一收。
      fetchSeq = ++reqSeq.current;
      const datas = await Promise.all(pages.map(fetchPage));
      if (fetchSeq !== reqSeq.current) return; // 已有更新的拉页操作，丢弃本次结果
      const newRows: TitledRow[] = [];
      const newDeltas: [number, number | null][] = [];
      for (const d of datas) {
        newRows.push(...d.rows);
        if (d.deltas) newDeltas.push(...d.deltas);
      }
      // flushSync 强制同步提交——rAF 可能先于 React commit 触发，导致新行未上屏就滚动失败
      // （2026-10-13 实证：搜索定位拉取缺失页后报「未找到该玩家的位置」）
      flushSync(() => {
        setRows((prev) => appendUniqueRows(prev, newRows));
        if (newDeltas.length) {
          setDeltas((prev) => {
            const m = prev ? new Map(prev) : new Map();
            for (const [id, d] of newDeltas) m.set(id, d);
            return m;
          });
        }
      });
      const lastRank = newRows.at(-1)?.rank ?? 0;
      if (lastRank) nextPage.current = Math.floor(lastRank / pageSize) + 1;
      if (lastRank >= total || page >= maxPage) setLoadedAll(true);
      // 新行已同步上屏，直接滚动
      if (!scrollToRow(uid)) toast("未找到该玩家的位置，请稍后重试");
      else void 0;
    } catch {
      navigated = true;
      jumpToWhereami(uid);
    } finally {
      locatingRef.current = false;
      setLocating(false);
      // 作废掉在途「加载更多」时它自己不会收 loading（序号已过期），这里补收；
      // 若期间又有更新的拉页请求接管，则保持 loading 交给那个请求收。
      if (fetchSeq && fetchSeq === reqSeq.current) setLoading(false);
      if (!navigated) toastLoadingDone();
    }
  }

  // 302 接口需要整页导航语义（带 page 与 # 锚点、可分享可回退），用 router.push 走客户端路由
  function jumpToWhereami(uid: number) {
    const qs = new URLSearchParams({ id: String(uid), by });
    if (params.view) qs.set("view", String(params.view));
    if (params.nf) qs.set("nf", String(params.nf));
    router.push(`/ranking/whereami?${qs}`);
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
  }, [rows, locating, by, params.view, params.nf]);

  return (
    // rank_scroll：表格与页脚同宽容器（2026-10-15 张老师要求：翻页控件与最后一行
    // 数据左右对齐；窄屏盒内横滑时两者一起滚，右缘贴齐）。CSS 见 globals.css
    <div className="rank_scroll">
      <table
        ref={tableRef}
        cellPadding={0}
        cellSpacing={0}
        className={"ranking_table" + (colGroup ? " rank_fixed" : "")}
        style={colGroup ? { tableLayout: "fixed" } : undefined}
      >
        {colGroup && (
          <colgroup>
            {colGroup.map((w, i) => (
              <col key={i} style={{ width: w }} />
            ))}
          </colgroup>
        )}
        <RankingHead by={by} base={base} params={params} showDelta={showDelta} deltaCol={deltaCol} showAct={showAct} />
        <tbody>
          {rows.map((u) => (
            <RankingRowLine
              key={u.id}
              row={u}
              by={by}
              delta={deltas?.get(u.id)}
              showDelta={showDelta}
              deltaCol={deltaCol}
              hl={u.id === hlUid}
              showAct={showAct}
            />
          ))}
          {rows.length === 0 && <RankingEmpty showDelta={showDelta} deltaCol={deltaCol} showAct={showAct} />}
        </tbody>
      </table>
      <div className={"list_footer" + (props.footerExtra ? " pager_extra" : "")}>
        <PageSlider
          page={curPage}
          pages={maxPage}
          loading={loading || locating}
          onGoto={gotoPage}
          hasMore={!loadedAll}
          onMore={loadMore}
        />
        {props.footerExtra}
      </div>
    </div>
  );
}

function rowRankById(rows: RankingRow[], id: number): number | undefined {
  return rows.find((r) => r.id === id)?.rank;
}

/** 追加行按 id 去重（2026-11-25 重复名次事故兜底）：两路拉页撞同一页时只保留先到的一批。
 *  次序保持「旧行在前、新行在后」——递增批量的窗口语义与 rank 渲染都依赖这个顺序。 */
function appendUniqueRows(prev: TitledRow[], incoming: TitledRow[]): TitledRow[] {
  const known = new Set(prev.map((r) => r.id));
  const added: TitledRow[] = [];
  for (const row of incoming) {
    if (known.has(row.id)) continue;
    known.add(row.id);
    added.push(row);
  }
  return added.length ? [...prev, ...added] : prev;
}
