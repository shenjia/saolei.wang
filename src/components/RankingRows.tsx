"use client";

// 全级别排行表的共享渲染件（2026-09-24 张老师要求「加载更多」改造时从 RankingTable 抽出）：
// 列定义 / 成绩格 / 升降箭头 / 表头 / 行渲染——客户端（/ranking 加载更多）与
// 服务端（/area 分页 + RankingTable 薄封装）共用，保证两处渲染完全一致。
// 本组件不含 <table> 骨架与数据获取，只负责行与列。
// 2026-10-14 张老师需求：升降列拆出「占位」（deltaCol）与「内容」（showDelta）两个开关——
// 雷界榜切其它排序列时保留空列（表头文字 visibility:hidden 保宽），切级别版式不跳动。

import Link from "next/link";
import type { RankingRow } from "@/lib/queries";
import { scoreTime } from "@/lib/format";
import { INVALID_3BVS_TIP, LEVEL_SHORT, RANKING_BYS, type Level, type RankingBy } from "@/lib/config";
import { RankingName, TitleBadge } from "./Cells";
import { SystemText } from "./SystemText";
import { buildUrl } from "./Pager";
import { useLocale, useT } from "./LocaleProvider";

export const RANKING_COLS: { by: RankingBy; label: string; cls: string }[] = [
  { by: "beg_time", label: "初级", cls: "c_beg" },
  { by: "beg_3bvs", label: "3BV/s", cls: "c_3bvs" },
  { by: "int_time", label: "中级", cls: "c_int" },
  { by: "int_3bvs", label: "3BV/s", cls: "c_3bvs" },
  { by: "exp_time", label: "高级", cls: "c_exp" },
  { by: "exp_3bvs", label: "3BV/s", cls: "c_3bvs" },
  { by: "sum_time", label: "总计", cls: "c_sum" },
  { by: "sum_3bvs", label: "3BV/s", cls: "c_3bvs" },
  // 活跃（2026-11-10 张老师要求，地区内页）：7 日活跃值；0=7 日无活跃显示「-」
  { by: "act", label: "活跃", cls: "c_act" },
];

// 雷界/地区榜列宽钉死（2026-10-26 张老师要求：NF 开关/换页/加载更多列宽零变化）。
// table-layout:fixed 下列宽只由 colgroup 决定、与内容无关；各值 ≥ 实测最小内容宽
// （1px 钉宽 + scrollWidth 实测：[71,74,85,33,42,33,39,42,39,42,42,30]），
// 名字列给足 6 字中文名 + 性别图标（实测最长 ~94px）；2026-10-28 张老师再要求收紧
// （118→108，超长名走 ellipsis 兜底），余量由 fixed 布局按比例摊。
// 2026-11-10 张老师要求：活跃列仅地区内页显示——AREA_COL_WIDTHS=雷界 12 列 + 活跃 42；
// 全国/NF 榜（deltaCol 在位）用原 12 列宽。
export const RANKING_COL_WIDTHS = [73, 108, 105, 54, 62, 54, 60, 58, 60, 58, 60, 32];
export const AREA_COL_WIDTHS = [...RANKING_COL_WIDTHS, 42];
/** en 版列宽（2026-12-09 张老师定）：军衔列只留徽章（16px 实测）→ 105→40，
 *  腾出的空间让给人名列 108→150（英文名长，尽量完整显示）；
 *  zh 版不受影响（调用处按 locale 分流）。 */
export const RANKING_COL_WIDTHS_EN = [73, 150, 40, 54, 62, 54, 60, 58, 60, 58, 60, 32];
export const AREA_COL_WIDTHS_EN = [...RANKING_COL_WIDTHS_EN, 42];

// 军衔列预评：服务端（RankingTable）/ API 侧先算好随行传入，客户端零成本渲染
export type TitledRow = RankingRow & { title: string; classic?: { name: string; color: string } | null };

function ScoreCell({
  row,
  col,
  current,
}: {
  row: RankingRow;
  col: (typeof RANKING_COLS)[number];
  current: boolean;
}) {
  const t = useT();
  const v = row.scores[col.by];
  const isTime = col.by.endsWith("_time");
  // 活跃列（2026-11-10 地区内页）：7 日活跃值，纯数字无录像链接；0=7 日无活跃；
  // 排序命中挂 act_cur 保绿色（2026-11-10 张老师要求：命中列也绿，同活跃指数口径）
  if (col.by === "act") {
    return <td className={`${col.cls}${current ? " current act_cur" : ""}`}>{v ? v : "-"}</td>;
  }
  // hover 按级别变色（2026-10-13 张老师要求，与录像列表同逻辑）：初级绿、中级橙、高级金；
  // 总计列（sum）保持全站 hover 绿
  const lvCls = col.by.startsWith("beg") ? "hv_beg" : col.by.startsWith("int") ? "hv_int" : col.by.startsWith("exp") ? "hv_exp" : "";
  const cls = `${col.cls}${current ? " current" : ""}${lvCls ? ` ${lvCls}` : ""}`;
  // 有初级时间但 3BV 未达限界时，初级 3BV/s=0 是有效零纪录（2026-10-26 口径）；
  // 其他列的 0 仍表示无成绩。
  if (!v && !(col.by === "beg_3bvs" && row.scores.beg_time > 0)) return <td className={cls}>-</td>;
  // 3BV/s 负值 = 3BV 太小不被承认（删除线，对齐 Score3bvs 语义）
  // 2026-11-07 起排行表 3BV/s 显示 3 位小数（张老师要求，与全站时间 3 位小数口径对齐）
  const neg = !isTime && v < 0;
  const text = isTime ? scoreTime(v) : ((neg ? -v : v) / 1000).toFixed(3);
  const videoId = row.videos[col.by];
  // 无效成绩 hover 弹自定义气泡（2026-10-13 张老师要求，同录像详情页文案）；
  // 此时不再挂 <a> 的「点击查看录像」原生 title，免得两种提示叠在一起
  const inner = neg ? (
    <del data-tip={t(INVALID_3BVS_TIP)} aria-label={t(INVALID_3BVS_TIP)}>
      {text}
    </del>
  ) : (
    text
  );
  return (
    <td className={cls}>
      {videoId ? (
        /* prefetch={false}：_blank 新标签页用不上预取缓存（Next 16 源码实证 mountLinkInstance
            不看 target，照发预取请求白吃 nginx 限速配额）——排行页 Link 密度全站最高，是切榜 429 主因 */
        <Link href={`/video/${videoId}`} target="_blank" prefetch={false} title={neg ? undefined : t("点击查看录像")}>
          {inner}
        </Link>
      ) : (
        inner
      )}
    </td>
  );
}

/** 名次格（2026-12-09 张老师定：英文站「No.xxx」中的数字金色；各排行榜统一）。
 *  zh＝「第 N 位」、en＝「No.N」——「第/位/No.」亮灰（td.rank 色），**数字包 <em> 走既有
 *  `.ranking_table td.rank em { color:#fdc61d }` 金色规则**，与首页世界榜 / VS 卡片名次同口径。
 *  此前 time/进步榜走 t("第{n}位") 整句翻译输出纯文本（数字不金），BV/STNB 榜裸写中文未翻译——
 *  统一由本组件渲染，两种语言都带 <em>。纯展示组件，服务端/客户端通用。 */
export function RankCell({ n }: { n: number }) {
  const locale = useLocale();
  return (
    <>
      {locale === "en" ? (
        <>No.&nbsp;<em>{n}</em></>
      ) : (
        <>
          第&nbsp;<em>{n}</em>&nbsp;位
        </>
      )}
    </>
  );
}

/** 升降矢量箭头（2026-09-24 张老师要求：↑/↓ 字符换圆润小三角，颜色继承所在 span） */
export function DeltaArrow({ dir }: { dir: "up" | "down" }) {
  const d = dir === "up" ? "M6 2.2 10.5 10H1.5Z" : "M6 9.8 1.5 2h9Z";
  return (
    <svg className="d_arrow" width="9" height="9" viewBox="0 0 12 12" aria-hidden="true">
      <path d={d} fill="currentColor" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}

/** 一行（含锚点 id_{uid}，供「我在哪里」/搜索定位；hl=定位落地行持续高亮）。
 *  showAct（2026-11-10 张老师要求）：活跃列仅地区内页显示，雷界/NF/进步榜隐藏 */
export function RankingRowLine({
  row,
  by,
  delta,
  showDelta,
  deltaCol,
  hl,
  showAct = false,
}: {
  row: TitledRow;
  /** 排序命中列；null=无成绩列命中（进步榜等非成绩排序场景） */
  by: RankingBy | null;
  delta?: number | null;
  /** 升降列是否渲染内容（仅总计时间排序时有日升降数据） */
  showDelta: boolean;
  /** 升降列是否占位（2026-10-14 张老师需求：雷界榜切其它排序列时保留空列，版式不跳动） */
  deltaCol?: boolean;
  hl?: boolean;
  /** 活跃列显隐（2026-11-10 地区内页专属）：默认隐藏 */
  showAct?: boolean;
}) {
  const t = useT();
  const locale = useLocale();
  const cols = showAct ? RANKING_COLS : RANKING_COLS.filter((c) => c.by !== "act");
  // 特邀选手行（2026-12-11 张老师定）：海外玩家保留展示不占 CN 名次——数据层 rank=0。
  // 名次格「- 海外 -」（标签左右半角-，张老师定不去掉横线），行底色微亮区分、升降列留空
  const guest = row.rank === 0;
  return (
    <tr id={`id_${row.id}`} className={guest ? `guest${hl ? " hl" : ""}` : hl ? "hl" : undefined}>
      <td className="rank">
        {guest ? (
          <span className="guest_rank" title={t("海外选手，不占国内排名")}>
            - <span className="guest_tag">{locale === "en" ? "Guest" : t("海外")}</span> -
          </span>
        ) : (
          <RankCell n={row.rank} />
        )}
      </td>
      <td className="name">
        {/* 2026-10-23 张老师要求：排行表人名新标签页打开，不破坏榜单浏览位置。
            2026-12-11 张老师定：外国选手不显示头像（头像槽位随行留空） */}
        <RankingName
          id={row.id}
          name={row.chineseName}
          englishName={row.englishName}
          sex={row.sex}
          avatar={guest ? "" : row.avatar}
          act={row.act}
          actTip={row.actTip}
        />
      </td>
      <td className="miltitle">
        <TitleBadge title={row.title} classic={row.classic} link />
      </td>
      {cols.map((c) => (
        <ScoreCell key={c.by} row={row} col={c} current={c.by === by} />
      ))}
      {(showDelta || deltaCol) && (
        <td className="delta">
          {showDelta &&
            !guest &&
            (delta === null || delta === undefined ? (
              <span className="new" title={t("新上榜，暂未超越进榜名次")}>
                {/* 2026-11-04 张老师要求：显示「新」时前面也带上行箭头（新=未来可提升的起点） */}
                <DeltaArrow dir="up" />
                {t("新")}
              </span>
            ) : delta === 0 ? (
              <span className="flat" title={t("与30天前持平")}>→</span>
            ) : delta > 0 ? (
              <span className="up" title={t("比30天前进步{n}位", { n: delta })}>
                <DeltaArrow dir="up" />
                {delta}
              </span>
            ) : (
              <span className="down" title={t("比30天前下降{n}位", { n: -delta })}>
                <DeltaArrow dir="down" />
                {-delta}
              </span>
            ))}
        </td>
      )}
    </tr>
  );
}

/** 表头（列头点击切换排序列）。
 *  showAct（2026-11-10）：活跃列仅地区内页显示 */
export function RankingHead({
  by,
  base,
  params,
  showDelta,
  deltaCol,
  showAct = false,
}: {
  by: RankingBy;
  /** 列头排序链接的 base 与固定参数（view/nf、area 等） */
  base: string;
  params: Record<string, string | number | undefined>;
  showDelta: boolean;
  /** 升降列占位（同 RankingRowLine.deltaCol）：占位时表头文字 visibility:hidden 保宽 */
  deltaCol?: boolean;
  /** 活跃列显隐（2026-11-10 地区内页专属）：默认隐藏 */
  showAct?: boolean;
}) {
  const t = useT();
  const locale = useLocale();
  const cols = showAct ? RANKING_COLS : RANKING_COLS.filter((c) => c.by !== "act");
  // 表头级别名（2026-12-09 张老师定：所有级别名统一用 Beg、Int、Exp）：时间列 = 级别名，
  // 英文站用短名 LEVEL_SHORT（Beg/Int/Exp/Total），中文站仍显示 c.label（初级/中级/高级/总计）；
  // 3BV/s 与「活跃」非级别名，原样。label 字段保持中文——它同时是「是否时间列」的判定依据
  const headerLabel = (c: (typeof RANKING_COLS)[number]): string =>
    c.by === "act"
      ? t(c.label) // 「活跃」走词典通用值 Active（雷达标题专用值已拆到「活跃⟦雷达标题⟧」键，2026-12-09）
      : c.label === "3BV/s"
        ? c.label
        : locale === "en" ? LEVEL_SHORT[c.by.slice(0, 3) as Level] : c.label;
  const levelTitle = (c: (typeof RANKING_COLS)[number]): string =>
    c.by === "act" ? t("活跃值") : c.label === "3BV/s" ? "3BV/s" : locale === "en" ? LEVEL_SHORT[c.by.slice(0, 3) as Level] : c.label + t("时间");
  return (
    <thead>
      <tr>
        <th>{t("排名")}</th>
        <th className="name">{t("姓名")}</th>
        <th>
          <SystemText />
        </th>
        {cols.map((c) => (
          <th key={c.by}>
            {/* prefetch={false}：同 RankingNav——预取 flight 竞态污染软导航 <title> */}
            <Link
              href={buildUrl(base, {
                ...params,
                by: c.by === "sum_time" ? undefined : c.by,
                page: undefined,
              })}
              prefetch={false}
              className={c.by === by ? `current${c.by === "act" ? " act_cur" : ""}` : ""}
              title={locale === "en" ? `Sort by ${headerLabel(c)}` : `按${levelTitle(c)}排列`}
            >
              {headerLabel(c)}
            </Link>
          </th>
        ))}
        {(showDelta || deltaCol) && (
          <th className={showDelta ? undefined : "delta_pad"}>{t("升降")}</th>
        )}
      </tr>
    </thead>
  );
}

/** 空数据占位行（须包在 tbody 内） */
export function RankingEmpty({ showDelta, deltaCol, showAct = false }: { showDelta: boolean; deltaCol?: boolean; showAct?: boolean }) {
  const t = useT();
  return (
    <tr>
      {/* 基准 11 列（排名/姓名/军衔/8 成绩列）+ 升降 +活跃（2026-11-10 地区内页专属） */}
      <td colSpan={(showDelta || deltaCol ? 1 : 0) + (showAct ? 1 : 0) + 11} style={{ textAlign: "center" }}>
        {t("暂无数据")}</td>
    </tr>
  );
}

/** 便利导出：全部合法排序列（供 API 校验参数用） */
export const ALL_RANKING_BYS = RANKING_BYS;
