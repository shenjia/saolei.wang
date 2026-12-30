// 比赛详情页「动态」板块客户端壳（2026-11-13 五轮 20:31 张老师定：
// 标准翻页组件 = 首页同款 PageSlider「···加载更多 + 滑轨滚动翻页」，非页码式 Pager）。
//
// 语义（与 TourListFeed 同口径）：
// · 滑轨/◀▶ 换页 → router.push(?ep=N&page=对方页码)，URL 即状态、RSC 重渲染；
// · 「···加载更多」→ GET /api/tournament/[id]/events?page=1&size=前缀长度
//   （动态最新在前、新事件会插到头部，前缀整批替换即「加载后最新快照」，无重复无跳行）；
//   hasMore 按「已加载 < total」判；
// · 首屏数据由服务端 RSC 传入（SSR 可见、无 JS 降级仍能看首屏与 URL 换页）；
// · 按玩家搜索（2026-11-26）：标题行搜索框复用排行页 .goto_form 样式与模糊推荐逻辑，
//   选中写 URL ?eauthor=<uid>，翻页/加载更多/切筛选/录像区搜索均透传，清除只删该参数。

"use client";

import Link from "next/link";
import { useState, useTransition, useRef } from "react";
import { useT as useTR } from "../LocaleProvider";
import { useRouter, usePathname } from "next/navigation";
import { PageSlider, nextBatchSize } from "@/components/PageSlider";
import { RelTime } from "@/components/RelTime";
import { AvatarCell } from "@/components/Cells";
import { TitleBadge } from "@/components/TitleBadge";
import { DeltaArrow } from "@/components/RankingRows";
import { compEventText, type TourEventRow, type TourEventsFilter } from "@/lib/tournament";
import { fmtTourScoreMode, type TourMetricKey } from "@/lib/tour-metric";
import { TourCalcTip } from "@/components/tournament/TourCalcTip";
import { TourEventsSearch } from "@/components/tournament/TourEventsSearch";
import { replaceWithoutJump } from "@/components/useNoJump";

export function TourEventsFeed({
  compId,
  initialRows,
  initialPage,
  initialTotal,
  initialTotalPages,
  /** 录像板块当前页码（URL ?page=，换动态页时带上不丢对方状态） */
  videosPage,
  pageSize,
  /** 计分数据项与方向（2026-11-21 多数据项：成绩格式化 + 提升箭头方向） */
  scoreMetric,
  scoreDesc,
  /** 计分方式（2026-12-18）：digit_count 成绩=数字次数，格式化分流用 */
  scoreMode = "",
  /** 动态筛选（2026-11-23 张老师需求）：URL ?ef=，服务端已按此过滤 */
  filter,
  loggedIn,
  /** 动态按玩家搜索（2026-11-26 张老师需求）：URL ?eauthor=<uid>，查询层已过滤 */
  author,
  /** 搜索框回显姓名（服务端按 uid 现查；空串=未搜索） */
  authorName,
  /** 比赛冠军（2026-12-12 张老师定：type=5 结束行显示「比赛结束，冠军：XXX」；
   *  服务端 getTourRanking 第 1 名现查，比赛级常量不随动态翻页变） */
  champion,
  /** 其余 URL 参数（录像页码/搜索/级别/排序等）：动态翻页与切筛选时原样带住，
   *  避免「选了录像筛选再翻动态页就丢筛选」——与录像侧 tourParts 同口径 */
  otherParams,
}: {
  compId: number;
  initialRows: TourEventRow[];
  initialPage: number;
  initialTotal: number;
  initialTotalPages: number;
  videosPage: number;
  pageSize: number;
  scoreMetric: TourMetricKey;
  scoreDesc: boolean;
  scoreMode?: string;
  filter: TourEventsFilter;
  loggedIn: boolean;
  author?: number;
  authorName?: string;
  champion?: { uid: number; name: string; englishName: string; sex: number; title: string; classic: { name: string; color: string } | null } | null;
  otherParams: Record<string, string | undefined>;
}) {
  const router = useRouter();
  // 翻页沿用当前真实 pathname（2026-11-22 张老师报「第一次翻页跳动」）：
  // 代号 URL（/tournaments/gsc19）进入时 push /tournaments/<id> 会让 pathname
  // gsc19→27 变化，ScrollReset 按「跨页导航」滚顶——第一翻跳、之后不跳的根因。
  // 同页翻页绝不能改 pathname（useNoJump.md 铁律）；顺带保住用户进来的地址形态
  const pathname = usePathname();
  const listRef = useRef<HTMLUListElement>(null);
  const [rows, setRows] = useState<TourEventRow[]>(initialRows);
  const [total, setTotal] = useState(initialTotal);
  const [totalPages, setTotalPages] = useState(initialTotalPages);
  const [step, setStep] = useState(0);
  const [loading, setLoading] = useState(false);
  const [pending, startTransition] = useTransition();
  const t = useTR();

  const hasMore = rows.length < total;

  /** 动态板块跳转 URL（换页/切筛选共用）：基底带住录像区筛选与页码，
   *  ep/ef 由本板块接管；切筛选一律 p=1（否则筛选后条数变少会停在空白页）。
   *  base 一律 usePathname()——代号 URL 进入后不能把 pathname 改成数字 id（跳动铁律）。 */
  function eventsUrl(extra: { p?: number; filter?: TourEventsFilter; author?: number | null }): string {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(otherParams)) {
      if (v !== undefined && v !== "") params.set(k, v);
    }
    if (videosPage > 1) params.set("page", String(videosPage));
    else params.delete("page");
    // 玩家搜索态由本板块接管（选中/清除时显式覆盖，翻页/切筛选照常带住）
    const a = extra.author === undefined ? author : extra.author;
    if (a && a > 0) params.set("eauthor", String(a));
    else params.delete("eauthor");
    const p = extra.p ?? 1;
    if (p > 1) params.set("ep", String(p));
    else params.delete("ep");
    const f = extra.filter ?? filter;
    if (f !== "all") params.set("ef", f);
    else params.delete("ef");
    const qs = params.toString();
    return qs ? `${pathname}?${qs}` : pathname;
  }

  /** 选中/清除玩家搜索：写 URL 交给 RSC 换入服务端已过滤数据；
   *  页码归 1（筛选后条数变少，停在旧页会空白）；同页参数变化不滚顶（scroll:false）。
   *  base 一律 usePathname()——代号 URL 进入后不能把 pathname 改成数字 id（跳动铁律） */
  function pickAuthor(user: { id: number; chineseName: string } | null) {
    startTransition(() => {
      router.push(eventsUrl({ p: 1, author: user?.id ?? null }), { scroll: false });
    });
  }

  async function loadMore() {
    if (loading || !hasMore) return;
    setLoading(true);
    try {
      const size = rows.length + nextBatchSize(step, pageSize);
      // 加载更多必须带筛选态（否则前缀被「全部」数据替换，等于静默取消筛选）；
      // 关注的人由 API 从 session 取，客户端不传 uid。
      const params = new URLSearchParams({ page: "1", size: String(size) });
      if (filter !== "all") params.set("ef", filter);
      // 玩家搜索态必须随「加载更多」透传，否则前缀被「全部玩家」数据替换
      if (author && author > 0) params.set("eauthor", String(author));
      const res = await fetch(`/api/tournament/${compId}/events?${params.toString()}`, {
        cache: "no-store",
      });
      if (res.ok) {
        const data = await res.json();
        // 视口零跳动（useNoJump 权威方案）：前缀整批替换会改变列表高度，锚定列表顶
        replaceWithoutJump(listRef.current, () => {
          setRows(data.rows);
          setTotal(data.total);
          setTotalPages(data.totalPages);
          setStep((s) => s + 1);
        });
      }
    } finally {
      setLoading(false);
    }
  }

  function gotoPage(p: number) {
    startTransition(() => {
      // 保持滚动位置（张老师 2026-11-19 凌晨定「原地不动」）：
      // scroll:false 拦 Next 滚顶 + ScrollReset 已修同页参数变化不滚顶；
      // 不做主动锚定——板块在视口内时原地替换即可（浏览器 scroll anchoring 保持视觉位置）
      router.push(eventsUrl({ p }), { scroll: false });
    });
  }

  const filterTabs: [TourEventsFilter, string][] = [
    ["all", t("全部")],
    ["finished", t("完赛")],
    ["follow", t("关注")],
  ];

  return (
    <>
      {/* 标题行与录像板块同构：h2 + tabs（comp_sec_head 底线对齐），
          tabs 走软导航换服务端数据；修饰键/中键保留真实 href 兜底 */}
      <div className="comp_sec_head">
        <h2>{t("动态")}</h2>
        <div className="news_tabs ranking_tabs">
          {filterTabs.map(([value, label]) =>
            value === filter ? (
              <span key={value} className="current">
                {label}
              </span>
            ) : (
              <a
                key={value}
                href={eventsUrl({ p: 1, filter: value })}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                  e.preventDefault();
                  startTransition(() => {
                    router.push(eventsUrl({ p: 1, filter: value }), { scroll: false });
                  });
                }}
              >
                {label}
              </a>
            )
          )}
        </div>
        {/* 按玩家搜索（2026-11-26）：与排行页搜索框同款（.goto_form），选中即筛该玩家动态 */}
        <div className="video_search">
          <TourEventsSearch uid={author} name={authorName} onPick={pickAuthor} />
        </div>
      </div>
      {rows.length > 0 ? (
        <ul className="comp_events" ref={listRef}>
          {rows.map((e) => (
            <li key={e.id} className="comp_ev_row">
              <span className="comp_ev_main">
                {/* 事件主体玩家（2026-11-18 晚张老师定：人名+性别+军衔同首页动态——
                    AvatarCell gender=small + TitleBadge；全站事件 1/3/5 无主体不渲染；
                    type=6 完赛事件带玩家主体+最终成绩，2026-11-22） */}
                {(e.userName && e.userId) || e.type === 6 ? (
                  <>
                    <AvatarCell
                      id={e.userId ?? 0}
                      name={e.userName ?? ""}
                      englishName={e.englishName}
                      sex={e.sex}
                      gender="small"
                      link
                    />
                    <TitleBadge title={e.title} classic={e.classic} link />
                  </>
                ) : null}
                <span className="comp_ev_text">
                  {/* 官方事件（报名开始/正式开始/正式结束）金色渲染（张老师 2026-11-18 晚定）；
                      type=5 结束行 2026-12-12 张老师定改「比赛结束，冠军：XXX」（冠军头像+名字
                      带主页链接，champion=服务端 getTourRanking 第 1 名，props 传入） */}
                  {e.type === 1 || e.type === 3 ? (
                    <b className="comp_ev_official">{t(compEventText(e.type))}</b>
                  ) : e.type === 5 ? (
                    <>
                      <b className="comp_ev_official">{t("比赛结束，冠军：")}</b>
                      {champion && (
                        <>
                          <AvatarCell id={champion.uid} name={champion.name} englishName={champion.englishName} sex={champion.sex} gender="small" link />
                          <TitleBadge title={champion.title} classic={champion.classic} link />
                        </>
                      )}
                    </>
                  ) : e.type === 6 ? (
                    /* 窗口赛完赛事件（2026-11-22 张老师定）：「已完赛」金色（同官方事件）；
                       2026-11-23 张老师定：窗口到点但没有任何参赛录像的玩家＝弃赛，
                       动态文本改暗灰「已弃赛」（服务端 abandoned 判据：个人窗口内/统一
                       计时赛本比赛内有无 status<>0 的挂接录像，与有无保底成绩无关）；
                       「最终成绩」标签+成绩数字拆到行右独立列（2026-11-22 气泡改造，
                       见下方 comp_ev_score 注释——原省略号容器会裁掉气泡）；
                       无有效成绩（totalMs=null）标签与数字一并不出（同原口径） */
                    <>
                      {e.abandoned ? (
                        <b className="comp_ev_abandoned">{t("已弃赛")}</b>
                      ) : /* 2026-11-24 张老师定：某级别未够盘数（用了保底成绩）→
                              「未完赛」亮灰（介于金「已完赛」与暗灰「已弃赛」之间）；
                              弃赛优先，calc 为 null 的老动态维持金色「已完赛」 */
                      e.calc?.some((c) => c.fill > 0) ? (
                        <b className="comp_ev_incomplete">{t("未完赛")}</b>
                      ) : (
                        <b className="comp_ev_finished">{t(compEventText(e.type))}</b>
                      )}
                      {e.totalMs !== null && <span className="comp_ev_finish_label">{t("最终成绩")}</span>}
                    </>
                  ) : e.type === 4 ? (
                    /* 成绩动态动作文本暗灰（2026-11-22 张老师定）：
                       与亮灰加粗的成绩数值区分层级，只弱化动作、数值仍突出 */
                    <span className="comp_ev_score_action">{t(compEventText(e.type))}</span>
                  ) : (
                    t(compEventText(e.type))
                  )}
                  {/* 成绩数字+提升幅度拆到行右独立列（2026-11-22 气泡改造），此处不再渲染 */}
                </span>
              </span>
              {/* 成绩数字独立列（2026-11-22 张老师需求「动态每条成绩数字 hover 出计算过程
                  气泡，同排行榜前10；包括最终成绩数字」）：
                  原先成绩在 comp_ev_main（overflow:hidden 省略号容器）内会被裁掉，
                  拆出来放 flex 兄弟列——顺带根治窄屏下省略号吃掉成绩数字的问题。
                  锚点类 comp_score_tip 复用排行榜既有 CSS 触发组（position:relative +
                  hover 时气泡 display:flex），气泡 absolute 上方弹出、pointer-events:none。
                  · type=4：当时比赛总成绩 + 提升幅度（方向按比赛 metric/desc 解释）；
                  · type=6：个人窗口内最终成绩（完赛快照）。
                  calc=computePlayerScores 产出的各级别明细，无成绩（totalMs=null）不挂。 */}
              {(e.type === 4 || e.type === 6) && e.totalMs !== null ? (
                <span className="comp_ev_score">
                  <b className={"comp_score_tip " + (e.type === 4 ? "comp_ev_total" : "comp_ev_finish_score")}>
                    {fmtTourScoreMode(scoreMode, scoreMetric, e.totalMs)}
                    {e.calc && e.calc.length > 0 && (
                      <TourCalcTip calc={e.calc} metric={scoreMetric} score={e.totalMs} digit={scoreMode === "digit_count"} />
                    )}
                  </b>
                  {e.type === 4 && e.prevTotalMs !== null && (
                    <>
                      {/* 提升箭头按 metric 方向（desc=true 越大越好→up，否则 down）；
                          2026-11-22 张老师定（crossings1 张一零判例）：成绩下降也发动态——
                          下降行渲染反向灰箭头（.delta.worse），数字与气泡照常。
                          ⚠️ 2026-12-30 判例修复：三元条件表达式必须整体加括号——原写
                          scoreDesc ? A>B : A<B ? (...) : ... 因 ?: 右结合被解析成
                          scoreDesc ? (A>B) : (...)，scoreDesc=true 时整个表达式只返回
                          布尔值 true/false（React 不渲染布尔），导致 digit_count/STNB/3BVS
                          等「越大越好」比赛所有成绩动态从来不显示提升/下降幅度（new2027 实证）。
                          提升值格式同新闻流 formatDelta（2026-12-30 张老师定）：固定 3 位小数保留尾零；
                          digit_count：次数差为整数，直接显示差值不除 1000（2026-12-18）。
                          首批成绩无上一批基准（prevTotalMs=null）不显示提升值，同新闻流首创行。 */}
                      {(scoreDesc ? e.totalMs > e.prevTotalMs : e.totalMs < e.prevTotalMs) ? (
                        <span className="delta">
                          <DeltaArrow dir={scoreDesc ? "up" : "down"} />
                          {scoreMode === "digit_count"
                            ? String(Math.abs(e.totalMs - e.prevTotalMs))
                            : (Math.abs(e.totalMs - e.prevTotalMs) / 1000).toFixed(3)}
                        </span>
                      ) : (scoreDesc ? e.totalMs < e.prevTotalMs : e.totalMs > e.prevTotalMs) ? (
                        <span className="delta worse">
                          <DeltaArrow dir={scoreDesc ? "down" : "up"} />
                          {scoreMode === "digit_count"
                            ? String(Math.abs(e.totalMs - e.prevTotalMs))
                            : (Math.abs(e.totalMs - e.prevTotalMs) / 1000).toFixed(3)}
                        </span>
                      ) : null}
                    </>
                  )}
                </span>
              ) : null}
              <span className="comp_ev_time">
                <RelTime time={e.createTime} />
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <div className="comp_section_empty">
          {author
            ? filter === "finished"
              ? t("暂无该玩家的完赛动态")
              : filter === "follow"
                ? t("暂无该玩家的关注动态")
                : t("暂无该玩家的动态")
            : filter === "follow" && !loggedIn
              ? t("请先登录后再查看关注动态")
              : filter === "finished"
                ? t("暂无完赛动态")
                : filter === "follow"
                  ? t("暂无关注动态")
                  : t("暂无动态")}
          {author ? (
            <>
              {"　"}
              <a
                href={eventsUrl({ p: 1, author: null })}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                  e.preventDefault();
                  pickAuthor(null);
                }}
              >
                查看全部动态
              </a>
            </>
          ) : null}
        </div>
      )}
      <div className="list_footer">
        <PageSlider
          page={initialPage}
          pages={totalPages}
          loading={loading || pending}
          onGoto={gotoPage}
          hasMore={hasMore}
          onMore={loadMore}
        />
      </div>
    </>
  );
}
