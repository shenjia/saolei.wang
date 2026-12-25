// 动态列表 + 等级筛选 + 「加载更多/页码滑条」（移植 views/common/more 的 cursor 加载逻辑）
// 初始数据由服务端渲染传入，点更多/切筛选走 /api/news/more 取 JSON 增量渲染
// 2026-09-24 二轮：底部改左右布局（左=总数 右=按钮），点击加载保持滚动位置
// 2026-10-14 二轮：用户主页场景（userId 存在）加 PageSlider 翻页条
//   （页码模式 ?page=N&base=15；首页新闻流保持纯加载更多——无翻页诉求）
// 2026-10-29 张老师定：首页（homeOnly）筛选整体替换为「阶段筛选」——
//   军衔体系观看者：全部/将帅/校尉/士兵；人神界观看者：全部/神界/人界
//   （tabs 随观看者体系即时切换；按作者行内快照分档，口径见 lib/stage.ts）；
//   用户主页保持原等级/类型 tabs 不变。
// 2026-12-11 张老师需求：首页（homeOnly）记住用户上次所选筛选档（cookie 存储，
// 见 homeFilterPref.ts），SSR 按 cookie 档直出数据与选中态（二轮改造：一轮的
// localStorage 挂载后应用有「先全部后记忆档」二次拉取抖动，已废弃）；挂载后
// 仅在观看者切换称号体系导致档位失效时回退「全部」。用户主页不参与记忆。

"use client";

import { useRef, useState, useEffect, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type { NewsItem } from "@/lib/queries";
import { NewsCellView } from "./NewsCellView";
import { PageSlider, nextBatchSize, PageCache } from "./PageSlider";
import { captureViewportAnchor, restoreViewportAnchor } from "./useNoJump";
import { useTitleSystem } from "./TitleSystemProvider";
import { useT as useTR, useLocale as useLocale0 } from "./LocaleProvider";
import { LEVEL_SHORT } from "@/lib/config";
import { STAGE_TABS_M, STAGE_TABS_C } from "@/lib/stage";
import { writeHomeFilter } from "./homeFilterPref";

export interface NewsFeedItem {
  news: NewsItem;
  /** 军衔制称号（服务端按快照评定） */
  title: string;
  /** 旧版称号备选（Phase 5：观看者体系切换；来自 NewsItem.authorTitles.c） */
  classic?: { name: string; color: string } | null;
}

// 2026-10-27 张老师定：原「论坛」tab 拆成「发表」「评论」两个——
// 发表只看自己写的文章（ARTICLE=40）；评论 = 文章回帖 + 录像评论（COMMENT=52）。
// 这两个 tab 与等级筛选互斥：选中时按 type 过滤，不再匹配 details.lv
const LEVEL_TABS: { key: string; label: string }[] = [
  { key: "", label: "全部" },
  { key: "beg", label: "初级" },
  { key: "int", label: "中级" },
  { key: "exp", label: "高级" },
  // post/comment 用**语境键**（站内同文异译的统一写法，见 lib/i18n/core.ts「语境键展示后缀」）：
  // 通用键「评论」在英文站是录像列表「评论/点击」窄表头的单字母缩写「C」（VideoRows），
  // 筛选 tab 需要完整单词 Comments；「发表」同理，免得通用键日后改值波及这里。
  // 后缀「（动态筛选）」只用于词典键名：en 查到干净译文；zh 由 t() 的 displayZh 统一剥掉、
  // 显示「发表」「评论」——**不要再为此加按语言分叉的字段**（enKey 曾是 displayZh 上线前的
  // 临时补丁，2026-12-10 已简化）。
  { key: "post", label: "发表⟦动态筛选⟧" },
  { key: "comment", label: "评论⟦动态筛选⟧" },
];

/** 发表/评论两个 tab 走 type 过滤（与等级筛选互斥），beg/int/exp 走 level 过滤 */
const isTypeTab = (key: string) => key === "post" || key === "comment";

export function NewsFeed({
  initial,
  userId,
  pageSize,
  initialHasMore,
  initialTotal,
  title,
  titleClassName,
  homeOnly,
  viewerId,
  initialLevel,
}: {
  initial: NewsFeedItem[];
  userId?: number;
  pageSize: number;
  initialHasMore: boolean;
  /** 当前筛选条件下的动态总数（左下角总数行） */
  initialTotal: number;
  /** 标题节点；传入时筛选 tabs 收进标题行右侧（首页版块布局） */
  title?: ReactNode;
  /** 标题附加类名（首页「录像」版块传 gray 走灰色次级标题，2026-09-24 张老师要求） */
  titleClassName?: string;
  /** 首页新闻流口径：加载更多/等级筛选只取 NEWS_HOME_TYPES（2026-09-24） */
  homeOnly?: boolean;
  /** 观看者 id（2026-11-18 关注系统）：>0 时首页 tabs 追加「关注」（时间线聚合） */
  viewerId?: number;
  /** 记忆筛选档（2026-12-11 二轮）：SSR 按 cookie 档直出（page.tsx 已校验合法性） */
  initialLevel?: string;
}) {
  const [items, setItems] = useState(initial);
  const [cursor, setCursor] = useState(initial.length ? initial[initial.length - 1].news.id : 0);
  const [hasMore, setHasMore] = useState(initialHasMore);
  const [total, setTotal] = useState(initialTotal);
  const [loading, setLoading] = useState(false);
  const [level, setLevel] = useState(initialLevel ?? "");
  const [switching, setSwitching] = useState(false);
  const [batchStep, setBatchStep] = useState(0); // 递增批量序号（驱动按钮文案，2026-10-14；切筛选重置）
  // 观看者称号体系（2026-10-29）：首页阶段 tabs 跟随切换（与 TitleBadge 同源同机制）
  const { system } = useTitleSystem();

  // ---- 翻页条状态（2026-10-14 四轮：首页+用户主页统一带翻页条，全走页码模式）----
  const [curPage, setPage] = useState(1);
  const tableRef = useRef<HTMLTableElement>(null);
  // 窗口起点显式跟踪（2026-10-16 修复「跳远页后拖不回第 1 页」，同 VideoListFeed）
  const [winStart, setWinStart] = useState(1);
  const pageCache = useRef(new PageCache<NewsFeedItem[]>());
  const reqSeq = useRef(0);
  const maxPage = Math.max(1, Math.ceil(total / pageSize));

  useEffect(() => {
    pageCache.current.set(1, initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function fetchPage(lv: string, cur: number, size?: number) {
    const url =
      `/api/news/more?cursor=${cur}&size=${size ?? pageSize}` +
      (userId ? `&user=${userId}` : "") +
      // 首页（homeOnly）：lv 是阶段 key 走 stage 参数；「关注」tab 走 follow=1；
      // 用户主页保持 type/level 语义
      (homeOnly
        ? lv === "fol"
          ? "&follow=1"
          : lv
            ? `&stage=${lv}`
            : ""
        : isTypeTab(lv)
          ? `&type=${lv}`
          : lv
            ? `&level=${lv}`
            : "") +
      (homeOnly && lv !== "fol" ? "&home=1" : "");
    const res = await fetch(url);
    return (await res.json()) as { items: NewsFeedItem[]; cursor: number; count: number; total: number };
  }

  /** 页码模式请求（翻页条；home 口径透传）：?page=N&base=pageSize */
  async function fetchByPage(lv: string, page: number, size?: number) {
    const url =
      `/api/news/more?page=${page}&base=${pageSize}&size=${size ?? pageSize}` +
      (userId ? `&user=${userId}` : "") +
      (homeOnly
        ? lv === "fol"
          ? "&follow=1"
          : lv
            ? `&stage=${lv}`
            : ""
        : isTypeTab(lv)
          ? `&type=${lv}`
          : lv
            ? `&level=${lv}`
            : "") +
      (homeOnly && lv !== "fol" ? "&home=1" : "");
    const res = await fetch(url);
    return (await res.json()) as { items: NewsFeedItem[]; cursor: number; count: number; total: number };
  }

  async function loadMore() {
    // !hasMore 守卫（2026-11-12）：翻页条 hasMore 口径曾被缓存分支误判复活，双保险
    if (loading || !hasMore) return;
    setLoading(true);
    const seq = ++reqSeq.current;
    try {
      const size = nextBatchSize(batchStep, pageSize);
      // 请求页 ceil 语义（2026-11-12 修复重叠 BUG）：翻页整表替换后窗口可能不满一页
      //（尾页残页），floor 会把请求页锚回当前页自己——追加出来的就是重复数据
      //（用户主页反复翻页+点更多，尾页 3 条动态重复成 15 条）。ceil 在满页时与
      // floor 同值（零回归），不满页时正确指向下一页。
      const page = winStart + Math.ceil(items.length / pageSize);
      const data = await fetchByPage(level, page, size);
      if (seq !== reqSeq.current) return;
      if (!data.items.length) {
        setHasMore(false);
        return;
      }
      // 加载即翻页（2026-11-12 张老师定）：点「···」后当前页码 +1 指向新加载的
      // 首个新页，并滚动定位到新页首行——否则页码停在原页，接着点 ▶ 走「窗口内
      // 滚动」分支，观感是「只滚一下、要点第二次才真翻页」。
      const prevCount = items.length;
      flushSync(() => {
        setItems((prev) => [...prev, ...data.items]);
      });
      const tr = tableRef.current?.tBodies[0]?.children[prevCount] as HTMLElement | undefined;
      tr?.scrollIntoView({ behavior: "instant" as ScrollBehavior, block: "center" });
      setPage(page);
      setCursor(data.cursor);
      setBatchStep((s) => s + 1);
      if (typeof data.total === "number") setTotal(data.total);
      if (data.count < size) setHasMore(false);
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  }

  /** 滑条换页（严格一页语义）：已加载窗口内滚动定位 / 缓存零请求 / 拉一页替换 */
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
      // hasMore 与拉取分支同口径（2026-11-12 修复重叠 BUG）：原 cached.length < total
      // 会把不满尾页（残页）误判成「还有更多」，··· 按钮复活后点更多把尾页追加
      // 到自己后面——数据重叠。页码口径 p*pageSize < total 与滑条 maxPage 一致。
      setHasMore(p * pageSize < total);
      return;
    }
    const seq = ++reqSeq.current;
    setLoading(true);
    try {
      const data = await fetchByPage(level, p);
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
      setCursor(data.cursor);
      setBatchStep(0);
      setHasMore(p * pageSize < total);
      if (typeof data.total === "number") setTotal(data.total);
    } catch {
      /* 失败静默，重试可再拖 */
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  }

  // 切换等级筛选：重置列表并取该等级第一页（批量序列/翻页状态同步重置）
  async function switchLevel(lv: string) {
    if (lv === level || switching) return;
    setSwitching(true);
    setLevel(lv);
    setBatchStep(0);
    setPage(1);
    setWinStart(1);
    try {
      const data = await fetchPage(lv, 0);
      setItems(data.items);
      setCursor(data.cursor);
      pageCache.current = new PageCache();
      pageCache.current.set(1, data.items);
      if (typeof data.total === "number") setTotal(data.total);
      setHasMore(data.count >= pageSize);
    } finally {
      setSwitching(false);
    }
  }

  // 观看者切换称号体系后（如军衔→人神界），当前选中阶段可能不在新 tabs 里
  // （如「将帅」），回「全部」重新加载（2026-10-29 阶段筛选随体系切换）；
  // 「关注」tab（fol）不受体系切换影响，保留。
  // 2026-12-11 二轮：记忆档已由 SSR 按 cookie 直出（initialLevel），挂载首跑不动档——
  // 仅当 system 与挂载时捕获值不同（观看者真切体系，含跨会话换体系用户的水合翻转）
  // 才做体系校验回退。不能直接在挂载首跑按体系校验：useSyncExternalStore 水合期间
  // system 可能仍是服务端默认值，误判「SSR 档不属当前体系」会把正确档刷回「全部」。
  const sysAtMount = useRef(system);
  useEffect(() => {
    if (!homeOnly || system === sysAtMount.current) return;
    const validKeys: string[] = (system === "c" ? STAGE_TABS_C : STAGE_TABS_M).map((t) => t.key);
    if ((viewerId ?? 0) > 0) validKeys.push("fol");
    if (level && !validKeys.includes(level)) switchLevel("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [system, homeOnly]);

  // 「发表」「评论」tab 只在用户主页出现：首页新闻流口径（NEWS_HOME_TYPES）本来就不含发帖/评论动态。
  // 首页（homeOnly）2026-10-29 起用阶段 tabs（随观看者体系切换）；登录态行尾追加「关注」
  // （2026-11-18 关注系统）；用户主页保持原等级/类型 tabs
  const baseTabDefs = homeOnly
    ? system === "c"
      ? STAGE_TABS_C
      : STAGE_TABS_M
    : userId
      ? LEVEL_TABS
      : LEVEL_TABS.filter((t) => !isTypeTab(t.key));
  const tabDefs =
    homeOnly && (viewerId ?? 0) > 0 ? [...baseTabDefs, { key: "fol", label: "关注" }] : baseTabDefs; // label 为中文原文，渲染处经 tr() 译出
  // tab 文案随语言（2026-12-09 i18n）。⚠️ 本组件循环变量名为 t，翻译函数用别名 tr
  // en 级别 tab 用简称 Beg/Int/Exp（2026-12-09 张老师定，个人主页三板块一致）
  const locale0 = useLocale0();
  const tr = useTR();
  // tab 文案随语言（2026-12-09 i18n）。⚠️ 本组件循环变量名为 t，翻译函数用别名 tr
  // en 级别 tab 用简称 Beg/Int/Exp（2026-12-09 张老师定，个人主页三板块一致）；
  // 其余走 tr(label)：语境键（发表/评论⟦动态筛选⟧）en 查译文、zh 由 displayZh 剥后缀
  const tabLabel = (key: string, label: string) =>
    locale0 === "en" && (key === "beg" || key === "int" || key === "exp")
      ? LEVEL_SHORT[key as "beg" | "int" | "exp"]
      : tr(label);
  const tabs = tabDefs.map((t) =>
    t.key === level ? (
      <span key={t.key || "all"} className="current">
        {tabLabel(t.key, t.label)}
      </span>
    ) : (
      <a
        key={t.key || "all"}
        href="#"
        onClick={(e) => {
          e.preventDefault();
          // 筛选偏好记忆（2026-12-11）：首页口径点选即落 cookie，SSR 按档直出
          if (homeOnly) writeHomeFilter("news", t.key);
          switchLevel(t.key);
        }}
      >
        {tabLabel(t.key, t.label)}
      </a>
    )
  );

  return (
    <>
      {title ? (
        <div className="news_head">
          {/* 标题节点直接渲染：首页传字符串保持 h1（26px 定稿），用户页「动态」
              传 <h2> 与其他板块标题同款（2026-09-24 张老师要求：不要变大、不要黄） */}
          {typeof title === "string" ? (
            <h1 className={titleClassName}>{title}</h1>
          ) : (
            title
          )}
          {/* 2026-09-27 张老师要求：筛选器与排行/录像页同款大号版对齐
              （去 side 小号变体与无定义的死类 head，标题+tabs 成等高标签带） */}
          <div className="news_tabs ranking_tabs">{tabs}</div>
        </div>
      ) : (
        <div className="news_tabs ranking_tabs side">{tabs}</div>
      )}
      <table ref={tableRef} cellPadding={0} cellSpacing={0} className="table">
        <tbody>
          {items.map(({ news, title: itemTitle, classic }) => (
            <NewsCellView key={news.id} news={news} title={itemTitle} classic={classic} />
          ))}
          {items.length === 0 && (
            <tr>
              <td className="text">{switching ? tr("加载中…") : tr("还没有记录。")}</td>
              <td></td>
            </tr>
          )}
        </tbody>
      </table>
      {/* 翻页条一行合一（2026-10-14 四轮：首页+用户主页统一；··· + 滑轨 + 页码）
          2026-10-15 张老师要求：单页也显示（PageSlider single 态全灰不可点） */}
      {/* 窗口底注（2026-12-15 张老师需求）：翻到流底（无更多）时，分割线下居中深灰小字
          「首页只显示最近30天内的新动态」。仅首页口径（homeOnly）渲染；关注流（fol）
          全量口径无窗口语义，不渲染。与录像区底注同款样式（feed_end_note）。 */}
      {!hasMore && !switching && homeOnly && level !== "fol" && (
        <div className="feed_end_note">
          <span className="feed_end_text">{tr("首页只显示最近30天内的新动态")}</span>
        </div>
      )}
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
