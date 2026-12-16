// 首页：新闻 + 录像 + 入伍新兵 + 排行前十（移植 views/home/index）
// 2026-09-24 张老师要求：「雷界快讯」更名「动态」并缩减到 15 条；其下新增录像版块
// （15 条按上传时间倒序，带级别选择器与底部「加载更多」，交互与新闻版块同构）；
// 右栏顶部「每日一星」「我的地盘」卡片均已撤下（后者 2026-09-24 张老师明示永久废弃：
// 该板块今后不再使用，直接删除，不再因登录态切换）。
// 2026-10-13 张老师要求：右栏顺序调整为 入伍新兵 → 论坛新帖 → 排行前十 → 站点统计
// （排行前十 从栏首移至论坛新帖之下；原名「十大元帅」更名，末列由时间改为「所在地区」）。
// 二轮定名：版块标题定为「新闻」「录像」，录像标题走灰色次级样式（字号保持 legacy 26px）。
// 2026-10-13 张老师要求：每日一星功能整体下线（评选触发一并移除）。
// 2026-10-25 张老师定新版口径恢复：少将及以上 ∪ 30 天名次进步者，排除近 30 日当选，
// 右栏「入伍新兵」上方展示（版式沿用 09 版卡片）。
// 2026-10-15 张老师要求：按钮文案「开一局」→「开始练习」；「国内TOP10」→「排行前十」；
// 移动端（≤880 单列带）「开始练习」改为页面顶部大按钮（新闻上方，高度 2 倍、字体图标加大，
// 桌面版侧栏按钮与置顶版并存、由 CSS 按断点显隐）。
// 2026-10-22 张老师要求：管理员登录态在侧栏「开始练习」按钮下方显示待审录像数
// （数字金色）+「去审核」小按钮直达 /admin/review；待审清零时不渲染。
// 2026-10-22 张老师要求：「开始练习」按钮下方新增「今日练习」板块——「今日已练习
// xxx/yyy 局」（xxx=我的局数绿显）+灰字「xx位雷友参与」+走势图铺满模块宽
// （2026-11-11 改版：只画我的活跃值，近 7 天），
// 口径与后台仪表盘「今日练习」KPI 一致（practice_log，含踩雷局与游客局）。

// 2026-11-01 张老师要求：登录态桌面侧栏「开始练习」宽度缩到 61.8%（黄金分割），
// 右侧补绿色按钮跳 /video/upload；未登录保持原全宽按钮。
// 二轮反馈修正：高度/字号/图标恢复原版（等比缩 61.8% 后太矮、字太小），仅缩宽度。
// 三轮反馈修正：右钮文案定「上传录像」、文字黑色。
// 四轮反馈修正：文案「上传录像」→「录像」，前置黑色上传图标（currentColor 随字色 #333）。
// 移动端置顶大按钮不参与（仍由 #play_entry_top 全宽接管，上传走顶栏菜单）。

// 2026-11-09 张老师要求：管理员审核提醒升级「一键过 / 需手审」双按钮（ReviewEntry 客户端组件，
// 计数按分拣池 getPoolCounts 拆分）——免核定池（绿钮）在首页就地批量过审不必进后台，
// 需核定池（玫瑰红钮）仍进后台逐条手审；一键过完成后气泡提示 + 板块按剩余手审数更新/消失。
// 2026-11-11 张老师要求：「今日练习」底部趋势曲线改为只显示自己的活跃值曲线
// （原黄/绿双线=全网/我的练习次数撤下；活跃值五源分日聚合，口径与活跃榜 active_points
// 同源；末点=今日实时活跃值；未登录不渲染图表）。

// 2026-12-16 张老师需求：分块流式渲染——原实现把全部板块数据塞进一个大 Promise.all，
// 任一查询慢（缓存到期重建/登录盐换键重建/DB 抖动）整页就空框架等到齐再一同刷出。
// 现按 Suspense 边界拆块：壳层（会话/个人块/盐/筛选档，全为亚毫秒级缓存读）立即上屏，
// 各板块独立并发取数、谁先到谁先流式渲染；未到板块显示与 .box 同几何的灰底脉冲骨架。
// 拆块明细：头条/新闻/录像/入伍新兵/热门/稀有/更新通告浮层 + 自取数的每日一星/论坛
// 新帖/站点统计各占一个边界；今日练习/审核提醒/双钮仍吃壳层 personal（60s 缓存，快）。
// 注意：kingTh（总司令阈值）原在 Promise.all 之后串行取，现并入各板块自己的
// Promise.all 并行取（unstable_cache+预热，命中零成本）；三处调用同键不放大查询。

import Link from "next/link";
import { Suspense } from "react";
import { cookies } from "next/headers";
import {
  getHomeHeadlines,
  getHomeNewsFeed,
  getHotVideos,
  getRareVideos,
  getNewbies,
  getNews,
  getNewsCount,
  getVideoFeedPage,
  getVideoFeedCount,
  getVideoFeedFolloweePage,
  type NewsItem,
  type VideoListItem,
} from "@/lib/queries";
import { getSession } from "@/lib/auth";
import { EmailBindNotice } from "@/components/EmailBindNotice";
import { UpdateNotice } from "@/components/UpdateNotice";
import { HOME_NEWS_NUMBER, HOME_VIDEO_NUMBER } from "@/lib/config";
import { TIME_NEVER, isRecent } from "@/lib/format";
import { RelTime } from "@/components/RelTime";
import { NewsFeed, type NewsFeedItem } from "@/components/NewsFeed";
import { VideoFeed } from "@/components/VideoFeed";
import { FitNamesScope } from "@/components/FitBadge";
import { AvatarCell, TitleBadge } from "@/components/Cells";
import { BbsLatestFeed } from "@/components/BbsLatest";
import { DailyStar } from "@/components/DailyStar";
import { SystemText } from "@/components/SystemText";
import { SiteStats } from "@/components/SiteStats";
import { FlopSprites } from "@/components/FlopSprites";
import { VideoHot } from "@/components/VideoHot";
import { VideoRare } from "@/components/VideoRare";
import { HeadlinesBoard } from "@/components/HeadlinesBoard";
import { PracticeToday } from "@/components/PracticeToday";
import StaleDayGuard from "@/components/StaleDayGuard";
import { ReviewEntry } from "@/components/ReviewEntry";
import { PracticeEntryTip, UploadEntryTip } from "@/components/HomeEntryTips";
import { todayDayIdx } from "@/lib/practice";
import { getHomePersonal } from "@/lib/home-personal";
import { getSiteUpdatesForNotice } from "@/lib/site-updates";
import { getFeedSalts } from "@/lib/feedsalt";
import { title as assessTitle, recordNewsExpTime } from "@/lib/assess";
import { getThunderKingThreshold } from "@/lib/title-system";
import { getI18n } from "@/lib/i18n/server";
import { STAGE_KEYS, type FeedStage } from "@/lib/stage";
import {
  parseHomeFilterPref,
  HOME_FILTER_COOKIE_NEWS,
  HOME_FILTER_COOKIE_VIDEO,
} from "@/components/homeFilterPref";

export const dynamic = "force-dynamic";

/** 筛选记忆档合法性校验（2026-12-11 二轮：筛选档落 cookie，SSR 直出）：lv ∈ STAGE_KEYS；
 *  fol 需登录态（登出后 cookie 残留回「全部」）。当前观看者体系专属档（如军衔 gen 对
 *  人神界观看者）服务端校验不了——由组件挂载 effect 按体系回退（罕见路径，非每载抖动） */
function validateHomeStage(lv: string, logged: boolean): string {
  if (lv === "fol") return logged ? "fol" : "";
  return (STAGE_KEYS as string[]).includes(lv) ? lv : "";
}

/** 分块骨架占位（2026-12-16 流式改造）：与 .box 同几何（继承列宽/外距）的灰底脉冲块，
 *  h=按板块典型高度给的 min-height 估算值（真实内容替换后自然贴合，误差只表现为
 *  占位期的一次轻微跳变）。纯视觉，aria-hidden；无文案故无需 i18n */
function SkelBox({ h }: { h: number }) {
  return <div className="box skel-box" style={{ minHeight: h }} aria-hidden="true" />;
}

// ---------- 分块子组件（2026-12-16 流式改造）：每块自带取数 + Suspense 内独立流式 ----------
// 设计约定：子组件只接「壳层已定档」的 promise/标量 props（promise 作为 props 传给
// server 子组件是 RSC 合法用法，React 渲染到该边界时才 await——先到的板块先上屏）。

/** 头条板块（2026-12-12 四类口径）：kingTh 并入本块取数 */
async function HeadlinesBlock({ salt }: { salt: string }) {
  const [headlineData, kingTh] = await Promise.all([
    getHomeHeadlines(salt),
    getThunderKingThreshold(),
  ]);
  // 头条行称号双体系（2026-12-12 张老师定，与新闻流同适配）：news 行与新闻流同口径
  // （recordNewsExpTime 按行内快照+本盘 real_time 取有效评定时间，classic 走 getNews 的
  // authorTitles）；② bv 行（2026-12-13 独立 video 路的合成行）同 news 口径评定；
  // tour 行（比赛第 1 名）带 getTourRanking 的 dualTitles 评定值。
  // （原①video 行军衔评定随 2026-12-11「TOP 成绩先下掉」一并移除，加回时从 d4a7d6ab 取）
  const metaOf = (r: (typeof headlineData.rows)[number]) => {
    if (r.kind === "news" || r.kind === "bv") {
      // ② bv 行的合成 NewsItem 在 r.bv.news（行主体是 BV 界限档），news 行在 r.news
      const n = r.kind === "bv" ? r.bv.news : r.news;
      return {
        title: assessTitle(recordNewsExpTime(n.expTime, n.details, n.videoRealTime), kingTh),
        classic: n.authorTitles?.c ?? null,
      };
    }
    // ⑤启动报名行无玩家主体（空称号）；③刷新行/⑥结束行玩家=第 1 名，同 getTourRanking 评定源
    if (r.kind === "tourStart") return { title: "", classic: null };
    return { title: r.tour.player.title, classic: r.tour.player.classic };
  };
  return (
    <HeadlinesBoard
      items={headlineData.rows}
      metas={headlineData.rows.map(metaOf)}
      subItems={headlineData.subRows}
      subMetas={headlineData.subRows.map(metaOf)}
      compItems={headlineData.compRows}
      compMetas={headlineData.compRows.map(metaOf)}
    />
  );
}

/** 新闻版块：行集+总数+kingTh 并行；审核联动 key 机制随块内移（口径不变） */
async function NewsBlock({
  rows,
  total,
  lv,
  viewerId,
  title,
}: {
  rows: Promise<NewsItem[]>;
  total: Promise<number>;
  lv: string;
  viewerId: number;
  title: string;
}) {
  const [news, newsTotal, kingTh] = await Promise.all([rows, total, getThunderKingThreshold()]);
  const feed: NewsFeedItem[] = news.map((n) => ({
    news: n,
    // 2026-10-28 张老师定：破纪录动态若产生军衔变化（从无到有/从低到高）按新军衔显示
    title: assessTitle(recordNewsExpTime(n.expTime, n.details, n.videoRealTime), kingTh),
    classic: n.authorTitles?.c ?? null,
  }));
  // 审核联动重挂载签名（2026-11-09 张老师需求：一键过后首页录像流/新闻流自动更新）。
  // 客户端 Feed 的 initial 态不随 router.refresh 重置（软导航铁律），服务端重渲再新鲜
  // 也到不了已挂载的列表——以内容签名作 key：内容无变化时 key 稳定（翻页/筛选态保留），
  // 审核改变行状态（✓ 下标）或流成员（新动态/屏蔽出流）时 key 变化强制重挂载吃新数据。
  // 2026-11-09 登录态实时盐：盐已让 SSR 每次拿到最新行集，签名 key 机制保留兜底
  // （访客路径审核联动依旧依赖它）。
  const newsFeedKey = news.map((n) => String(n.id)).join("-");
  return (
    <div id="news" className="box">
      {/* 2026-12-12 张老师定：新闻标题改亮灰次级样式（同「录像」h1.gray），
          金色 26px 大标题让位给上方头条板块 */}
      <NewsFeed
        key={newsFeedKey}
        title={title}
        titleClassName="gray"
        homeOnly
        initial={feed}
        initialLevel={lv}
        pageSize={HOME_NEWS_NUMBER}
        initialHasMore={news.length === HOME_NEWS_NUMBER}
        initialTotal={newsTotal}
        viewerId={viewerId}
      />
    </div>
  );
}

/** 录像版块：行集+总数并行（无需 kingTh，行内称号由数据自带的快照渲染） */
async function VideoBlock({
  rows,
  total,
  lv,
  nf,
  viewerId,
  title,
}: {
  rows: Promise<VideoListItem[]>;
  total: Promise<number>;
  lv: string;
  nf: boolean;
  viewerId: number;
  title: string;
}) {
  const [videos, videoTotal] = await Promise.all([rows, total]);
  // 审核联动重挂载签名（口径同 NewsBlock，见其注释）
  const videoFeedKey = videos.map((v) => `${v.id}:${v.status}`).join("-");
  return (
    <div id="video" className="box">
      <FitNamesScope selector="#video td.name">
        <VideoFeed
          key={videoFeedKey}
          title={title}
          titleClassName="gray"
          initial={videos}
          initialLevel={lv}
          initialNf={nf}
          pageSize={HOME_VIDEO_NUMBER}
          initialHasMore={videos.length === HOME_VIDEO_NUMBER}
          initialTotal={videoTotal}
          viewerId={viewerId}
        />
      </FitNamesScope>
    </div>
  );
}

/** 入伍新兵版块：发布者实时高级时间评军衔（2026-10-13 SUB 制），kingTh 并入本块取数 */
async function NewbiesBlock({ salt }: { salt: string }) {
  const { t } = await getI18n();
  const [newbies, kingTh] = await Promise.all([getNewbies(salt), getThunderKingThreshold()]);
  const newbieRows = newbies.map((n) => ({
    ...n,
    title: assessTitle(n.expTime, kingTh),
    classic: n.authorTitles?.c ?? null,
  }));
  return (
    <div id="newbie" className="box">
      {/* 板块名随观看者称号体系切换：军衔制「入伍新兵」/ 旧版「新人报到」（2026-10-18 张老师定） */}
      <h2>
        <SystemText m={t("入伍新兵")} c={t("新人报到")} />
      </h2>
      <table cellPadding={0} cellSpacing={0} className="table full">
        <tbody>
          {newbieRows.map((n) => (
            <tr key={n.id}>
              <td className="user">
                {n.author && (
                  <AvatarCell
                    id={n.author.id}
                    name={n.author.chineseName}
                    englishName={n.author.englishName}
                    sex={n.author.sex}
                    gender="small"
                    link
                  />
                )}
                <TitleBadge title={n.title} classic={n.classic} link />
              </td>
              <td className={"time " + (isRecent(n.createTime) ? "time--recent" : "time--old")}>
                <RelTime time={n.createTime} max={TIME_NEVER} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 热门录像（2026-10-26 口径：近 30 天点击 + 他人有效评论综合热度） */
async function HotBlock() {
  const hot = await getHotVideos();
  return <VideoHot videos={hot} />;
}

/** 稀有地图（2026-12-11 张老师定，dev 先行） */
async function RareBlock() {
  const rare = await getRareVideos();
  return <VideoRare videos={rare} />;
}

/** 更新通告浮层（2026-11-06 张老师要求）：渲染在 #page 外，无占位（fallback=null），
 *  到达即弹出；2026-12-11 张老师定：当日新登记条目不进弹窗，次日（+08:00）才放出 */
async function UpdatesBlock({ uid }: { uid: number }) {
  const updates = await getSiteUpdatesForNotice();
  return updates.length > 0 ? <UpdateNotice updates={updates} uid={uid} /> : null;
}

export default async function HomePage() {
  const { t } = await getI18n();
  // 邮箱绑定提醒（2026-10-15）：登录且未绑定已验证邮箱 → 遮罩浮层（2026-10-16 改版）
  const session = await getSession();
  // 个人块（2026-12-14 B 层分块缓存）：与公共块缓存键彻底分离，按 uid 独立 60s 缓存，
  // 登录态首页回源不再逐项打 DB；公共块全站共享的 unstable_cache/物化表口径不变。
  // 2026-12-16 流式改造：personal 仍留在壳层（今日练习/审核提醒/双钮都吃它，60s 缓存
  // 命中零成本），公共内容板块全部下沉到 Suspense 子组件各自取数。
  const personal = await getHomePersonal(session?.uid ?? 0, session?.role ?? 0);

  // 登录态实时盐（2026-11-09 张老师需求）：已登录访问首页时，动态流/录像发现流不走
  // 5 分钟缓存——盐=内容水位探测（feedsalt，亚毫秒探测+5s 微缓存），内容无变化命中
  // 同键热缓存（零开销），有新内容换键阻塞重建一次，登录即所见即所得。
  // 访客（未登录）盐为空串，键空间与预热体系完全一致，路径零变化。
  const salts = await getFeedSalts();

  // 筛选记忆档（2026-12-11 二轮）：点选筛选档落 cookie（homeFilterPref.ts），SSR 按
  // cookie 档直出数据与选中态——替代一轮的 localStorage 挂载后应用方案（先「全部」后
  // 记忆档的二次拉取抖动）。各档行/计数查询全走服务端既有缓存键（stage/nf/fol 已入键，
  // 见 queries.ts fetchHomeNewsStageCached / feed-dedup-v6 / news-count-v14），访客零重建成本。
  const ck = await cookies();
  const newsPref = parseHomeFilterPref(ck.get(HOME_FILTER_COOKIE_NEWS)?.value);
  const videoPref = parseHomeFilterPref(ck.get(HOME_FILTER_COOKIE_VIDEO)?.value);
  const newsLv = validateHomeStage(newsPref.lv, !!session);
  const videoLv = validateHomeStage(videoPref.lv, !!session);
  // 「关注」档不作为 stage 参数（关注流=全部类型聚合，与 /api/news/more follow 分支同口径）
  const newsStage: FeedStage = newsLv === "fol" ? "" : (newsLv as FeedStage);
  const videoStage: FeedStage = videoLv === "fol" ? "" : (videoLv as FeedStage);
  // 2026-12-16 流式改造：以下 promise 只创建不 await——作为 props 传入 Suspense 子组件，
  // 各板块边界内才消费（谁先到谁先流式渲染；promise 并发从此刻起算，与壳层渲染重叠）
  const newsRows: Promise<NewsItem[]> =
    newsLv === "fol" && session
      ? getNews({ followeeOf: session.uid, limit: HOME_NEWS_NUMBER })
      : getHomeNewsFeed(salts.news, newsStage);
  const newsTotalFetch =
    newsLv === "fol" && session
      ? getNewsCount({ followeeOf: session.uid })
      : getNewsCount({ home: true, stage: newsStage, ...(salts.news ? { salt: salts.news } : {}) });
  const videoRows: Promise<VideoListItem[]> =
    videoLv === "fol" && session
      ? getVideoFeedFolloweePage({
          followeeOf: session.uid,
          page: 1,
          base: HOME_VIDEO_NUMBER,
          limit: HOME_VIDEO_NUMBER,
          nf: videoPref.nf,
        })
      : getVideoFeedPage({
          level: "all",
          page: 1,
          base: HOME_VIDEO_NUMBER,
          limit: HOME_VIDEO_NUMBER,
          nf: videoPref.nf,
          stage: videoStage,
          salt: salts.video,
        });
  const videoTotalFetch =
    videoLv === "fol" && session
      ? getVideoFeedCount({ followeeOf: session.uid, nf: videoPref.nf })
      : getVideoFeedCount({ level: "all", nf: videoPref.nf, stage: videoStage, salt: salts.video });

  // 版块标题（i18n 已在壳层取好，字符串传给子组件，子组件不再各自取 t）
  const newsTitle = t("新闻");
  const videoTitle = t("录像");

  return (
    <>
    {/* 邮箱绑定提醒浮层（2026-10-16 张老师改版：提醒条 → 遮罩浮层 + 以后再说 24h）。
        渲染在 #page 之外：≤605px #page 有整页 zoom，fixed 遮罩做在里面会缩放失真 */}
    {personal.showEmailNotice && <EmailBindNotice />}
    {/* 更新通告浮层：流式边界（无占位），数据到后弹出；首屏 10 条 + 「···加载更多」
        递增 +10、未登录也弹（uid=0 组件内只给登录提示） */}
    <Suspense fallback={null}>
      <UpdatesBlock uid={session?.uid ?? 0} />
    </Suspense>
    {/* 跨天旧页自愈守卫（2026-12-01）：「今日练习」同为 SSR 快照，退出浏览器再进/
        标签恢复还原跨天前旧页面时回前台自动 reload 一次吃新数据（零 DOM） */}
    <StaleDayGuard day={todayDayIdx()} />
    <div id="page" className="two_columns">
    <ul id="home">
      <li className="main">
        {/* 移动端（≤880 单列带）置顶「开始练习」大按钮：高度翻倍（总高 100 CSS px）、
            字号 26px、图标 36px；桌面隐藏（display:none），侧栏小按钮照旧（2026-10-15 张老师要求）。
            注：≤605 视口有整页 zoom（0.65~0.94 档），渲染尺寸同比例缩放 */}
        <Link id="play_entry_top" href="/online">
          <svg viewBox="0 0 260 260" width="36" height="36" aria-hidden="true">
            <use href="#face-flat" />
          </svg>
          <span>{t("开始练习")}</span>
          {/* hover 气泡「X人正在练习」（2026-11-30 张老师要求；移动端触屏无 hover，
              气泡由 CSS @media (hover:hover) 兜底，触屏不显） */}
          <PracticeEntryTip />
        </Link>
        {/* 今日练习（2026-10-22 五轮张老师要求）：移动端副本，置于置顶「开始练习」大按钮下方、
            管理员审核提醒行上方。完成/尝试双口径 + 胜率 + 我的活跃值曲线（2026-11-11 改版） */}
        <PracticeToday
          prefix="practice_today_top"
          rankedToday={personal.rankedToday}
          mineWon={personal.practice.mineWon}
          mine={personal.practice.mine}
          netWon={personal.practice.todayWon}
          net={personal.practice.today}
          users={personal.practice.todayUsers}
          actTrend={personal.practice.mineActTrend}
          logged={!!session}
        />
        {/* 管理员待审提示行（2026-10-22）：移动端副本（桌面隐藏），紧贴置顶大按钮下方。
            2026-11-09 升级一键过/需手审双按钮，桌面与移动同组件两处挂载；
            2026-11-10 起管理员登录态恒挂载（初值 0 组件自隐），轮询自动显隐 */}
        {personal.isMgr && <ReviewEntry mobile exempt={personal.poolCounts.exempt} need={personal.poolCounts.need} />}
        {/* 头条板块（2026-12-12 dev 先行）：新闻之上固定 9 席精选，不翻页；
            标题尾问号 = 热门录像同款规则气泡。2026-12-16 起流式独立上屏 */}
        <Suspense fallback={<SkelBox h={330} />}>
          <HeadlinesBlock salt={salts.news} />
        </Suspense>
        {/* 新闻版块：流式独立上屏（骨架 min-height 按 15 行典型高度估算） */}
        <Suspense fallback={<SkelBox h={450} />}>
          <NewsBlock rows={newsRows} total={newsTotalFetch} lv={newsLv} viewerId={session?.uid ?? 0} title={newsTitle} />
        </Suspense>
        {/* 录像版块：流式独立上屏 */}
        <Suspense fallback={<SkelBox h={450} />}>
          <VideoBlock rows={videoRows} total={videoTotalFetch} lv={videoLv} nf={videoPref.nf} viewerId={session?.uid ?? 0} title={videoTitle} />
        </Suspense>
      </li>
      <li className="sidebar">
        {/* 「开始练习」按钮（2026-10-14 张老师定）：扁平笑脸银灰样式、与侧栏板块同宽，
            位于入伍新兵之上；为腾出其高度，论坛新帖由 8 条减为 6 条，保持左右栏底部基本对齐。
            仅桌面（≥881）显示；移动端由主栏顶部 #play_entry_top 接管（2026-10-15） */}
        <FlopSprites />
        {/* 2026-11-01 张老师要求：登录态一行双钮——「开始练习」55% +「传录像」45%，
            右钮（绿色+上传图标）跳 /video/upload；未登录保持原全宽钮。
            演进：等比缩 61.8% 太矮字太小→恢复原版高度只缩宽度→50% 对半分→
            2026-11-02 定稿：55/45 分 + 绿色版样式 + 指定 PNG 图标 + 文案「传录像」 */}
        {session ? (
          <div id="play_row">
            <Link id="play_entry" href="/online">
              <svg viewBox="0 0 260 260" width="24" height="24" aria-hidden="true">
                <use href="#face-flat" />
              </svg>
              <span>{t("开始练习")}</span>
              {/* hover 气泡「X人正在练习」（2026-11-30 张老师要求，下方弹出+小三角） */}
              <PracticeEntryTip />
            </Link>
            <Link id="upload_entry" href="/video/upload">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/images/upload-folder-icon.png" alt="" width={24} />
              <span>{t("传录像")}</span>
              {/* hover 气泡「你还可以上传 X 个录像」（2026-11-30 张老师要求，下方弹出+小三角） */}
              <UploadEntryTip />
            </Link>
          </div>
        ) : (
          <Link id="play_entry" href="/online">
            <svg viewBox="0 0 260 260" width="24" height="24" aria-hidden="true">
              <use href="#face-flat" />
            </svg>
            <span>{t("开始练习")}</span>
            {/* hover 气泡「X人正在练习」（2026-11-30 张老师要求；未登录同样出） */}
            <PracticeEntryTip />
          </Link>
        )}
        {/* 今日练习（2026-10-22 五轮张老师要求）：桌面侧栏副本，置于「开始练习」按钮下方、
            管理员审核提醒行上方。完成/尝试双口径 + 胜率 + 我的活跃值曲线（2026-11-11 改版） */}
        <PracticeToday
          prefix="practice_today"
          rankedToday={personal.rankedToday}
          mineWon={personal.practice.mineWon}
          mine={personal.practice.mine}
          netWon={personal.practice.todayWon}
          net={personal.practice.today}
          users={personal.practice.todayUsers}
          actTrend={personal.practice.mineActTrend}
          logged={!!session}
        />
        {/* 管理员待审提示行（2026-10-22 张老师要求）：2026-11-09 升级一键过/需手审双按钮
            （计数金色 + 绿钮免核定池就地批量过审 + 玫瑰红钮直达后台需核定池）；
            2026-11-10 起管理员登录态恒挂载（初值 0 组件自隐），每 60s 轮询自动显隐 */}
        {personal.isMgr && <ReviewEntry exempt={personal.poolCounts.exempt} need={personal.poolCounts.need} />}
        {/* 每日一星（2026-10-25 恢复）：自取数组件（评选在组件内完成），2026-12-16 起流式独立上屏 */}
        <Suspense fallback={<SkelBox h={190} />}>
          <DailyStar />
        </Suspense>
        {/* 入伍新兵版块：流式独立上屏 */}
        <Suspense fallback={<SkelBox h={280} />}>
          <NewbiesBlock salt={salts.news} />
        </Suspense>
        {/* 论坛新帖：自取数组件，2026-12-16 起流式独立上屏 */}
        <Suspense fallback={<SkelBox h={220} />}>
          <BbsLatestFeed />
        </Suspense>
        {/* 热门录像（2026-10-20 张老师要求：替换原「排行前十」板块；样式沿用 VideoHot
            原 /video 右栏同款紧凑行。原 #top 排行前十板块与 getTopUsers 查询一并撤下；
            2026-10-26 更名回「热门录像」，口径改为近 30 天点击 + 他人有效评论综合热度）：
            流式独立上屏 */}
        <Suspense fallback={<SkelBox h={300} />}>
          <HotBlock />
        </Suspense>
        {/* 稀有地图（2026-12-11 张老师定，dev 先行）：热门录像之下的同构板块，
            第三列时间成绩换成 3BV 数（hover 出现概率气泡）：流式独立上屏 */}
        <Suspense fallback={<SkelBox h={190} />}>
          <RareBlock />
        </Suspense>
        {/* 站点统计：自取数组件，流式独立上屏 */}
        <Suspense fallback={<SkelBox h={250} />}>
          <SiteStats />
        </Suspense>
      </li>
    </ul>
    </div>
    </>
  );
}
