// BBS 主题列表（页头 + 表格整体客户端壳）+「加载更多 + 页码滑条」（页码语义；
// 2026-10-14 加滑条与递增批量，同 RankingFeed 语义：换页严格一页/缓存回跳/
// 松手立即加载/序号作废在途请求）
// 2026-09-26（张老师）：已读主题整行变灰——点击/访问详情页后 localStorage 记 id，
//   BbsRow 挂 read 类（标题+计数列 #75715e，同消息页已读语义）
// 2026-10-22（张老师需求）：「精华」从分类筛选项改为正交开关（对齐录像页 NF——
//   NfToggle 同款钮 label=★，开启=只看精华、与板块叠加：选技术区+开精华=只看
//   技术区精华）。开关收进本组件就地重拉第 1 页（乐观高亮 + replaceState 同步
//   nice=1，默认关删参）；板块切换仍走 tabs 链接软导航（链接携带当前 nice 态，
//   key=筛选串强制重挂载换服务端数据）。为此页头（tabs/搜索/发布按钮）从 RSC
//   page.tsx 收拢进本客户端壳（同 VideoListSection 模式：RSC 不能传函数 prop）。
//   搜索态（q）优先于板块/精华，tabs 区收起时开关一并隐藏（沿用原互斥口径）。
// 2026-10-26（张老师）：列头排序——「最后更新」表头改「更新 / 发布」（默认更新高亮，
//   点发布切发布时间逆序），「评论 / 阅读」同可点按对应列逆序；切换就地重拉第 1 页
//   （与精华开关共用 refetchFirstPage 通道）+ replaceState 同步 order 参数；
//   行内按评论/阅读排序时对应数字金色高亮（时间列筛选不高亮），发布排序时时间列
//   改显发布时间

// 2026-12-10（张老师）：英文版 i18n——页头 h1/分类 tabs/精华开关气泡/发帖按钮/搜索条/
//   表头四列/行内锁标全部过 t()（此前是硬编码中文，英文站原样显示）。
//   板块名内部键保持中文（BBS_BOARDS 不动，URL 参数与后台共用），页头分类 tabs、分类
//   表头与行内分类标签均在显示处译出（同军衔/级别名的口径）；短译名 Ann/Tech/O/T +
//   标签统一宽度（2026-12-10 张老师定，长名 Announcements 曾挤压标题）。
//   表头「评论/阅读」用语境键「评论（论坛表头）」→ C / V——与录像页窄表头同一缩写口径，
//   通用键 "评论"="C" 不动。

"use client";

import { useT } from "./LocaleProvider";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import Link from "next/link";
import { BBS_BOARDS, BBS_BOARD_NAMES, BBS_ORDERS, type BbsOrder } from "@/lib/bbs";
import { TIME_NEVER } from "@/lib/format";
import { RelTime } from "./RelTime";
import type { BbsPostItem } from "@/lib/bbs";
import { AvatarCell, TitleBadge } from "./Cells";
import { NfToggle } from "./NfToggle";
import { Tabs } from "./Pager";
import { PageSlider, nextBatchSize, PageCache } from "./PageSlider";
import { TotalCount } from "./TotalCount";
import { captureViewportAnchor, restoreViewportAnchor } from "./useNoJump";
import { isBbsRead, isBbsKeep, markBbsRead, useBbsReadMap } from "./BbsRead";
import { BbsSearch } from "./BbsSearch";

/** 搜索态标题关键字高亮（2026-10-15 张老师）：标题中命中的关键字（大小写不敏感子串，
    与后端 contains 匹配口径一致）包 search_kw 绿显。q 为空或标题未命中时原样返回；
    行是「作者名命中」进结果时标题无关键字，不高亮属正常 */
function hlTitle(title: string, kw?: string): ReactNode {
  const k = (kw ?? "").trim();
  if (!k) return title;
  const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = title.split(new RegExp(`(${escaped})`, "gi"));
  if (parts.length === 1) return title;
  return parts.map((seg, i) =>
    i % 2 === 1 ? (
      <span key={i} className="search_kw">
        {seg}
      </span>
    ) : (
      seg
    ),
  );
}

export function BbsRow({
  p,
  showBoard,
  hlKw,
  order = "reply",
}: {
  p: BbsPostItem;
  showBoard: boolean;
  /** 搜索关键字：命中片段在标题中绿显（非搜索态不传） */
  hlKw?: string;
  /** 当前列表排序（2026-10-26 列头排序）：post=时间列改显发布时间；
   *  replies/clicks=对应计数金色高亮；时间列筛选（reply/post）不高亮 */
  order?: BbsOrder;
}) {
  const readMap = useBbsReadMap();
  // 已读暗灰判定（2026-11-14）：点击时刻记录了 lastReplyTime 快照，读后来了新回复
  const t = useT();
  // （lastReplyTime 超快照）即视同未读，标题复亮
  const isRead = isBbsRead(readMap, p.id, p.lastReplyTime);
  return (
    <tr className={isRead ? "read" : undefined}>
      <td>
        {/* 七轮：分类标签与标题同行同格（未选具体板块时显示），标签在标题前。
            topic_line 用 flex 收缩——超长标题出省略号时星标/置顶/锁标不被挤掉 */}
        <span className="topic_line">
          {/* 八轮：公告标签醒目黄；九轮：改灰底圆角徽章，去【】括号；
              十三轮：四板块各自配色（公告黄/技术绿/问答蓝/杂谈灰，均取 Monokai 色板） */}
          {showBoard && (
            <span
              className={
                "board_tag" +
                (p.board === 0
                  ? " notice"
                  : p.board === 1
                    ? " tech"
                    : p.board === 3
                      ? " qa"
                      : "")
              }
            >
              {/* 行内分类标签英文站启用翻译名（2026-12-10 张老师二改：短译名 Ann/Tech/O/T +
                  标签统一宽度后不再挤压标题，撤「恒中文」）。此前长名 Announcements 110px
                  占主题列 31% 挤截标题，短名后无此问题；中文站显示中文原文（键名即中文）。
                  分类**表头**另论，恒过 t()（列宽放得下，不影响版式） */}
              {t(BBS_BOARD_NAMES[p.board])}
            </span>
          )}
          {/* 2026-10-23（张老师）：取消论坛高亮设定——标题一律不加 highlight 类，
              管理员高亮操作入口一并移除；公告/精华已读标题保持亮灰（keep 类） */}
          <Link
            className={"bbs_title" + (isRead && isBbsKeep(p) ? " keep" : "")}
            href={`/bbs/${p.id}`}
            target="_blank" prefetch={false}
            onClick={() => markBbsRead(p.id, p.lastReplyTime)}
          >
            {hlTitle(p.title, hlKw)}
          </Link>
          {p.isNice && (
            <span className="bbs_star" data-tip={t("精华")}>
              ★
            </span>
          )}
          {p.isPinned && (
            <span className="bbs_top" data-tip={t("置顶")}>
              ▲
            </span>
          )}
          {p.isLocked && <span className="bbs_flag locked">{t("锁")}</span>}
        </span>
      </td>
      <td className="user">
        {p.author && (
          <>
            <AvatarCell id={p.author.id} name={p.author.chineseName} englishName={p.author.englishName} sex={p.author.sex} gender="small" link />
            {/* 军衔徽章（2026-12-10 张老师报「作者列不应出现军衔全称」）：英文站军衔名
                由 globals.css「body.en #page.bbs_old .bbs_list td.user .title em」固定隐藏、
                只留盾形徽章（同 #video_hot en 口径，不走宽度自适应）；中文站照常显示军衔名。
                hover 气泡全站统一（全称 + 条件），不动 */}
            <TitleBadge title={p.author.title} classic={p.author.old} link />
          </>
        )}
      </td>
      {/* 计数「x / y」：x=评论（亮灰 #bbbbbb）、y=阅读（暗灰 #75715e），
          斜杠分隔与表头「评论 / 阅读」呼应；配色规则在 globals.css .bbs_list 作用域，
          已读帖不再改变计数颜色（2026-10-14 张老师）。
          2026-10-26：阅读数拆独立 .bbs_clicks（排序金色高亮需单独命中数字）；
          按评论/阅读排序时对应数字挂 sort_on 金色，时间列筛选不高亮 */}
      <td>
        <em className={"bbs_replies" + (order === "replies" ? " sort_on" : "")}>{p.replies}</em>
        <span className="bbs_count"> / </span>
        <span className={"bbs_clicks" + (order === "clicks" ? " sort_on" : "")}>{p.clicks}</span>
      </td>
      {/* 2026-11-02 张老师：只显示一个时间，跟随表头当前排序选择
          （更新排序→最后更新时间，发布排序→发布时间），hover 出详细时间气泡 */}
      <td className="time">
        <RelTime time={order === "post" ? p.createTime : p.lastReplyTime} max={TIME_NEVER} />
      </td>
    </tr>
  );
}

/** 论坛页主体（页头 + 列表）客户端壳：2026-10-22 页头自 RSC 收拢进来（精华开关
 *  需与列表就地联动），初始数据/筛选仍全部由服务端 page.tsx 解析传入 */
export function BbsSection({
  initial,
  initialHasMore,
  total: initialTotal,
  query,
  canPost,
}: {
  initial: BbsPostItem[];
  initialHasMore: boolean;
  /** 当前筛选条件下的主题总数（左下角总数行） */
  total: number;
  /** 服务端解析的筛选（board / nice / q），client 内部状态以此为初始值 */
  query: Record<string, string>;
  /** 已登录（发布按钮显隐） */
  canPost: boolean;
}) {
  const t = useT();
  const [items, setItems] = useState(initial);
  const [hasMore, setHasMore] = useState(initialHasMore);
  const [total, setTotal] = useState(initialTotal);
  const [loading, setLoading] = useState(false);
  const [batchStep, setBatchStep] = useState(0); // 递增批量序号（驱动按钮文案，2026-10-14）
  // 精华开关态（2026-10-22）：服务端由 URL nice=1 解析进 query；开启=只看精华，
  // 与板块（query.board）正交叠加；搜索态（query.q）下不渲染开关（沿用互斥口径）
  const q = query.q ?? "";
  const board = query.board;
  const [nice, setNice] = useState(query.nice === "1");
  // 列表排序（2026-10-26 列头排序）：服务端由 URL order 解析进 query；
  // 「更新/发布」「评论/阅读」列头可点逆序，默认「更新」
  const [order, setOrder] = useState<BbsOrder>(
    query.order && query.order in BBS_ORDERS ? (query.order as BbsOrder) : "reply"
  );

  // ---- 滑条窗口状态（2026-10-14；BBS_PAGESIZE=19，base 由初始行数推）----
  const pageSize = 19;
  const tableRef = useRef<HTMLTableElement>(null);
  // 窗口起点显式跟踪（2026-10-16 修复「跳远页后拖不回第 1 页」，同 VideoListFeed）
  const [winStart, setWinStart] = useState(1);
  const winEnd = Math.max(winStart, Math.ceil(items.length / pageSize));
  const [curPage, setCurPage] = useState(1);
  const pageCache = useRef(new PageCache<BbsPostItem[]>());
  const reqSeq = useRef(0);
  const maxPage = Math.max(1, Math.ceil(total / pageSize));

  useEffect(() => {
    pageCache.current.set(1, initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 就地重拉第 1 页（2026-10-26 自 toggleNice 抽出共用）：精华开关与列头排序
   *  同一通道——拉回整表替换 + 视口锚定（不跳动）+ 分页状态归零 + 缓存重建。
   *  返回 ok / stale（已有更新请求接管，不可回滚）/ error（调用方自行回滚乐观态） */
  async function refetchFirstPage(
    nextNice: boolean,
    nextOrder: BbsOrder
  ): Promise<"ok" | "stale" | "error"> {
    const seq = ++reqSeq.current;
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (board) qs.set("board", board);
      if (q) qs.set("q", q);
      qs.set("page", "1");
      if (nextNice) qs.set("nice", "1");
      if (nextOrder !== "reply") qs.set("order", nextOrder);
      const res = await fetch(`/api/bbs/more?${qs}`);
      if (seq !== reqSeq.current) return "stale";
      if (!res.ok) throw new Error("加载失败");
      const data = (await res.json()) as { posts: BbsPostItem[]; hasMore: boolean; total?: number };
      pageCache.current = new PageCache<BbsPostItem[]>();
      pageCache.current.set(1, data.posts);
      const anchor = captureViewportAnchor(tableRef.current);
      flushSync(() => {
        setItems(data.posts);
        setWinStart(1);
        setCurPage(1);
        setBatchStep(0);
        setHasMore(data.hasMore);
        if (typeof data.total === "number") setTotal(data.total);
      });
      restoreViewportAnchor(tableRef.current, anchor);
      return "ok";
    } catch {
      return "error";
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  }

  /** 精华开关 URL 同步（2026-10-22）：replaceState 原样传回 history.state（Next 16
   *  app-router patch 了 replaceState，传 null 会 dispatch ACTION_RESTORE 异步跳顶，
   *  2026-10-16 实证铁律）；默认关删参，URL 即状态可分享 */
  function syncNiceUrl(on: boolean) {
    const url = new URL(window.location.href);
    if (on) url.searchParams.set("nice", "1");
    else url.searchParams.delete("nice");
    window.history.replaceState(window.history.state, "", url);
  }

  /** 列头排序 URL 同步（2026-10-26）：默认「更新」删参，其余 order=xxx；
   *  同样原样传回 history.state（Next 16 铁律） */
  function syncOrderUrl(o: BbsOrder) {
    const url = new URL(window.location.href);
    if (o === "reply") url.searchParams.delete("order");
    else url.searchParams.set("order", o);
    window.history.replaceState(window.history.state, "", url);
  }

  /** 精华开关就地重拉第 1 页（2026-10-22，对齐录像页 NF 乐观更新通道）：点击立即
   *  setNice + syncNiceUrl（按钮即时高亮、URL 即时同步），数据回来整表替换；
   *  失败静默回滚开关态与 URL。board 维持服务端 query（板块切换走 tabs 链接
   *  软导航，key 重挂载换新数据，tabs 链接携带 nice 态保证开关跨板块不丢）。 */
  async function toggleNice(next: boolean) {
    if (loading) return;
    setNice(next);
    syncNiceUrl(next);
    const r = await refetchFirstPage(next, order);
    if (r === "error") {
      /* 网络异常静默回滚：开关态与 URL 还原，表格数据未变，可重试 */
      setNice(!next);
      syncNiceUrl(!next);
    }
  }

  /** 列头排序切换（2026-10-26 张老师）：乐观切换 + 就地重拉第 1 页（同 toggleNice
   *  通道），失败静默回滚排序态与 URL；重复点击当前排序不动作 */
  async function switchOrder(next: BbsOrder) {
    if (loading || next === order) return;
    const prev = order;
    setOrder(next);
    syncOrderUrl(next);
    const r = await refetchFirstPage(nice, next);
    if (r === "error") {
      setOrder(prev);
      syncOrderUrl(prev);
    }
  }

  /** 列头排序链接目标（2026-10-26 张老师：改用 <a>）：当前筛选（board/q/nice）
   *  + 目标 order 的页面 URL——单击被拦截走就地重拉，右键/中键新标签可直接
   *  打开对应排序的服务端渲染页（href 即语义，排版与普通链接一致） */
  function pageUrl(o: BbsOrder) {
    const qs = new URLSearchParams();
    if (board) qs.set("board", board);
    if (q) qs.set("q", q);
    if (nice) qs.set("nice", "1");
    if (o !== "reply") qs.set("order", o);
    const s = qs.toString();
    return s ? `/bbs?${s}` : "/bbs";
  }

  function moreUrl(page: number, size?: number) {
    const qs = new URLSearchParams();
    if (board) qs.set("board", board);
    if (q) qs.set("q", q);
    qs.set("page", String(page));
    if (nice) qs.set("nice", "1");
    if (order !== "reply") qs.set("order", order);
    if (size && size > pageSize) qs.set("size", String(size));
    return `/api/bbs/more?${qs}`;
  }

  async function loadMore() {
    // !hasMore 守卫（2026-11-12）：与 VideoListFeed/BbsReplies 对齐，双保险
    if (loading || !hasMore) return;
    setLoading(true);
    const seq = ++reqSeq.current;
    try {
      // 请求页 ceil 语义（2026-11-12 修复重叠 BUG）：翻页整表替换后窗口可能不满一页
      //（尾页残页），floor 会把请求页锚回当前页自己——追加重复数据；ceil 满页时
      // 与 floor 同值（零回归），不满页时正确指向下一页。同 NewsFeed。
      const page = winStart + Math.ceil(items.length / pageSize);
      const size = nextBatchSize(batchStep, pageSize);
      const res = await fetch(moreUrl(page, size));
      if (seq !== reqSeq.current) return;
      const data = (await res.json()) as { posts: BbsPostItem[]; hasMore: boolean; total?: number };
      const prevCount = items.length;
      // 加载即翻页（2026-11-12 张老师定）：点「···」后当前页码 +1 指向新加载的
      // 首个新页，并滚动定位到新页首行（同 NewsFeed，否则页码停在原页、点 ▶
      // 只滚不翻页）。
      flushSync(() => {
        setItems((prev) => [...prev, ...data.posts]);
      });
      const tr = tableRef.current?.tBodies[0]?.children[prevCount] as HTMLElement | undefined;
      tr?.scrollIntoView({ behavior: "instant" as ScrollBehavior, block: "center" });
      setCurPage(page);
      // 新覆盖的整页入缓存
      const totalNow = prevCount + data.posts.length;
      for (let pg = Math.floor(prevCount / pageSize); pg < Math.ceil(totalNow / pageSize); pg++) {
        const from = pg * pageSize;
        const to = from + pageSize;
        if (from >= prevCount && to <= totalNow) {
          pageCache.current.set(winStart + pg, data.posts.slice(from - prevCount, to - prevCount));
        }
      }
      setBatchStep((s) => s + 1);
      setHasMore(data.hasMore);
      if (typeof data.total === "number") setTotal(data.total);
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
      if (items[first]) {
        setCurPage(p);
        const tr = tableRef.current?.tBodies[0]?.children[first] as HTMLElement | undefined;
        tr?.scrollIntoView({ behavior: "instant" as ScrollBehavior, block: "center" });
        return;
      }
    }
    setCurPage(p);
    const cached = pageCache.current.get(p);
    if (cached) {
      const anchor = captureViewportAnchor(tableRef.current);
      flushSync(() => {
        setItems(cached);
        setWinStart(p);
      });
      restoreViewportAnchor(tableRef.current, anchor);
      setBatchStep(0);
      setHasMore(p * pageSize < total);
      return;
    }
    const seq = ++reqSeq.current;
    setLoading(true);
    try {
      const res = await fetch(moreUrl(p));
      if (seq !== reqSeq.current) return;
      const data = (await res.json()) as { posts: BbsPostItem[]; hasMore: boolean; total?: number };
      if (!data.posts.length) {
        setHasMore(false);
        return;
      }
      pageCache.current.set(p, data.posts);
      const anchor = captureViewportAnchor(tableRef.current);
      flushSync(() => {
        setItems(data.posts);
        setWinStart(p);
      });
      restoreViewportAnchor(tableRef.current, anchor);
      setBatchStep(0);
      setHasMore(p * pageSize < total);
      if (typeof data.total === "number") setTotal(data.total);
    } catch {
      /* 失败静默，重试可再拖 */
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  }

  return (
    <>
      {/* 页头（2026-10-22 自 page.tsx 收拢进客户端壳）：h1 左、分类 tabs 紧随、
          精华开关贴 tabs 右侧、发布主题/搜索框动作组贴行尾——DOM 与原服务端
          渲染版完全一致（.box > .page_head > h1 + .bbs_head_nav） */}
      <div className="page_head">
        <h1 className="page_title">{t("论坛")}</h1>
        <div className="bbs_head_nav">
          {q ? (
            /* 搜索态：tabs 收起，显示结果条 + 清除返回（筛选与搜索互斥，q 优先，
               精华开关一并隐藏） */
            <div className="bbs_search_bar">
              <span className="bbs_search_kw">
                {t("搜索")} <em>“{q}”</em> {t("的结果")}
              </span>
              <TotalCount total={total} unit={t("帖")} />
              <Link className="button small" href="/bbs">
                {t("清除搜索")}
              </Link>
            </div>
          ) : (
            <>
              {/* 2026-10-22：tabs 去掉「精华」项（改正交开关）；链接携带当前 nice 态
                  （params），软导航换板块后开关态经 URL 保留 */}
              <Tabs
                base="/bbs"
                params={{ nice: nice ? "1" : undefined }}
                name="board"
                current={board === undefined ? "all" : board}
                options={[
                  ["all", t("全部")],
                  ...BBS_BOARDS.map((b) => [String(b.id), t(b.name)] as [string, string]),
                ]}
              />
              {/* 精华开关（2026-10-22 张老师需求）：NfToggle 同款钮 label=★（与行内
                  精华标记同符号，激活黄同语义），点击就地重拉不导航不跳顶 */}
              <NfToggle
                active={nice}
                onToggle={toggleNice}
                label="★"
                tip="只显示精华主题"
              />
            </>
          )}
          {/* 动作组（2026-09-26 二轮张老师：发布按钮移到搜索框左边、垂直居中对齐）：
              组内 align-items:center——按钮随搜索胶囊居中，整体贴行尾 */}
          <div className="bbs_actions">
            {canPost && (
              <Link className="button active small bbs_post_btn" href="/bbs/post">
                {/* 书写图标（2026-10-14 张老师：「发布主题」改「写文章」+ 前置笔形矢量图） */}
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  style={{ verticalAlign: "-2px", marginRight: 4 }}
                >
                  <path d="M12 20h9" />
                  <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
                </svg>
                {t("写文章")}
              </Link>
            )}
            <BbsSearch initialQ={q} />
          </div>
        </div>
      </div>
      <table ref={tableRef} cellPadding={0} cellSpacing={0} className="table full bbs_list">
        <thead>
          <tr>
            {/* 分类表头过 t()（2026-12-10 张老师二轮定「列头还是翻译一下较好」）：表头在
                414px 的主题列里单行放得下（「Category / Topic」自然宽 100.9px），翻译不影响
                版式。⚠️ 行内分类标签仍恒显示中文（见 BbsRow 注释）——那才是挤压标题的元凶 */}
            <th className="topic">{t("分类 / 主题")}</th>
            <th className="author">{t("作者")}</th>
            <th className="num">
              {/* 2026-10-26 列头排序：评论/阅读可点，按对应列逆序；激活项金色（行内
                  对应数字同步金色），未激活项列头灰。张老师三轮定稿：<a> 排版 */}
              <a
                className={"sort_link" + (order === "replies" ? " on" : "")}
                href={pageUrl("replies")}
                onClick={(e) => {
                  e.preventDefault();
                  switchOrder("replies");
                }}
              >
                {t("评论（论坛表头）")}
              </a>
              <span className="sort_sep"> / </span>
              <a
                className={"sort_link" + (order === "clicks" ? " on" : "")}
                href={pageUrl("clicks")}
                onClick={(e) => {
                  e.preventDefault();
                  switchOrder("clicks");
                }}
              >
                {t("阅读（论坛表头）")}
              </a>
            </th>
            {/* 2026-10-26：「最后更新」改「更新 / 发布」——默认按更新时间（更新高亮），
                点发布切发布时间逆序（时间列改显发布时间）；时间列筛选不高亮行 */}
            <th className="time">
              <a
                className={"sort_link" + (order === "reply" ? " on" : "")}
                href={pageUrl("reply")}
                onClick={(e) => {
                  e.preventDefault();
                  switchOrder("reply");
                }}
              >
                {t("更新（论坛表头）")}
              </a>
              <span className="sort_sep"> / </span>
              <a
                className={"sort_link" + (order === "post" ? " on" : "")}
                href={pageUrl("post")}
                onClick={(e) => {
                  e.preventDefault();
                  switchOrder("post");
                }}
              >
                {t("发布（论坛表头）")}
              </a>
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((p) => (
            <BbsRow key={p.id} p={p} showBoard={true} hlKw={q || undefined} order={order} />
          ))}
          {items.length === 0 && (
            <tr>
              {/* 空态文案由 q 就地分支（2026-12-10 英文站 i18n）：搜索态的「没有找到与“xx”
                  相关的主题」含动态关键字，必须由客户端 t(模板, { q }) 渲染——此前服务端
                  拼好整句经 emptyMsg 传入，客户端按整句查词典查不到（占位符不做反向
                  识别），英文站空态回落中文。q 本就在 query 里，不必再由服务端传文案 */}
              <td colSpan={4}>
                {nice && !q ? t("还没有精华主题") : q ? t("没有找到与“{q}”相关的主题", { q }) : t("还没有主题，来发第一帖吧。")}
              </td>
            </tr>
          )}
          {/* 2026-10-15 张老师要求：单页也显示翻页行（PageSlider single 态全灰不可点）。
              空列表（还没有帖子）仍整行隐藏——空态没有翻页语义 */}
          {(hasMore || items.length > 0) && (
            <tr className="bbs_more_row">
              <td colSpan={4}>
                <div className="list_footer">
                  <PageSlider
                    page={curPage}
                    pages={maxPage}
                    loading={loading}
                    onGoto={gotoPage}
                    hasMore={hasMore}
                    onMore={loadMore}
                  />
                </div>
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </>
  );
}
