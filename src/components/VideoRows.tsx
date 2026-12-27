"use client";

// 录像紧凑行的共享渲染件（2026-09-24 从 VideoTable 抽出）：
// /video 列表（服务端整页）与首页「最新录像」版块（客户端「加载更多」）共用，
// 保证两处列定义/配色/字号完全一致。
// 本组件不含 <table> 骨架与数据获取，只负责表头与行；依赖仅限纯模块
// （lib/format / lib/config），可安全进入客户端 bundle。
// 2026-10-15 张老师需求：表头点击排序（成绩/3BV/3BV/s/评论/点击/上传时间）+ 排序命中
// 高亮——sort 缺省时（首页/用户主页/审核页）保持纯文本表头，行为不变。

import Link from "next/link";
import type { ReactNode } from "react";
import type { VideoListItem } from "@/lib/queries";
import {
  INVALID_3BVS_TIP,
  INVALID_STNB_TIP,
  INVALID_TIME_TIP,
  LEVEL_NAMES,
  LEVEL_SHORT,
  MIN_3BV_FOR_3BVS,
  VIDEO_LIST_DEFAULT_DIR,
  type VideoLevel,
  type VideoListOrder,
  type VideoListDir,
} from "@/lib/config";
import { score3bvs, scoreTime, videoScores, stnbExactOf, TIME_YEAR, isRecent } from "@/lib/format";
import { TOUR_METRIC_SHORT, type TourMetricKey } from "@/lib/tour-metric";
import { RelTime } from "./RelTime";
import { AvatarCell, TitleBadge } from "./Cells";
import { buildUrl } from "./Pager";
import { useLocale, useT } from "./LocaleProvider";

// 2008 版级别配色（.Beg/.Int/.Exp + a.XXX 亮一档链接变体）
const LEVEL_CLS: Record<VideoLevel, string> = { beg: "lv_beg", int: "lv_int", exp: "lv_exp" };

// 软件图标映射（2026-10-29 张老师需求：列表新增「软件」列，级别列之前，图标+hover 全名气泡）。
// 图标 /images/software/*.png 统一 32×32 原图、16px 展示（retina 2x）；全名口径同下载页。
// Vienna 原图 16×16 像素风放大展示（sw--pixel 保硬边）；空值/未知软件（历史数据 25 条）灰色 ? 占位。
// 2026-10-29 二轮（张老师）：气泡显「全名+版本号」（逐盘版本：Arbiter 0.49/0.50/0.52 各代）；
// 图标一律灰度（grayscale，配色不抢级别色语言），列表与详情页同口径（三轮定稿）。
// Arbiter 白底图标灰度后仍过亮 → dim 追加 brightness 压暗。
// 2026-10-30 拆分（张老师）：元扫雷库值改为纯软件名「元扫雷」+ version=软件版本（3.3.4），
// 与 Arbiter|0.52 同构；startsWith 兜底保留（防回填前的历史混合值「元扫雷3.3.4」漏图标）。
const SOFTWARE_ICONS: Record<
  string,
  { icon: string; name: string; pixel?: boolean; dim?: boolean }
> = {
  Arbiter: { icon: "/images/software/arbiter.png", name: "Minesweeper Arbiter", dim: true },
  Clone: { icon: "/images/software/clone.png", name: "Minesweeper Clone" },
  Vienna: { icon: "/images/software/vienna.png", name: "Viennasweeper", pixel: true },
  "Saolei.wang": { icon: "/images/software/saolei.png", name: "Saolei.wang" },
  "元扫雷": { icon: "/images/software/yuansaolei.png", name: "Metasweeper" }, // en 气泡名（2026-12-09）
};

function softwareIcon(software: string): {
  icon: string;
  name: string;
  pixel?: boolean;
  dim?: boolean;
} | null {
  const hit = SOFTWARE_ICONS[software];
  if (hit) return hit;
  if (software.startsWith("元扫雷")) return SOFTWARE_ICONS["元扫雷"]!;
  return null;
}

/** 软件名全称（含版本号，2026-10-29 二轮张老师口径）：已知软件「Minesweeper Arbiter 0.52」；
 *  未知软件回退原值。
 *  2026-10-30 拆分后元扫雷与旧软件同构（software=元扫雷 / version=3.3.4 软件版本），
 *  走默认拼接展示「元扫雷 3.3.4」。
 *  Saolei.wang 的 version 列＝客户端版本（0.3＝格心录制旧版 / 0.4 起＝真实坐标），
 *  走默认拼接展示「Saolei.wang 0.4」 */
function softwareFullName(software: string, version: string): string {
  const hit = SOFTWARE_ICONS[software];
  if (!hit) return software || "未知软件";
  return version ? `${hit.name} ${version.trim()}` : hit.name;
}

/**
 * 软件图标（2026-10-29）：灰度展示（列表+详情页同口径，三轮定稿）；
 * detail=true 详情页软件名前缀用（无气泡——全名已在旁边文字里）。
 * unknown 时列表灰 ? 占位、详情页不渲染
 */
export function SoftwareIcon({
  software,
  version,
  detail = false,
}: {
  software: string;
  version: string;
  detail?: boolean;
}) {
  const t = useT();
  const sw = softwareIcon(software);
  if (!sw) {
    return detail ? null : (
      <span className="sw_icon sw--text" data-tip={t("未知软件")} aria-label={t("未知软件")}>
        ?
      </span>
    );
  }
  const cls = ["sw_icon", sw.pixel && "sw--pixel", sw.dim && "sw--dim"]
    .filter(Boolean)
    .join(" ");
  return (
    <span
      className={cls}
      data-tip={detail ? undefined : softwareFullName(software, version)}
      aria-label={detail ? undefined : softwareFullName(software, version)}
    >
      {/* 16px 定长小图标，不值得 next/image；沿用站内 <img> 直出（同 MobileNav 头像） */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={sw.icon} alt="" width={16} height={16} />
    </span>
  );
}

/** 行高亮列（2026-10-15 扩展：排序命中列）。id 列仅在显式排序态（URL 带 order=id，
 *  2026-10-23 升降序切换）才高亮——默认排序（URL 无 order）不高亮（张老师 2026-10-15 口径） */
export type VideoHighlight = VideoListOrder;

/** 升降序双箭头（2026-10-23 张老师需求）：上/下两枚小三角纵向堆叠，当前方向金色、
 *  另一枚暗色；置于 <a> 内部随链接 inline-flex 垂直居中（与文字垂直居中对齐） */
function SortArrows({ dir }: { dir: VideoListDir }) {
  return (
    <span className="sa" aria-hidden="true">
      <i className={`up${dir === "asc" ? " on" : ""}`} />
      <i className={`down${dir === "desc" ? " on" : ""}`} />
    </span>
  );
}

/** 表头排序链接参数（base + 固定筛选参数，order/dir 由表头自组） */
export interface VideoSortSpec {
  base: string;
  params: Record<string, string | number | undefined>;
  order: VideoListOrder;
  /** 当前方向（2026-10-23 升降序切换）：缺省=该列默认方向；显式态（URL 带显式 order，
   *  含 id）才渲染箭头/高亮——默认排序（URL 无 order）保持纯文本表头（张老师口径） */
  dir?: VideoListDir;
  /** URL 是否显式带 order（含 id）：/video 与用户主页直链带 order=id 或 dir 时为 true，
   *  默认进页（无 order 参数）为 false——表头「上传时间」不高亮不渲染箭头 */
  explicit?: boolean;
}

/** 表头（列定义唯一来源，多处共用）。有 sort 时可排序列渲染为链接（排行表头同语言）。
 *  onSort（2026-10-16）：提供时普通左键点击就地客户端排序（preventDefault 不导航），
 *  修饰键点击/中键仍走真实链接（新标签打开该排序的 URL，URL 即状态兜底）。
 *  2026-10-23 升降序切换：onSort 带方向——同列再点反向（箭头高亮换向），切列取该列默认方向。
 *  noSort3bv（2026-10-20 定向视图）：3BV 列禁排序（整列同值无意义），渲染纯文本。
 *  hideIoe（2026-10-28 张老师需求）：首页/用户主页去掉 IOE 列（/video 列表页保持全列）
 *  tourMetric（2026-11-22 张老师需求）：比赛录像区专用——计分项非 time/3bv/s/stnb
 *  时（这三项现有列已覆盖），3BV/s 与 STNB 两列合并替换为一列「比赛计分项」
 *  （惜步杯显示 Crossings；thrp/ioe 同理）。仅表头+行渲染换列，其余列不动 */
export function VideoHead({
  sort,
  onSort,
  noSort3bv,
  hideIoe,
  tourMetric,
  digitScoreCol,
}: {
  sort?: VideoSortSpec;
  onSort?: (order: VideoListOrder, dir: VideoListDir) => void;
  noSort3bv?: boolean;
  hideIoe?: boolean;
  tourMetric?: TourMetricKey;
  /** digit_count 比赛录像区（2026-12-25 张老师需求）：3BV/s 与 STNB 两列合并
   *  替换为一列「得分」（单盘合计分，可排序 dscore）；与 tourMetric 换列互斥 */
  digitScoreCol?: boolean;
}) {
  const t = useT();
  // 换列判定：digit_count 得分列 / tourMetric 计分项列——任一命中即 3BV/s+STNB 两列换一列
  const metricSwap = !!tourMetric && !hideMetricSwap(tourMetric);
  const swap = digitScoreCol || metricSwap;
  // 各列排序链接（order/dir 进 URL：显式态才带——默认排序 URL 省略 order）
  function col(order: VideoListOrder, label: string, title: string) {
    if (!sort) return label;
    const explicit = sort.explicit ?? (!!sort.order && sort.order !== "id");
    // 命中判定：显式态（含 order=id 直链）当前列即命中；默认态 id 列不高亮（张老师口径）
    const hit = explicit ? sort.order === order : sort.order === order && order !== "id";
    // 链接方向：命中列=反向（再点切换）；未命中列=该列默认方向
    const dir: VideoListDir = hit
      ? (sort.dir ?? VIDEO_LIST_DEFAULT_DIR[order]) === "asc"
        ? "desc"
        : "asc"
      : VIDEO_LIST_DEFAULT_DIR[order];
    const href = buildUrl(sort.base, {
      ...sort.params,
      order: order === "id" && !hit ? undefined : order,
      // 显式 id 直链回默认（去掉 order 参数）；其余带方向（默认方向省参保持旧链接兼容）
      dir: order !== "id" && dir !== VIDEO_LIST_DEFAULT_DIR[order] ? dir : undefined,
      page: undefined,
    });
    return (
      <Link
        href={href}
        className={hit ? "current" : ""}
        title={title}
        onClick={
          onSort
            ? (e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                e.preventDefault();
                onSort(order, dir);
              }
            : undefined
        }
      >
        {label}
        {hit && <SortArrows dir={sort.dir ?? VIDEO_LIST_DEFAULT_DIR[order]} />}
      </Link>
    );
  }
  return (
    <thead>
      <tr>
        <th>{t("上传者")}</th>
        {/* 软件（2026-10-29 张老师需求）：级别列之前，图标+hover 全名气泡（VideoRowLine 同步）。
            列名走**语境键**（2026-12-10 张老师报「首页和玩家主页的录像区列名 Software 改成 Soft，
            录像详情页的 Software 不变」）：列表表头是窄列，与同表头的 C / V（评论/点击）同属缩写口径；
            详情页信息行仍用通用键「软件」＝Software。本组件 VideoHead 被首页/玩家主页/录像页/
            比赛页的列表共用，列表表头统一显示 Soft（zh 由 t() 剥后缀仍显示「软件」）。 */}
        <th className="c sw">{t("软件⟦列表表头⟧")}</th>
        <th>{t("级别")}</th>
        <th>{col("time", t("成绩⟦列头⟧"), t("按成绩排列（快在前）"))}</th>
        {/* 定向视图（3BV 精确筛选）下 3BV 整列同值，禁排序纯文本（2026-10-20）。
            th 上的 bv/bvs/ioe/stnb 区分类名（2026-10-28）：移动端 #video/#user_videos
            需要单独放行 3BV/s 列（globals.css 媒体查询按类名定向隐藏） */}
        <th className="c bv">{noSort3bv ? "3BV" : col("3bv", "3BV", t("按 3BV 排列（大在前）"))}</th>
        {/* 2026-11-22 比赛计分项列：tourMetric 非 time/3bv/s/stnb 时，3BV/s 与 STNB
            两列一起去掉、换为一列「比赛计分项」（惜步杯显示 Crossings；thrp/ioe 同理）。
            比赛录像区恒 hideIoe（无 IOE 列），swap 列落位在 3BV 原两列的位置。
            2026-11-22 张老师需求：该列可点击排序（惜步杯按 crossings 排——按成绩排序
            需求落点），方向语义按列名取 VIDEO_LIST_DEFAULT_DIR（crossings 少在前）。
            2026-12-25 digit_count：同位换「得分」列（dscore 排序，大在前） */}
        {swap ? (
          <th className="c tourmetric">
            {digitScoreCol
              ? col("dscore", t("得分"), t("按得分排列（大在前）"))
              : col(tourMetric!, TOUR_METRIC_SHORT[tourMetric!], t(tourMetricSortTitle(tourMetric!)))}
          </th>
        ) : (
          <th className="c bvs">{col("3bvs", "3BV/s", t("按 3BV/s 排列（快在前）"))}</th>
        )}
        {/* 2026-10-20 张老师需求：新增 IOE（效率）/STNB（判雷）指标列，可点击排序；
            2026-10-28 hideIoe（张老师需求）：首页/用户主页不输出 IOE 列 */}
        {!hideIoe && <th className="c ioe">{col("ioe", "IOE", t("按效率 IOE 排列（大在前）"))}</th>}
        {!swap && (
          <th className="c stnb">{col("stnb", "STNB", t("按判雷 STNB 排列（大在前）"))}</th>
        )}
        <th>
          {/* 评论/点击同列两个独立排序入口（张老师要求均可触发排序） */}
          {sort ? (
            <>
              {col("comments", t("评论"), t("按评论数排列（多在前）"))}
              {" / "}
              {col("clicks", t("点击"), t("按点击数排列（多在前）"))}
            </>
          ) : (
            t("评论 / 点击")
          )}
        </th>
        {/* 2026-09-26 张老师要求：上传时间移到最右列；2026-10-15 可点击；2026-10-23 纳入
            升降序切换（显式态可高亮+箭头，默认倒序最新在前 → 再点转正序最早在前） */}
        <th>{col("id", t("上传时间"), t("按上传时间排列（默认倒序，点击切换升降序）"))}</th>
      </tr>
    </thead>
  );
}

/** 3BV/s 列保持还是省去（2026-11-22 比赛录像区口径）：比赛计分项是 3bvs/time/3bv
 *  时保持默认列（3BV/s 与 STNB 列照旧）；是 ioe/thrp/crossings 时 3BV/s+STNB 两列
 *  合并替换为「比赛计分项」一列——与计分无关的两列没有存在价值（张老师需求：
 *  惜步杯应显示 crossings 列）。time/3bv 本就有独立列（成绩/3BV），3bvs 即 3BV/s 列 */
function hideMetricSwap(metric: TourMetricKey): boolean {
  return metric === "time" || metric === "3bvs" || metric === "3bv";
}

/** 计分项 swap 列的排序提示文案（2026-11-22 可点击排序）：VideoListOrder 与
 *  TourMetricKey 同名同义（crossings/thrp/ioe），方向语义同 VIDEO_LIST_DEFAULT_DIR */
function tourMetricSortTitle(metric: TourMetricKey): string {
  if (metric === "crossings") return "按跨格数排列（少在前）";
  if (metric === "thrp") return "按 ThrP 吞吐效率排列（大在前）";
  return "按效率 IOE 排列（大在前）";
}

/** 关门成绩气泡的秒数显示（2026-12-25）：毫秒→去尾零秒（60_000→"60"，60_500→"60.5"） */
function fmtCutSec(ms: number): string {
  return (ms / 1000).toFixed(3).replace(/\.?0+$/, "");
}

/** 比赛计分项单行值（tourMetric swap 列渲染）：VideoListItem 各指标字段 → 格式化文本。
 *  惜步杯 crossings → cp 整数；thrp → 3 位小数；ioe 走行内已有 ioe 字段。 */
function tourMetricCellText(v: VideoListItem, metric: TourMetricKey): string {
  if (metric === "crossings") return v.cp != null && v.cp > 0 ? String(v.cp) : "-";
  if (metric === "thrp") return v.thrp != null && v.thrp > 0 ? v.thrp.toFixed(3) : "-";
  return v.ioe != null && v.ioe > 0 ? v.ioe.toFixed(3) : "-";
}

/** 单行（<tr>），列宽/配色见 globals.css 的 .video_table
 *  highlight：排序命中列整列黄（2026-09-27 起按成绩/按3BV/s，2026-10-15 扩展全部排序列；
 *  默认排序（上传时间）不高亮——张老师要求）。
 *  hideIoe（2026-10-28）：与 VideoHead 同开关——不输出 IOE 单元格（首页/用户主页）
 *  tourMetric（2026-11-22）：比赛录像区计分项——非 time/3bv/s/stnb 时 3BV/s+STNB
 *  两格合并替换为一格计分项值（表头 VideoHead 同判定）
 *  digitScoreCol（2026-12-25）：digit_count 比赛「得分」列（同位替换 3BV/s+STNB）
 *  tourCutoff（2026-12-25）：比赛各级别关门成绩（毫秒，仅 <999s 级别传入）——
 *  超关门（按录像 time 判定）的盘分数划掉 + 气泡「时间>{n}秒，分数无效」；
 *  划线落点=时间列 + 本比赛计分展示列（得分列/计分项列/3BV·3BV/s 列） */
export function VideoRowLine({
  video: v,
  highlight,
  hideIoe,
  stnbDigits = 3,
  tourMetric,
  digitScoreCol,
  tourCutoff,
}: {
  video: VideoListItem;
  highlight?: VideoHighlight;
  hideIoe?: boolean;
  /** STNB 列小数位数（2026-12-27 张老师定）：默认 3 位（/video 列表等）；
   *  首页录像板块与个人主页录像板块传 1。值由公式未舍入原值现算，非对落库 1 位值补零 */
  stnbDigits?: 1 | 3;
  tourMetric?: TourMetricKey;
  digitScoreCol?: boolean;
  tourCutoff?: Record<string, number>;
}) {
  const t = useT();
  const locale = useLocale();
  const scores = videoScores(v.board3bv, v.realTime, v.level as VideoLevel);
  const stnbText =
    v.stnb != null ? (stnbExactOf(v.level, v.board3bv, v.realTime) || v.stnb).toFixed(stnbDigits) : "";
  const lvCls = LEVEL_CLS[v.level as VideoLevel] ?? "";
  // 关门成绩（2026-12-25 张老师需求）：超关门的盘分数划掉 + 气泡。按录像 time 判定
  // （v.realTime=毫秒）；noRecord 盘已被运气盘规则全划，不再重复判定
  const cutMs = v.noRecord ? undefined : tourCutoff?.[v.level];
  const overCut = cutMs != null && v.realTime > cutMs;
  const cutTip = overCut ? t("时间>{n}秒，分数无效", { n: fmtCutSec(cutMs) }) : "";
  /** 超关门划线包装：active 时 del+气泡，否则原样（各计分展示列共用） */
  const cutDel = (content: ReactNode, active: boolean) =>
    active ? (
      <del data-tip={cutTip} aria-label={cutTip}>
        {content}
      </del>
    ) : (
      content
    );
  // 运气盘（noRecord，2026-11-02 张老师定）：所有成绩划掉——时间/3BV/s/STNB 三个
  // 成绩列 del + 气泡；IOE/3BV 属盘面分析指标照常展示。历史录像恒 false 不受影响
  return (
    <tr>
      <td className="name">
        {v.author ? (
          <>
            {/* 2026-09-24 张老师要求：性别图标与动态行同尺寸（8x8 small），用户名可点击进个人主页 */}
            <AvatarCell id={v.author.id} name={v.author.chineseName} englishName={v.author.englishName} sex={v.author.sex} gender="small" link />
            <TitleBadge title={v.authorTitle} classic={v.authorClassic} link />
          </>
        ) : (
          <span className="avatar_link">?</span>
        )}
      </td>
      {/* 软件列（2026-10-29）：与表头同步，位置=级别列之前；二轮起灰度+带版本气泡 */}
      <td className="c sw">
        <SoftwareIcon software={v.software} version={v.version} />
      </td>
      {/* 级别列（2026-12-09 张老师定：级别名统一用 Beg/Int/Exp）：英文站显示短名，
          中文站不变；level 落在 LEVEL_SHORT 之外（自定义盘等）回落原值 */}
      <td className={`level ${lvCls}`}>
        {locale === "en" ? (LEVEL_SHORT[v.level as VideoLevel] ?? v.level) : t(LEVEL_NAMES[v.level as VideoLevel] ?? v.level)}
      </td>
      <td className={`score ${lvCls}${highlight === "time" ? " current" : ""}`}>
        <Link href={`/video/${v.id}`} target="_blank" prefetch={false} title={t("点击查看录像")}>
          {v.noRecord ? (
            <del data-tip={t(INVALID_TIME_TIP)} aria-label={t(INVALID_TIME_TIP)}>{scoreTime(scores.time)}</del>
          ) : (
            // 超关门（2026-12-25）：时间列恒划线（关门判定本体）
            cutDel(scoreTime(scores.time), overCut)
          )}
        </Link>
        {v.noflag && (
          <span className="nf" title={t("仅用左键点击完成游戏，全程不用右键标雷")}>
            NF
          </span>
        )}
        {/* 2026-11-22 张老师需求：已挂接比赛（video.tournament_id）的参赛录像，
            成绩后金色「赛」下标（格式同 NF 小标）。hover 朝上气泡显比赛全称，
            点击新标签打开比赛详情页 /tournaments/:id；样式见 globals.css .tour_mark。
            2026-11-22 晚张老师定：下标链顺序 NF → 赛 → ✓/✕——审核状态标记永远最后 */}
        {v.tournamentId && v.tournamentName && (
          <Link
            href={`/tournaments/${v.tournamentId}`}
            target="_blank"
            prefetch={false}
            className="tour_mark"
            /* 2026-12-18 i18n：英文站气泡显英文比赛名（后台 name_en，未录则回落中文） */
            data-tip={locale === "en" && v.tournamentNameEn ? v.tournamentNameEn : v.tournamentName}
            aria-label={t("参赛录像：{name}", {
              name: locale === "en" && v.tournamentNameEn ? v.tournamentNameEn : v.tournamentName,
            })}
          >
            {t("赛")}</Link>
        )}
        {/* 2026-10-23 张老师需求：已审核（status=20）录像成绩后加绿色 ✓ 下标
            （待审 10 放行进前台后区分已审/未审）。2026-11-22 晚张老师定：
            ✓ 恒在下标链最后（NF/赛之后），不放在「赛」前面 */}
        {v.status === 20 && (
          <span className="reviewed" title={t("已通过审核")}>
            ✓
          </span>
        )}
        {/* 2026-10-23 张老师需求：屏蔽盘（status=0，仅本人主页可见）红 ✕
            （与 ✓ 同位置语义：此录像已被屏蔽，详情页可自助删除）——审核状态组恒最后 */}
        {v.status === 0 && (
          <span className="banned" title={t("该录像已被屏蔽")}>
            ✕
          </span>
        )}
      </td>
      {/* 本BV标记（2026-10-28 张老师需求）：首收=小数点角标 / PB=小数点角标（黄色），
          绝对定位在数字右侧不占排版；hover 数字高亮 + 气泡（样式见 globals.css .bv_marked）。
          20:44 张老师两轮定稿：角标统一为小数点字符（PB 不再用感叹号），颜色统一不分级别——
          新BV=绿 / 新PB=黄（span 上的 first/pb 类控制）。
          first_bv 与 pb_bv 互斥（首盘无旧纪录可破，上传侧保证） */}
      <td className={`c_3bvs bv c${highlight === "3bv" ? " current" : ""}`}>
        {/* 3bv 计分比赛的本列=计分展示列：超关门划线（2026-12-25） */}
        {cutDel(
          v.firstBv || v.pbBv ? (
            <span
              className={`bv_marked ${v.pbBv ? "pb" : "first"}`}
              data-tip={v.firstBv ? t("首次收集本BV") : t("本BV最新个人纪录")}
              aria-label={v.firstBv ? t("首次收集本BV") : t("本BV最新个人纪录")}
            >
              {v.board3bv}
              <i className="mk" aria-hidden="true">.</i>
            </span>
          ) : (
            v.board3bv
          ),
          overCut && tourMetric === "3bv" && !digitScoreCol
        )}
      </td>
      {/* 2026-11-22 比赛录像区列替换：计分项 ioe/thrp/crossings 时 3BV/s+STNB 两格
          减为一格计分项值（表头同步单列，行/表头格数保持一致）。
          2026-11-22 张老师需求：表头可排序后行格同步支持排序命中高亮（highlight）。
          2026-12-25 digit_count：同位换「得分」格（单盘合计分 v.digitScore）；
          超关门的盘本格划线（计分展示列），运气盘整格划线（同时间列口径） */}
      {digitScoreCol ? (
        <td className={`c_3bvs tourmetric c${highlight === "dscore" ? " current" : ""}`}>
          {v.noRecord ? (
            <del data-tip={t(INVALID_TIME_TIP)} aria-label={t(INVALID_TIME_TIP)}>
              {v.digitScore ?? "-"}
            </del>
          ) : (
            cutDel(v.digitScore ?? "-", overCut)
          )}
        </td>
      ) : tourMetric && !hideMetricSwap(tourMetric) ? (
        <td className={`c_3bvs tourmetric c${highlight === tourMetric ? " current" : ""}`}>
          {/* 计分项列=本比赛计分展示列：超关门划线（stnb 计分也走本格） */}
          {cutDel(tourMetricCellText(v, tourMetric), overCut)}
        </td>
      ) : (
        <>
          <td className={`c_3bvs bvs c${highlight === "3bvs" ? " current" : ""}`}>
            {scores["3bvs"] > 0 && !v.noRecord ? (
              // 3bvs 计分比赛的本列=计分展示列：超关门划线
              cutDel(score3bvs(scores["3bvs"]), overCut && tourMetric === "3bvs")
            ) : (
              // 无效成绩 hover 弹自定义气泡（2026-10-13 张老师要求，同录像详情页）；
              // 运气盘即使 3BV/s 值达标也整个划线（2026-11-02）
              <del data-tip={t(INVALID_3BVS_TIP)} aria-label={t(INVALID_3BVS_TIP)}>
                {score3bvs(Math.abs(scores["3bvs"]))}
              </del>
            )}
          </td>
          {/* 指标列（2026-10-20）：IOE 3 位小数；STNB 默认 3 位小数（未舍入原值），
              首页/个人主页录像板块经 stnbDigits=1 保持 1 位小数（2026-12-27 张老师定）。
              无指标行（个别老盘解析失败）显 -。hover 气泡说明指标含义 */}
          {!hideIoe && (
            <td className={`c_3bvs ioe c${highlight === "ioe" ? " current" : ""}`}>
              {v.ioe != null ? (
                <span data-tip={t("IOE 效率：每点击换回的 3BV")} aria-label={t("IOE 效率")}>
                  {v.ioe.toFixed(3)}
                </span>
              ) : (
                <span title={t("该录像暂无分析数据")}>-</span>
              )}
            </td>
          )}
          <td className={`c_3bvs stnb c${highlight === "stnb" ? " current" : ""}`}>
            {/* 2026-10-22 张老师定：初级 3BV<10（MIN_3BV_FOR_3BVS，中/高级上传下限本就
                高于 4）的 STNB 与 3BV/s 同口径划线不承认——运气盘虚高值（如 3BV=2 的
                4316）不当真成绩展示，也不参与排行（排行侧限界 2026-10-20 已上线）；
                2026-11-02 运气盘（noRecord）无论 3BV 多大都整个划线 */}
            {v.stnb != null ? (
              v.board3bv >= MIN_3BV_FOR_3BVS[v.level as VideoLevel] && !v.noRecord ? (
                <span data-tip={t("STNB 判雷：综合评分（越高越强）")} aria-label={t("STNB 判雷")}>
                  {stnbText}
                </span>
              ) : (
                <del data-tip={t(INVALID_STNB_TIP)} aria-label={t(INVALID_STNB_TIP)}>
                  {stnbText}
                </del>
              )
            ) : (
              <span title={t("该录像暂无分析数据")}>-</span>
            )}
          </td>
        </>
      )}
      <td className="counters">
        {/* 评论/点击分别包一层，排序命中时只黄对应数字（2026-10-15） */}
        <em className={highlight === "comments" ? "current" : undefined}>{v.comments}</em>
        {" / "}
        <span className={highlight === "clicks" ? "current" : undefined}>{v.clicks}</span>
      </td>
      <td className={`create_time ${isRecent(v.createTime) ? "time--recent" : "time--old"}`}>
        {/* 2026-11-01 张老师要求：hover 气泡显示详细时间（RelTime，替代原生 title 延迟） */}
        <RelTime time={v.createTime} max={TIME_YEAR} format="Y-n-j" />
      </td>
    </tr>
  );
}
