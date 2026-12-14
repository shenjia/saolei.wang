// 纪录页 /records（2026-10-28 二轮，张老师口径）：
//
// 左栏（li.main 宽版）：一个大板块「纪录」——标准 .box 卡片 + page_head
//   （h1「纪录」左 + 三个级别筛选器右，复刻排行页页头；客户端切换级别），
//   每级别三图（时间 / 3BV/s / STNB）纪录演变，数据与后台「纪录演变」同口径
//   （lib/records.ts，10 分钟缓存），交互在 RecordsCurves 客户端组件。
// 右栏（li.sidebar 窄版）：八项「其他纪录」各一个标准 .box 板块——标题 h2 +
//   右侧大数 + 人名（AvatarCell 首页同款，含性别标记）+ 军衔（TitleBadge）+ 日期。
//   收集BV最多 = BV 榜第一（getBvRanking total，与排行页零口径差）。
//
// 军衔渲染走全站统一 TitleBadge（双体系随观看者切换）：曲线点 + 右栏行共 ~200 条
// 一次性丢给 dualTitles 批量换算（快照制口径：高级成绩 + 是否在榜，总司令=雷界第一人特判）。
//
// 版式复用首页 ul#home 双栏骨架（two_columns + li.main/li.sidebar）：
// 窄版右栏宽 288 与首页/录像/用户主页一致（2026-11-14 张老师选 A 收窄，直接继承
// #page #home 通用几何，无 records_old 覆盖；≤880 单列化 + page_head 堆叠由既有规则接管）。

import { getRecordsPageData } from "@/lib/records";
import { getSiteBvWall, type SiteBvHolder, type WallLevel } from "@/lib/site-bv-best";
import { getLevel3bvRanges } from "@/lib/queries";
import { dualTitles } from "@/lib/title-system";
import {
  RecordsCurves,
  type MetricSectionData,
  type SiteBvCellDTO,
  type SiteBvHolderDTO,
} from "@/components/RecordsCurves";
import { AvatarCell } from "@/components/Cells";
import { TitleBadge } from "@/components/TitleBadge";
import { donateYuanPlain } from "@/lib/donate";
import { getI18n } from "@/lib/i18n/server";
import { playerDisplayName } from "@/lib/i18n/core";
import type { Metadata } from "next";

// 页面标题随语言（2026-12-09 i18n）：静态 metadata 导出无法按请求 Host 切换，改为 generateMetadata
export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t("纪录") };
}

const LEVEL_NAMES: Record<string, string> = { total: "总计", beg: "初级", int: "中级", exp: "高级" };
// 图表小标题口径（张老师 2026-10-28 四轮起「XX纪录」；2026-11-06 「时间」→「Time」）
const METRIC_NAMES: Record<string, string> = {
  time: "Time纪录",
  "3bvs": "3BV/s纪录",
  stnb: "STNB纪录",
};

/** 大数 xxx.x万 显示（2026-10-28 七轮张老师定：w 改万；<1万 显示原值）。
 *  2026-12-09 i18n：英文站不进位「万」——3.2万 → "32k"（单位键「万」的英译为空串）。 */
function fmtWan(v: number, locale?: string): string {
  if (locale === "en") return v >= 1000 ? `${(v / 1000).toFixed(1).replace(/\.0$/, "")}k` : v.toLocaleString("en-US");
  if (v >= 10000) return `${(v / 10000).toFixed(1)}`;
  return v.toLocaleString("zh-CN");
}

/** 最多赞助金额显示（2026-12-09 19:12 张老师定：英文站用 K 单位）。
 *  val 为分。中文站沿用 donateYuanPlain「¥1,200」；英文站 ≥1000 元进位成「¥1.2K」
 *  （1 位小数、去尾零：120000 分 → ¥1.2K，1403728 分 → ¥14K），<1000 元仍显原值「¥500」。
 *  与本页 fmtWan 的 en 口径同构（英文站不进位「万」而用 k）。 */
function fmtDonate(v: number, locale?: string): string {
  if (locale !== "en") return donateYuanPlain(v);
  const yuan = v / 100;
  if (yuan >= 1000) return `¥${(yuan / 1000).toFixed(1).replace(/\.0$/, "")}K`;
  return `¥${yuan.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
}

/** 右栏七项的标题/单位（2026-10-28 四轮张老师定名；val 由 lib/records.ts 归一化为 number） */
const TOP_META: Record<string, { label: string; unit: string; fmt?: (v: number, locale?: string) => string }> = {
  // 最多赞助（2026-11-02 张老师要求，右栏置顶）：val 为分，fmtDonate 出「¥xx」/「¥x.xK」；
  // 站长按结余负数参与（口径在 lib/records.ts donateTop，与个人主页一致）
  donate: { label: "最多赞助", unit: "", fmt: fmtDonate },
  views: { label: "最高人气", unit: "万", fmt: fmtWan },
  bv: { label: "最多收集", unit: "个BV", fmt: (v, locale) => v.toLocaleString(locale === "en" ? "en-US" : "zh-CN") },
  upload: { label: "最多录像", unit: "部", fmt: (v, locale) => v.toLocaleString(locale === "en" ? "en-US" : "zh-CN") },
  post: { label: "最多文章", unit: "篇" },
  // 最多评论（2026-12-09 23:20 张老师定：英文站用「2.3k」格式）：en 走 fmtWan 的 k 进位
  //（与同页「最高人气 / 最多审核」同口径：1 位小数去尾零，<1000 显原值）；中文站不变
  comment: { label: "最多评论", unit: "条", fmt: fmtWan },
  history: { label: "最多纪事", unit: "篇" },
  review: { label: "最多审核", unit: "万", fmt: fmtWan },
};

export default async function RecordsPage() {
  // 全站 BV 纪录墙（2026-12-15 张老师需求）：左栏级别筛选选初中高级时图表下方出现——
  // 与个人主页纪录板块同版式，聚合全站各 BV 最快纪录（lib/site-bv-best.ts 落盘表）。
  // 区间 getLevel3bvRanges 与个人主页收集墙同源；墙数据与曲线/tops 并行取。
  const [{ curves, tops }, walls, ranges] = await Promise.all([
    getRecordsPageData(),
    getSiteBvWall(),
    getLevel3bvRanges(),
  ]);
  // 文案随语言（2026-12-09 i18n）。⚠️ 本页用 t 作 tops.map 的循环变量，翻译函数用别名 tr。
  // 常量表（LEVEL_NAMES/METRIC_NAMES/TOP_META）保持中文作为词典键，仅在传给渲染处译出——
  // getRecordsPageData 带 10 分钟缓存，数据不掺语言。
  const { t: tr, locale } = await getI18n();

  // 双体系称号批量换算：曲线点 + 右栏行 + 全站 BV 墙保持者一次取全
  //（dualTitles 内部只查一次雷界第一人）。墙保持者行内 exp_time/ranked 快照随
  // 纪录盘走（称号快照制口径，lib/site-bv-best.ts 读取层带出）。
  const wallLevels: WallLevel[] = ["beg", "int", "exp"];
  const wallHolders: (SiteBvHolder | null)[] = [];
  for (const lv of wallLevels) {
    for (const c of walls[lv]) {
      for (const h of [c.timeHolder, c.bvsHolder, c.stnbHolder]) if (h) wallHolders.push(h);
    }
  }
  const titleRows = [
    ...curves.map((c) => ({ userId: c.userId, expTime: c.expTime, ranked: c.ranked, sex: c.sex })),
    ...tops.map((t) => ({ userId: t.userId, expTime: t.expTime, ranked: t.ranked, sex: t.sex })),
    ...wallHolders.map((h) => ({ userId: h!.uid, expTime: h!.expTime, ranked: h!.ranked, sex: h!.sex })),
  ];
  const pairs = await dualTitles(titleRows); // 2026-11-06 总司令/雷帝=动态阈值档，dualTitles 内部统一评定

  // 曲线行与称号按下标对齐（titleRows 前段=curves 原序），先钉住再筛分组
  const curveRows = curves.map((c, i) => ({ ...c, pair: pairs[i] }));

  // 全站 BV 墙 DTO 装配：保持者称号对按下标取（wallHolders 收集序=三 holder 逐格序，
  // 空位跳过——DTO 侧同样只对非空 holder 消费下标，两序严格一致）
  const wallPairBase = curves.length + tops.length;
  let hi = 0;
  const siteWalls: Partial<Record<WallLevel, SiteBvCellDTO[]>> = {};
  for (const lv of wallLevels) {
    siteWalls[lv] = walls[lv].map((c) => {
      const mk = (h: SiteBvHolder | null): SiteBvHolderDTO | null => {
        if (!h) return null;
        const p = pairs[wallPairBase + hi++];
        return { uid: h.uid, name: h.name, en: h.englishName, s: h.sex, t: p };
      };
      return {
        bv: c.bv,
        time: c.time,
        timeVid: c.timeVid,
        timeGrade: c.timeGrade,
        timeH: mk(c.timeHolder),
        bvs: c.bvs,
        bvsVid: c.bvsVid,
        bvsGrade: c.bvsGrade,
        bvsH: mk(c.bvsHolder),
        stnb: c.stnb,
        stnbVid: c.stnbVid,
        stnbGrade: c.stnbGrade,
        stnbH: mk(c.stnbHolder),
      };
    });
  }

  // 曲线分组：指标板块 × 级别（四轮张老师定：左栏拆三板块，各自带四档级别筛选；
  // 总计三指标均为事件重放曲线，见 lib/records.ts）
  const sections: MetricSectionData[] = (["time", "3bvs", "stnb"] as const).map((metric) => ({
    metric,
    metricName: tr(METRIC_NAMES[metric]),
    levels: (["total", "beg", "int", "exp"] as const).map((level) => ({
      level,
      levelName: tr(LEVEL_NAMES[level]),
      points: curveRows
        .filter((c) => c.level === level && c.metric === metric)
        .sort((a, b) => a.ct - b.ct)
        .map((c) => ({
          v: c.vid,
          u: c.userId,
          n: playerDisplayName(locale, { chineseName: c.name, englishName: c.englishName }),
          en: c.englishName,
          s: c.sex,
          x: c.ct,
          y: c.val,
          t: c.pair,
        })),
    })),
  }));

  return (
    <div id="page" className="two_columns records_old">
      <ul id="home">
        <li className="main">
          <RecordsCurves sections={sections} siteWalls={siteWalls} ranges={ranges} />
        </li>
        <li className="sidebar">
          {tops.map((t, i) => {
            const meta = TOP_META[t.key];
            const val = meta.fmt ? meta.fmt(t.val, locale) : String(t.val);
            return (
              <div className="box records_top" key={t.key}>
                <div className="records_top_head">
                  <h2>{tr(meta.label)}</h2>
                  <span className="records_top_val">
                    {val}
                    {/* 金额自带 ¥ 前缀无单位后缀（2026-11-02 最多赞助） */}
                    {meta.unit && <small> {tr(meta.unit)}</small>}
                  </span>
                </div>
                <div className="records_top_sub">
                  {/* 「纪录保持者」标签（2026-12-09 23:20 张老师定：英文站去掉「Holder」字样，
                      让人名和军衔完整展示；中文站保持原样） */}
                  {locale !== "en" && <span className="records_top_label">{tr("纪录保持者")}</span>}
                  <span className="records_top_who">
                    <AvatarCell id={t.userId} name={t.name} englishName={t.englishName} sex={t.sex} link gender="small" />{" "}
                    <TitleBadge
                      title={pairs[curves.length + i].m}
                      classic={pairs[curves.length + i].c}
                      link
                    />
                  </span>
                </div>
              </div>
            );
          })}
        </li>
      </ul>
    </div>
  );
}
