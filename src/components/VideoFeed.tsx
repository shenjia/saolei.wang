// 首页「最新录像」版块（2026-09-24 张老师要求）：
// 顶部标题行右侧筛选器 + 底部翻页条（2026-10-14 四轮，与首页「新闻」版块同款：
// ··· + 滑轨 + 页码；页码模式 ?feedPage=N&base=15，松手/停顿 500ms 即加载、
// 视口零跳动、零提示——与全站列表交互统一）。
// 行/表头渲染复用 VideoRows（与 /video 列表同源，保证两处版式一致）。
// 2026-10-20（张老师需求）：筛选器右侧加 NF 筛选开关（NfToggle，样式复用练习页
// 右上角 NF 快捷钮；默认关，开启只显示 NF 录像）——与切筛选同通道重拉第 1 页 +
// 翻页状态重置；NF 不进 URL（首页无筛选 URL 语义）。
// 2026-10-29 张老师定：级别 tabs 整体替换为「阶段筛选」（随观看者称号体系切换：
// 军衔 全部/将帅/校尉/士兵；人神界 全部/神界/人界；按录像行内快照分档，
// 口径见 lib/stage.ts）。
// 2026-12-11 张老师需求：记住用户上次所选筛选（阶段档 + NF 开关，cookie 存储，
// 见 homeFilterPref.ts），SSR 按 cookie 档直出数据与选中态（二轮改造：一轮的
// localStorage 挂载后应用有「先全部后记忆档」二次拉取抖动，已废弃）；挂载后
// 仅在观看者切换称号体系导致档位失效时回退「全部」（NF 态保留）。

"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type { VideoListItem } from "@/lib/queries";
import { VideoHead, VideoRowLine } from "./VideoRows";
import { NfToggle } from "./NfToggle";
import { PageSlider, nextBatchSize, PageCache } from "./PageSlider";
import { captureViewportAnchor, restoreViewportAnchor } from "./useNoJump";
import { useTitleSystem } from "./TitleSystemProvider";
import { useT as useTR } from "./LocaleProvider";
import { STAGE_TABS_M, STAGE_TABS_C } from "@/lib/stage";
import { writeHomeFilter } from "./homeFilterPref";

export function VideoFeed({
  initial,
  pageSize,
  initialHasMore,
  initialTotal,
  initialTotalAll,
  title,
  titleClassName,
  viewerId,
  initialLevel,
  initialNf,
}: {
  initial: VideoListItem[];
  pageSize: number;
  initialHasMore: boolean;
  /** 当前筛选条件下的录像总数（窗口值，2026-12-15 窗口口径） */
  initialTotal: number;
  /** 窗口底注的全量总数（SSR 首屏即末页时由 page.tsx 传入；常规首屏为 null） */
  initialTotalAll?: number | null;
  /** 标题节点；筛选 tabs 收进标题行右侧（首页版块布局） */
  title?: ReactNode;
  /** 标题附加类名（首页「录像」版块传 gray 走灰色次级标题，2026-09-24 张老师要求） */
  titleClassName?: string;
  /** 观看者 id（2026-11-18 关注系统）：>0 时 tabs 追加「关注」（全量不去重） */
  viewerId?: number;
  /** 记忆筛选档（2026-12-11 二轮）：SSR 按 cookie 档直出（page.tsx 已校验合法性） */
  initialLevel?: string;
  /** 记忆 NF 开关（2026-12-11 二轮，与 initialLevel 同源 cookie） */
  initialNf?: boolean;
}) {
  const [items, setItems] = useState(initial);
  const [hasMore, setHasMore] = useState(initialHasMore);
  const [total, setTotal] = useState(initialTotal);
  // 全量总数（2026-12-15 张老师需求「查看全部X个录像」窗口底注）：末页响应携带，
  // null = 尚未知（底注不渲染按钮数字）。关注流是全量口径，不显示窗口底注。
  const [totalAll, setTotalAll] = useState<number | null>(initialTotalAll ?? null);
  const [loading, setLoading] = useState(false);
  const [level, setLevel] = useState(initialLevel ?? "");
  const [switching, setSwitching] = useState(false);
  const [batchStep, setBatchStep] = useState(0); // 递增批量序号（切筛选重置）
  // NF 筛选开关（2026-10-20）：默认关；开启只显示 NF 录像（与切筛选同通道重拉）
  const [nf, setNf] = useState(initialNf === true);
  // 观看者称号体系（2026-10-29）：阶段 tabs 跟随切换（与 TitleBadge 同源同机制）
  const { system } = useTitleSystem();

  // ---- 翻页条状态（2026-10-14 四轮）----
  const [curPage, setPage] = useState(1);
  const tableRef = useRef<HTMLTableElement>(null);
  // 窗口起点显式跟踪（2026-10-16 修复「跳远页后拖不回第 1 页」，同 VideoListFeed）
  const [winStart, setWinStart] = useState(1);
  const pageCache = useRef(new PageCache<VideoListItem[]>());
  const reqSeq = useRef(0);
  const maxPage = Math.max(1, Math.ceil(total / pageSize));

  useEffect(() => {
    pageCache.current.set(1, initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 页码模式请求：?feedPage=N&base=pageSize（id 倒序按页取）；nf=1 只取 NF 录像；
   *  stage=阶段筛选 key（2026-10-29，「全部」不传）；lv="fol" 走关注流（follow=1，不去重） */
  async function fetchByPage(lv: string, page: number, size?: number, nfOn = false) {
    const url =
      `/api/video/more?feedPage=${page}&base=${pageSize}&size=${size ?? pageSize}` +
      (lv === "fol" ? "&follow=1" : lv ? `&stage=${lv}` : "") +
      (nfOn ? "&nf=1" : "");
    const res = await fetch(url);
    return (await res.json()) as {
      items: VideoListItem[];
      cursor: number;
      count: number;
      total: number;
      /** 末页附带的全量精确总数（「查看全部X个录像」底注，2026-12-15） */
      totalAll?: number;
    };
  }

  async function loadMore() {
    // !hasMore 守卫（2026-11-12）：翻页条 hasMore 口径曾被缓存分支误判复活，双保险
    if (loading || !hasMore) return;
    setLoading(true);
    const seq = ++reqSeq.current;
    try {
      const size = nextBatchSize(batchStep, pageSize);
      // 请求页 ceil 语义（2026-11-12 修复重叠 BUG）：翻页整表替换后窗口可能不满一页
      //（尾页残页），floor 会把请求页锚回当前页自己——追加重复数据；ceil 满页时
      // 与 floor 同值（零回归），不满页时正确指向下一页。同 NewsFeed。
      const page = winStart + Math.ceil(items.length / pageSize);
      const data = await fetchByPage(level, page, size, nf);
      if (seq !== reqSeq.current) return;
      if (!data.items.length) {
        setHasMore(false);
        return;
      }
      // 加载即翻页（2026-11-12 张老师定）：点「···」后当前页码 +1 指向新加载的
      // 首个新页，并滚动定位到新页首行（同 NewsFeed，否则页码停在原页、点 ▶
      // 只滚不翻页）。
      const prevCount = items.length;
      flushSync(() => {
        setItems((prev) => [...prev, ...data.items]);
      });
      const tr = tableRef.current?.tBodies[0]?.children[prevCount] as HTMLElement | undefined;
      tr?.scrollIntoView({ behavior: "instant" as ScrollBehavior, block: "center" });
      setPage(page);
      // 新覆盖的整页入缓存
      const totalNow = prevCount + data.items.length;
      for (let pg = Math.floor(prevCount / pageSize); pg < Math.ceil(totalNow / pageSize); pg++) {
        const from = pg * pageSize;
        const to = from + pageSize;
        if (from >= prevCount && to <= totalNow) {
          pageCache.current.set(winStart + pg, data.items.slice(from - prevCount, to - prevCount));
        }
      }
      setBatchStep((s) => s + 1);
      if (typeof data.total === "number") setTotal(data.total);
      if (typeof data.totalAll === "number") setTotalAll(data.totalAll);
      if (data.count < size) setHasMore(false);
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  }

  /** 滑条换页（严格一页语义）：窗口内滚动定位 / 缓存零请求 / 拉一页替换（零跳动） */
  async function gotoPage(p: number) {
    if (loading) return;
    p = Math.min(maxPage, Math.max(1, p));
    if (p === curPage) return;
    const winEnd = Math.max(winStart, Math.ceil(items.length / pageSize));
    if (p >= winStart && p <= winEnd) {
      const first = (p - winStart) * pageSize;
      if (items[first]) {
        setPage(p);
        const tr = tableRef.current?.tBodies[0]?.children[first] as HTMLElement | undefined;
        tr?.scrollIntoView({ behavior: "instant" as ScrollBehavior, block: "center" });
        return;
      }
    }
    setPage(p);
    const cached = pageCache.current.get(p);
    if (cached) {
      const anchor = captureViewportAnchor(tableRef.current);
      flushSync(() => {
        setItems(cached);
        setWinStart(p);
      });
      restoreViewportAnchor(tableRef.current, anchor);
      setBatchStep(0);
      // hasMore 页码口径（2026-11-12 修复重叠 BUG，同 NewsFeed）：原 cached.length < total
      // 把不满尾页误判成「还有更多」，点更多会把尾页追加到自己后面——数据重叠
      setHasMore(p * pageSize < total);
      return;
    }
    const seq = ++reqSeq.current;
    setLoading(true);
    try {
      const data = await fetchByPage(level, p, undefined, nf);
      if (seq !== reqSeq.current) return;
      if (!data.items.length) {
        setHasMore(false);
        return;
      }
      pageCache.current.set(p, data.items);
      const anchor = captureViewportAnchor(tableRef.current);
      flushSync(() => {
        setItems(data.items);
        setWinStart(p);
      });
      restoreViewportAnchor(tableRef.current, anchor);
      setBatchStep(0);
      setHasMore(p * pageSize < total);
      if (typeof data.total === "number") setTotal(data.total);
      if (typeof data.totalAll === "number") setTotalAll(data.totalAll);
    } catch {
      /* 失败静默，重试可再拖 */
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  }

  // 切换筛选（阶段/NF）：重置列表并取第一页（批量序列/翻页状态同步重置）。
  // 2026-10-29：级别 tabs 换阶段 tabs——lv 即阶段 key，与 NF 同通道（切阶段保 NF 态，反之亦然）
  async function switchFeed(lv: string, nfOn: boolean) {
    if ((lv === level && nfOn === nf) || switching) return;
    setSwitching(true);
    setLevel(lv);
    setNf(nfOn);
    setBatchStep(0);
    setPage(1);
    setWinStart(1);
    try {
      const data = await fetchByPage(lv, 1, undefined, nfOn);
      setItems(data.items);
      pageCache.current = new PageCache();
      pageCache.current.set(1, data.items);
      if (typeof data.total === "number") setTotal(data.total);
      // 切筛选重置底注数字：新口径的 totalAll 只能来自本响应（末页才带）
      setTotalAll(typeof data.totalAll === "number" ? data.totalAll : null);
      setHasMore(data.count >= pageSize);
    } finally {
      setSwitching(false);
    }
  }

  // 观看者切换称号体系后，当前选中阶段可能不在新 tabs 里（如「将帅」→人神界），回「全部」；
  // 「关注」tab（fol）不受体系切换影响，保留。
  // 2026-12-11 二轮：记忆档已由 SSR 按 cookie 直出（initialLevel/initialNf），挂载首跑
  // 不动档——仅当 system 与挂载时捕获值不同（观看者真切体系）才做体系校验回退
  // （不能挂载即按体系校验：useSyncExternalStore 水合期间 system 可能仍是默认值，会误回退）
  const sysAtMount = useRef(system);
  useEffect(() => {
    if (system === sysAtMount.current) return;
    const validKeys: string[] = (system === "c" ? STAGE_TABS_C : STAGE_TABS_M).map((t) => t.key);
    if ((viewerId ?? 0) > 0) validKeys.push("fol");
    if (level && !validKeys.includes(level)) switchFeed("", nf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [system]);

  const stageTabs = system === "c" ? STAGE_TABS_C : STAGE_TABS_M;
  const tabDefs =
    (viewerId ?? 0) > 0 ? [...stageTabs, { key: "fol", label: "关注" }] : stageTabs;
  // tab 文案随语言（2026-12-09 i18n）。⚠️ 本组件循环变量名为 t，翻译函数用别名 tr
  const tr = useTR();
  const tabs = tabDefs.map((t) =>
    t.key === level ? (
      <span key={t.key || "all"} className="current">
        {tr(t.label)}
      </span>
    ) : (
      <a
        key={t.key || "all"}
        href="#"
        onClick={(e) => {
          e.preventDefault();
          // 筛选偏好记忆（2026-12-11）：点选即落 cookie，SSR 按档直出
          writeHomeFilter("video", t.key, nf);
          switchFeed(t.key, nf);
        }}
      >
        {tr(t.label)}
      </a>
    )
  );

  return (
    <>
      {title ? (
        <div className="news_head">
          <h1 className={titleClassName}>{title}</h1>
          {/* 2026-09-27 张老师要求：筛选器与排行/录像页同款大号版对齐
              （去 side 小号变体与无定义的死类 head，标题+tabs 成等高标签带） */}
          <div className="news_tabs ranking_tabs">{tabs}</div>
          {/* NF 筛选开关（2026-10-20 张老师需求）：筛选器右侧、行尾；
              与 /video 列表页/用户主页录像版块同款（样式复用练习页 NF 钮） */}
          <NfToggle
            active={nf}
            onToggle={(next) => {
              // 筛选偏好记忆（2026-12-11）：NF 开关与阶段档同存一处，一并落 cookie
              writeHomeFilter("video", level, next);
              switchFeed(level, next);
            }}
          />
        </div>
      ) : (
        <div className="news_tabs ranking_tabs side">
          {tabs}
          <NfToggle
            active={nf}
            onToggle={(next) => {
              writeHomeFilter("video", level, next);
              switchFeed(level, next);
            }}
          />
        </div>
      )}
      <table ref={tableRef} cellPadding={0} cellSpacing={0} className="ranking_table video_table">
        {/* hideIoe（2026-10-28 张老师需求）：首页录像区去掉 IOE 列 */}
        <VideoHead hideIoe />
        <tbody>
          {items.map((v) => (
            <VideoRowLine key={v.id} video={v} hideIoe />
          ))}
          {items.length === 0 && (
            <tr>
              <td className="text" colSpan={9}>
                {switching ? tr("加载中…") : tr("还没有记录。")}
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {/* 窗口底注（2026-12-15 张老师需求）：翻到最后一页（流底）时，分割线下深灰小字
          标明「首页流只包含最近 1000 条录像」（数字亮灰），右侧「查看全部 X 个录像」
          链到录像页 /video（nf 随开关带参）。totalAll 未知（未拿到末页响应）或关注流
          （全量口径、无窗口语义）不渲染。 */}
      {!hasMore && !switching && level !== "fol" && typeof totalAll === "number" && (
        <div className="feed_end_note">
          <span className="feed_end_text">
            {(() => {
              // 整句键 + {n} 占位拆段（数字亮灰需独立节点；zh/en 语序均为「前段+数字+后段」）
              const [before, after] = tr("首页流只包含最近{n}条录像").split("{n}");
              return (
                <>
                  {before}
                  <span className="feed_end_num">1000</span>
                  {after}
                </>
              );
            })()}
          </span>
          <a className="feed_end_btn" href={`/video${nf ? "?nf=1" : ""}`}>
            {tr("查看全部{n}个录像", { n: totalAll })}
          </a>
        </div>
      )}
      {/* 2026-10-15 张老师要求：单页也显示翻页条（PageSlider single 态全灰不可点） */}
      <div className="list_footer">
        <PageSlider
          page={curPage}
          pages={maxPage}
          loading={loading || switching}
          onGoto={gotoPage}
          hasMore={hasMore}
          onMore={loadMore}
        />
      </div>
    </>
  );
}
