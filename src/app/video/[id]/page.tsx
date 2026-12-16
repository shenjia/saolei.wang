// 录像详情页（移植 views/video/view）

import Link from "next/link";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { getComments, getCommentsCount, getVideoDetail, videoScores } from "@/lib/queries";
import { getSession } from "@/lib/auth";
import { clientIp, uniqueVideoAction } from "@/lib/stat";
import {
  COMMENT_TOP_NUMBER,
  INVALID_3BVS_TIP,
  INVALID_STNB_TIP,
  INVALID_TIME_TIP,
  LEVEL_NAMES,
  LEVEL_SHORT,
  MIN_3BV_FOR_3BVS,
  TERM_3BVS_TIP,
  TERM_3BV_TIP,
  TERM_NF_TIP,
  TERM_STNB_TIP,
  VIDEO_STATUS_NAMES,
  isManager,
  type VideoLevel,
} from "@/lib/config";
import { score3bvs, scoreTime } from "@/lib/format";
import { RelTime } from "@/components/RelTime";
import { AvatarCell, PlayerTip, TitleBadge } from "@/components/Cells";
import { SoftwareIcon } from "@/components/VideoRows";
import { UserPanel } from "@/components/UserCard";
import { CommentSection } from "@/components/Comments";
// 原地回放（2026-10-15 张老师需求：点播放后棋盘原地重演，复用练习页回放引擎；
// rmv/解析失败自动兜底 flop 全屏播放器——FlopPlayer 由 VideoReplayProvider 按需挂）
import { VideoReplayProvider, VideoReplayBoard, VideoReplayButton } from "@/components/VideoReplay";
import { VideoSelfDeleteButton } from "@/components/VideoSelfDeleteButton";
import { VideoAnalysisRadar } from "@/components/VideoAnalysis";
import { getVideoAnalysis, getVideoPerformance } from "@/lib/videoanalysis";
import { ensureVideoBoard } from "@/lib/videometrics";
// 综合评级的等级配色（与雷达图同一份，统一在 videoscore.ts 维护）
import { gradeColor } from "@/lib/videoscore";
import { VIDEO_STATUS } from "@/lib/config";
import { findTourByCodeInWindow } from "@/lib/tournament";
import { getI18n } from "@/lib/i18n/server";
import { localizedText } from "@/lib/i18n/core";
import { playerDisplayName } from "@/lib/i18n/core";

export const dynamic = "force-dynamic";

/** 级别 class（与录像列表 VideoRows 的 lv_* 口径一致） */
const LV_CLS: Record<string, string> = { beg: "lv_beg", int: "lv_int", exp: "lv_exp" };

/** 浏览器标签页标题（2026-10-16 张老师定）：
    「高级 xx.xx NF (3bv123) 人名的录像 | 扫雷网 Saolei.wang」（后缀由根布局 template 拼接） */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const videoId = parseInt(id, 10);
  if (!videoId) return {};
  const video = await getVideoDetail(videoId);
  if (!video) return {};
  // 屏蔽盘不给普通访客（含爬虫/meta 抓取）任何元数据；管理员与录像主人可见
  // （后台审核链直接链到前台详情页，2026-10-22；本人自助删除入口 2026-10-23）
  if (video.status === VIDEO_STATUS.BANNED) {
    const session = await getSession();
    if (!session || (!isManager(session.role) && session.uid !== video.author?.id)) return {};
  }
  const level = video.level as VideoLevel;
  const time = scoreTime(videoScores(video.board3bv, video.realTime, level).time);
  // en 标题（2026-12-09 张老师）：级别用简称 Beg/Int/Exp，「xx的录像」→ "xx's video"
  const { locale: vLocale } = await getI18n();
  const vEn = vLocale === "en";
  const levelName = vEn ? (LEVEL_SHORT[level] ?? video.level) : (LEVEL_NAMES[level] ?? video.level);
  const score = [
    levelName,
    time,
    video.noflag && "NF",
    `(3bv${video.board3bv})`,
  ]
    .filter(Boolean)
    .join(" ");
  // 作者名（2026-12-09 张老师「审核者的名字应是英文名」同口径）：英文站取英文名、为空回落中文名
  // ——只在渲染层挑字段（playerDisplayName），查询层/缓存不分语言
  const name = video.author ? playerDisplayName(vLocale, video.author) : "未知玩家";
  return { title: vEn ? `${score} ${name}'s video` : `${score} ${name}的录像` };
}

export default async function VideoViewPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
    const { t, locale } = await getI18n();
  const { id } = await params;
  const videoId = parseInt(id, 10);
  if (!videoId) notFound();

  const video = await getVideoDetail(videoId);
  if (!video) notFound();
  // 2026-10-22 张老师指令：已屏蔽录像不进前台（列表/搜索/动态已滤，此处详情页
  // 补口）——仅管理员可见（后台审核/管理页直接链到本页播放与下载，属「后台除外」）
  // 2026-10-23 张老师需求补充：录像主人本人也放行——屏蔽后只在个人主页可见（红 ✕），
  // 本人从详情页可自助删除（下载按钮旁红色删除钮）
  if (video.status === VIDEO_STATUS.BANNED) {
    const guard = await getSession();
    if (!guard || (!isManager(guard.role) && guard.uid !== video.author?.id)) notFound();
  }
  // 2026-10-22：先取 session 再取评论——本人待审行（status=5）按 viewerUid 放行
  const session = await getSession();
  // ?comment= 深链锚点（2026-10-29 消息通知落地，评论区渐进定位该评论）
  const anchorComment = parseInt((await searchParams).comment ?? "", 10) || 0;
  const [comments, commentTotal, clicksNow] = await Promise.all([
    getComments(videoId, 0, COMMENT_TOP_NUMBER, session?.uid ?? null),
    // 评论总数（「加载更多」括号内剩余条数口径，按实际行数而非 video_stat 冗余计数）
    getCommentsCount(videoId, session?.uid ?? null),
    // 点击计数（移植 actionView 的 uniqueAction('click')）——返回计数后最新值，
    // 页面显示用它兜底（2026-11-05 张老师：浏览永远不应为 0，首访即显示 1）
    (async () => uniqueVideoAction(videoId, "click", clientIp(await headers())))(),
  ]);
  // 显示口径：本次计数后的最新值；stat 行缺失（null）才退回读取时快照
  const clicksShown = clicksNow ?? video.clicks;

  // 比赛标识匹配（2026-11-18 张老师需求）：录像内嵌 race_identifier 与比赛 code 一致时，
  // meta 区显示比赛简称（链详情页）；未匹配/未设置标识的比赛保持只显示原标识文本。
  // 比赛量小（十场量级）且 code 有唯一索引，单次查询开销可忽略。
  // 2026-11-19 张老师需求：挂接关系（video.tournament_id）优先——上传自动分拣
  // （签名末尾命中，race 为 NULL）与后台手动挂接的录像同样要显示比赛链接；
  // race 反查仅作未挂接盘的兜底；2026-11-26 张老师定：反查必须校验时间窗口，
  // 赛后忘改标识的录像（如比赛结束后仍带 G11479）不再识别成比赛录像，只显原始标识。
  const linkedComp = video.tournamentId
    ? await prisma.tournament.findUnique({
        where: { id: BigInt(video.tournamentId) },
        select: { id: true, shortName: true, shortNameEn: true },
      })
    : null;
  const raceComp =
    !linkedComp && video.race
      ? await findTourByCodeInWindow(video.race, Number(video.createTime), video.software)
      : null;
  const raceCompShown = linkedComp ?? raceComp;

  const level = video.level as VideoLevel;
  const scores = videoScores(video.board3bv, video.realTime, level);
  // 标题成绩按级别配色（2026-10-13 张老师要求：初级绿 / 中级橙 / 高级金，与录像列表 hover 同色阶）
  const lvCls = LV_CLS[level] ?? "";
  // 棋盘空（RMV 旧上传没解析器，board 没落库）→ 从文件现解析兜底并回写库。
  // 与 metrics 缺行自愈同一思路；解析不出维持原样（棋盘不显示但页面不 500）。
  let board = video.board;
  if (!board) {
    board = (await ensureVideoBoard(video.id)) ?? "";
  }
  // 2026-10-14 张老师需求：本局六维表现雷达。10-16 张老师改定：待审只是合法性待确认，
  // 不应影响录像分析——屏蔽（status=0）才不显示
  const analysis =
    video.status !== VIDEO_STATUS.BANNED
      ? await getVideoAnalysis({
          id: video.id,
          level,
          noflag: video.noflag,
          bbbv: video.board3bv,
          realTime: video.realTime,
          filepath: video.filepath,
        })
      : null;
  // ---------- 「个人发挥」板块（2026-11-05 张老师需求） ----------
  // 右栏「录像评级」下方：三根绿色进度条＝本局 Time / 3BV/s / STNB 与录像作者
  // 个人最好成绩之比。Time 反比（最好/本局），3BV/s、STNB 正比（本局/最好）。
  // 置灰口径与标题区 del 划线完全一致：运气盘（noRecord）划掉 Time/3BV/s/STNB，
  // 3BV 低于 MIN_3BV_FOR_3BVS 划掉 3BV/s/STNB——被划掉项进度条置灰且固定填满，
  // 右侧比例换「无效」（2026-11-05 张老师定）。
  // NF/FL 分池比较（getVideoPerformance 内处理）；作者该级该模式无最好成绩的项整行不渲染。
  const perf = video.author
    ? await getVideoPerformance(video.author.id, level, video.noflag)
    : null;
  const perfValid3bvs =
    !video.noRecord && video.board3bv >= MIN_3BV_FOR_3BVS[level] && scores["3bvs"] > 0;
  const perfValidStnb =
    video.stnb != null && video.stnb > 0 &&
    !video.noRecord && video.board3bv >= MIN_3BV_FOR_3BVS[level];
  const perfPct = (ratio: number) => {
    const p = ratio * 100;
    return (p >= 99.95 && p < 100.05 ? 100 : Math.round(p * 10) / 10).toFixed(1);
  };
  const perfRows: {
    key: string;
    ratio: number;
    off: boolean;
    cur: string;
    best: string;
  }[] = [];
  if (perf) {
    if (perf.time != null && video.realTime > 0) {
      perfRows.push({
        key: "Time",
        ratio: perf.time / video.realTime,
        off: !!video.noRecord,
        cur: scoreTime(video.realTime),
        best: scoreTime(perf.time),
      });
    }
    if (perf.bvs != null) {
      perfRows.push({
        key: "3BV/s",
        ratio: scores["3bvs"] / perf.bvs,
        off: !perfValid3bvs,
        cur: score3bvs(Math.abs(scores["3bvs"])),
        best: score3bvs(perf.bvs),
      });
    }
    if (perf.stnb != null && video.stnb != null && video.stnb > 0) {
      perfRows.push({
        key: "STNB",
        ratio: video.stnb / perf.stnb,
        off: !perfValidStnb,
        cur: video.stnb.toFixed(1),
        best: perf.stnb.toFixed(1),
      });
    }
  }
  // 气泡「个人最佳」文案（2026-11-08 张老师定）：带上当前录像级别，
  // 如「个人初级最佳纪录」；NF 紧跟级别，如「个人高级NF最佳纪录」。
  // 纪录标签（2026-12-09 i18n）：英文站 "Personal Beginner best record"（NF 另有 NF 段）
  const perfBestLabel =
    locale === "en"
      ? `Personal ${t(LEVEL_NAMES[level] ?? level)}${video.noflag ? " NF" : ""} best record`
      : `个人${LEVEL_NAMES[level] ?? level}${video.noflag ? "NF" : ""}最佳纪录`;
  // 个人发挥盒内层（2026-11-09 张老师需求：与 radarInner 同模式抽成常量，侧栏原件 +
  // 主栏副本 .perf_main 两处渲染，≤880 主栏副本与录像评级雷达并排一行）
  const perfBody = perfRows.length > 0 ? (
    <>
      {/* 标题无问号（2026-11-05 张老师定：疑义不多） */}
      <h2 className="vr_h">
        <span className="vr_h_left">{t("个人发挥")}</span>
      </h2>
      <div className="vr_line" />
      {perfRows.map((r) => {
        const pct = Math.round(r.ratio * 1000) / 10;
        // 置灰行（划线成绩）不按比例：条固定填满，右侧比例换「无效」（2026-11-05 张老师定）
        const width = r.off ? 100 : Math.min(100, Math.max(0, pct));
        // 100% 行：进度条右侧的百分比换成金 PB 标签（2026-11-05 张老师需求，
        // 样式复刻排行模式数据面板 .pb_badge）；口径与百分比显示一致
        // （99.95–100.05 视作 100，见 perfPct）；置灰行不发牌。
        // 2026-11-07 张老师补充：超过 100%（打破个人最佳）同样发 PB——
        // ratio ≥ 1 或落进 100 显示带（浮点容差）都算
        const pb = !r.off && (r.ratio >= 1 || perfPct(r.ratio) === "100.0");
        return (
          <div className={`perf_row${r.off ? " off" : ""}`} key={r.key}>
            <span className="perf_label">{t(r.key)}</span>
            <span className="perf_bar">
              <em style={{ width: `${width}%` }} />
            </span>
            <span className="perf_pct">
              {pb ? <i className="pb_badge">PB</i> : r.off ? t("无效") : `${perfPct(r.ratio)}%`}
            </span>
            <span className="perf_tip">
              {r.key} = {r.off ? <s className="perf_tip_cur">{r.cur}</s> : r.cur}
              <b>{perfBestLabel} {r.best}</b>
            </span>
          </div>
        );
      })}
    </>
  ) : null;
  // 录像评级盒内容（2026-11-01 张老师需求：≤880 单列带侧栏整组 display:none，
  // 评级雷达改在录像主体板块下面显示——与用户主页「实力」雷达换位同模式：
  // 主栏副本 .radar_main 桌面 display:none，侧栏原件 ≥881 照旧；同一 JSX 两处渲染，
  // VideoAnalysisRadar 多实例安全（clipId 用 useId，globals.css 同源作用域自动复用））
  const radarInner = analysis ? (
    <>
      {/* 标题行（2026-10-15 张老师定）：左＝「录像评级」，右＝本局**综合评级**
          （五轴分位加权，与练习页结算面板同一个算法，见 lib/videoscore.ts performanceOf）。
          2026-10-30 张老师定：问号紧靠标题文字（vr_h 是 space-between，文字与问号
          必须包进同一左组 span，否则问号会被推到行中） */}
      <h2 className="vr_h">
        <span className="vr_h_left">
          {t("录像评级")}{/* 问号圆圈图标（2026-10-30，与首页每日一星同款 star_help）；
              2026-12-16 张老师定：改为链接到评级标准页 /page/rating，hover 文案
              「点击查看评级标准」（与用户主页「实力」问号同款交互） */}
          <Link
            className="star_help"
            href="/page/rating"
            target="_blank"
            prefetch={false}
            data-tip={t("点击查看评级标准")}
            aria-label={t("点击查看评级标准")}
          >
            <svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <circle cx="10" cy="10" r="8.4" />
              <path d="M7.6 8a2.5 2.5 0 1 1 3.4 2.33c-.7.28-1 .77-1 1.47v.3" strokeLinecap="round" />
              <circle cx="10" cy="14.6" r="0.9" fill="currentColor" stroke="none" />
            </svg>
          </Link>
        </span>
        <span className="vr_rate" style={{ color: gradeColor(analysis.overall) }}>
          {analysis.overall}
        </span>
      </h2>
      <div className="vr_line" />
      <VideoAnalysisRadar data={analysis.points} />
    </>
  ) : null;

  return (
    <VideoReplayProvider
      boardId={video.id}
      filepath={video.filepath}
      fileVer={video.fileVer}
      realTimeMs={video.realTime}
      videoId={video.id}
      radarPoints={analysis?.points}
      radarOverall={analysis?.overall}
      radarDists={analysis?.dists}
      radarPoolDesc={analysis?.poolDesc}
      radarBppBucketPrefix={analysis?.bppBucketPrefix}
      level={level}
      noflag={video.noflag}
      boardStr={board}
      minClicks={video.minClicks}
    >
    <div id="page" className="two_columns">
    <ul id="video_view">
      <li className="main">
        <div className="video_cell box">
          {/* 术语 hover 说明气泡（2026-11-02 张老师需求：新手向解释 NF/3BV/3BV/s/STNB；
              文案在 config.ts TERM_*_TIP。data-tip 只挂术语文字（.term），不挂整个成绩
              span——无效成绩时 del 自带的「不承认」气泡不能被整 span 气泡连带触发重叠 */}
          <h1>
            {locale === "en" ? (LEVEL_SHORT[level] ?? video.level) : (LEVEL_NAMES[level] ?? video.level)}
            {/* 运气盘（noRecord，2026-11-02 张老师定）：时间成绩同 3BV/s/STNB 划线不承认 */}
            {video.noRecord ? (
              <del data-tip={t(INVALID_TIME_TIP)} aria-label={t(INVALID_TIME_TIP)}>
                <em className={lvCls}>{scoreTime(scores.time)}</em>{t("秒")}</del>
            ) : (
              <em className={lvCls}>{scoreTime(scores.time)}</em>
            )}
            {video.noflag && <ins data-tip={t(TERM_NF_TIP)}>NF</ins>}
          </h1>
          <h2>
            <span className="board_3bv">
              <span className="term" data-tip={t(TERM_3BV_TIP)}>3BV</span>
              <em>{video.board3bv}</em>
            </span>
            <span className="score_3bvs">
              <span className="term" data-tip={t(TERM_3BVS_TIP)}>3BV/s</span>
              {scores["3bvs"] > 0 && !video.noRecord ? (
                <em>{score3bvs(scores["3bvs"])}</em>
              ) : (
                // 无效成绩：hover 弹自定义气泡说明原因（2026-10-13 张老师要求，
                // 原生 title 有 1s 延迟且是系统灰样式，故走 data-tip）；
                // 运气盘即使 3BV/s 值达标也整个划线（2026-11-02）
                <del data-tip={t(INVALID_3BVS_TIP)} aria-label={t(INVALID_3BVS_TIP)}>
                  {score3bvs(Math.abs(scores["3bvs"]))}
                </del>
              )}
            </span>
            {/* 2026-10-30 张老师需求：3BV/s 右侧显示 STNB（video_metrics.stnb，与列表
                STNB 列/雷达判雷轴同源）；运气盘划线与 3BV/s 同口径（MIN_3BV_FOR_3BVS，
                初 10 / 中 4 / 高 4）——低于限界 del 划掉 + INVALID_STNB_TIP 气泡。
                无指标行（rmv 旧盘等）不渲染整个 span，与右栏雷达盒「无基准不渲染」同思路 */}
            {video.stnb != null && video.stnb > 0 && (
              <span className="score_stnb">
                <span className="term" data-tip={t(TERM_STNB_TIP)}>STNB</span>
                {video.board3bv >= MIN_3BV_FOR_3BVS[level] && !video.noRecord ? (
                  <em>{video.stnb.toFixed(1)}</em>
                ) : (
                  <del data-tip={t(INVALID_STNB_TIP)} aria-label={t(INVALID_STNB_TIP)}>
                    {video.stnb.toFixed(1)}
                  </del>
                )}
              </span>
            )}
          </h2>
          {/* .info 只包棋盘（float 收缩宽）：meta 区/横线曾在其内部，右缘跟着
              盘面宽度走（初级盘缩到 726、高级盘溢出到 884），无法与成绩行
              STNB 右缘（恒 863）对齐——2026-11-05 张老师定搬出（见下条注释） */}
          <div className="info">
            <VideoReplayBoard id={video.id} level={level} board={board} />
          </div>
          {/* meta 区（2026-11-05 张老师需求定稿）：grid 两列三行——左列固定三行
              （作者/上传、审核/状态、软件/签名；p 原是 inline-block 收缩宽，名字短时
              行2行3会挤上同排，grid 化后各占一行固定），右列浏览/评论/下载各一行、
              与左列逐行对齐、右对齐。clear:both 落到棋盘浮层之下、拿满 cell 内容盒宽
              （右缘 871），再让 8px（同 STNB span 的 margin-right）→ 右缘 863 与
              STNB 右边缘齐平，不随盘面宽窄漂移 */}
          <div className="meta_area">
              <p className="meta">
                {video.author && (
                  <>
                    <AvatarCell id={video.author.id} name={video.author.chineseName} englishName={video.author.englishName} sex={video.author.sex} className="author" link />
                    <TitleBadge title={video.authorTitle} classic={video.authorClassic} link />
                  </>
                )}
                <span className="create_time">
                  {/* 2026-11-07 张老师：与称号徽标隔开（CSS margin 实现——JSX 文本空格会被
                      inline 渲染折叠，实测 0 宽）；site logo 紧跟「上传于」后面、时间之前 */}
                  {t("上传于")}{video.fromSite && video.fromSite.logo && (
                    <span className="site_icon" data-tip={t("来自{name}", { name: video.fromSite.name })}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={video.fromSite.logo} alt={video.fromSite.name} width={16} height={16} />
                    </span>
                  )}
                  <em><RelTime time={video.createTime} /></em>
                </span>
              </p>
              <span className="counters">
                {/* 标签包 .clabel（2026-12-09 张老师报「英文版 views/comments/downloads 三个数字
                    应对齐」）：三个 .counters 是 meta_area grid 右列里各自独立的盒子，纯 CSS 无法
                    让它们共享列宽；英文站由 CSS（body.en 作用域，见 globals.css「录像详情
                    计数对齐」块）把本行拆成 grid 项——数字与标签各占一列、三行同属外层 grid
                    的同列天然等宽。中文站无规则命中 .clabel，行内渲染与裸文本节点一致 */}
                <em>{clicksShown}</em><span className="clabel">{t("次浏览")}</span></span>
              <p>
                {video.reviewer && video.reviewTime && (
                  <>
                    <Link href={`/user/${video.reviewer.id}`} className="avatar_link reviewer" target="_blank" prefetch={false}>
                      {/* 审核者显示名（2026-12-09 张老师报「英文版中审核者的名字应是英文名」）：
                          与同页作者行（AvatarCell 内 playerDisplayName）同口径——英文站优先
                          英文名、为空回落中文名；中文站不变。气泡 PlayerTip 仍收双名 */}
                      {playerDisplayName(locale, video.reviewer)}
                      <span className="pt_bubble">
                        <PlayerTip id={video.reviewer.id} name={video.reviewer.chineseName} englishName={video.reviewer.englishName} />
                      </span>
                    </Link>
                    <span className="review_time">
                      {t("审核于")}<em><RelTime time={video.reviewTime} /></em>
                    </span>
                  </>
                )}
                {/* 2026-10-23 张老师需求：已通过（st20）文字后放 ✓（继承 st20 绿）；
                    待审核（st10）橙色显示（globals.css 提权覆盖 legacy 绿） */}
                <span className={`status st${video.status}`}>
                  {t(VIDEO_STATUS_NAMES[video.status] ?? video.status)}
                  {video.status === VIDEO_STATUS.REVIEWED && <em className="ok">✓</em>}
                </span>
              </p>
              <span className="counters">
                <em>{video.comments}</em><span className="clabel">{t("条评论")}</span></span>
              <p>
                {/* 2026-10-29 张老师需求：软件名前加原色图标（列表页灰度、详情页原色） */}
                <span className="software">
                  {t("软件")}<SoftwareIcon software={video.software} version={video.version} detail />
                  <em>{video.software} {video.version}</em>
                </span>
                <span className="signature">
                  {t("签名")}<em>{video.signature}</em>
                </span>
                {/* 比赛标识（2026-11-14 张老师需求）：evf race_identifier / rmv token
                    段提取落库，仅非空时展示——历史存量与站内生成的 evf 恒 NULL 不渲染。
                    2026-11-18：标识匹配到比赛时显示简称并链接详情页，未匹配保持原样。
                    2026-11-19：挂接关系（tournament_id）优先，race 反查兜底——
                    签名末尾命中自动挂接（race 为 NULL）的盘同样显示比赛链接。
                    2026-11-22：未匹配形态不再原样展示——标识划掉+暗灰示意无效，
                    hover 气泡（朝上）说明「未识别到对应比赛」 */}
                {(raceCompShown || video.race) && (
                  <span className="race_name">
                    {t("比赛")}{raceCompShown ? (
                      <Link href={`/tournaments/${raceCompShown.id}`} prefetch={false}>
                        {localizedText(locale, raceCompShown.shortName, raceCompShown.shortNameEn)}
                      </Link>
                    ) : (
                      <em className="race_unmatched" data-tip={t("未识别到对应比赛")}>
                        {video.race}
                      </em>
                    )}
                  </span>
                )}
              </p>
              <span className="counters">
                <em>{video.downloads}</em><span className="clabel">{t("次下载")}</span></span>
            </div>
            <hr />
            <VideoReplayButton />
            <a className="button" href={`/video/download/${video.id}`}>
              <svg className="btn_icon" viewBox="0 0 18 18" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M9 2v9.6" />
                <path d="M4.9 8 9 12.1 13.1 8" />
                <path d="M2.4 14.8h13.2" />
              </svg>
              {t("下载")}</a>
            {/* 本人可在下载按钮旁删除自己的待审/屏蔽录像；已通过录像不开放自助删除。
                确认后连带清理评论/引用动态，跳回个人主页。 */}
            {(video.status === VIDEO_STATUS.NORMAL || video.status === VIDEO_STATUS.BANNED) &&
              session && session.uid === video.author?.id && (
                <VideoSelfDeleteButton videoId={video.id} userId={session.uid} />
              )}
        </div>
        {/* 2026-11-01 张老师需求：≤880 单列带把侧栏整组隐藏（评级雷达连带消失），
            主栏这份副本在录像主体板块下、评论区上亮起（桌面 display:none，
            globals.css #video_view .radar_main 组；同一 radarInner 两处渲染）。
            2026-11-09 张老师需求：≤880 时「个人发挥」也照 radar_main 模式挂主栏
            副本 .perf_main，与「录像评级」并排一行（桌面两份副本都 display:none） */}
        {(radarInner || perfBody) && (
          <div className="radar_perf_row">
            {radarInner && <div className="radar box radar_main">{radarInner}</div>}
            {perfBody && <div className="perf box perf_main">{perfBody}</div>}
          </div>
        )}
        {/* 2026-10-22：评论区收拢为客户端壳——发表后就地插入列表头（张老师要求：
            评论发出后立刻可见，不管有没有过审；本人待审行查询层按登录态放行）
            2026-10-26：新增删除权限——发布者本人可删自己的评论、录像作者可删他人评论
            （videoOwnerId 供前端判定，服务端 /api/comment/delete 铁闸同口径） */}
        <CommentSection
          videoId={video.id}
          videoOwnerId={video.author?.id ?? 0}
          authorId={session?.uid ?? 0}
          isManager={!!session && isManager(session.role)}
          initial={comments}
          initialHasMore={comments.length < commentTotal}
          initialTotal={commentTotal}
          anchorComment={anchorComment}
        />
      </li>
      <li className="sidebar">
        {/* 2026-10-13 六轮：右栏由「名字 + 军衔」小盒换成与论坛右栏同款个人卡片 + 实力雷达图
            （卡片展示录像上传者；审稿人信息仍在正文区不动）
            2026-10-14：实力雷达下线（hideRadar），下方改挂本局的「录像分析」六维雷达 */}
        {video.author && <UserPanel userId={video.author.id} hideRadar />}
        {radarInner && (
          <div className="radar box">{radarInner}</div>
        )}
        {/* 「个人发挥」（2026-11-05 张老师需求）：三根绿色进度条＝本局成绩与作者
            个人最好成绩之比（Time 反比最好/本局，3BV/s、STNB 正比本局/最好）。
            行 hover 出气泡「xx = 当前值 个人最佳(NF)纪录 y」（后者元帅金 #e6db74）；
            被划线成绩（运气盘 / 3BV 低于限界）进度条置灰。仅桌面右栏（≤880 侧栏
            整组隐藏，移动端由主栏副本 .perf_main 与录像评级并排补位） */}
        {perfBody && <div className="perf box">{perfBody}</div>}
      </li>
    </ul>
    </div>
    </VideoReplayProvider>
  );
}
