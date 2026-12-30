// 动态单元格（展示部分，客户端可用）——军衔称号由服务端预算好以 title 传入
// 移植 views/news/_cell、_newbie、_person_record
// 2026-09-24 新增类型渲染：上传录像 VIDEO / 加入扫雷网 JOIN / 更换头像 AVATAR / 论坛文章 ARTICLE / 评论 COMMENT
// 2026-10-15 破纪录动态按行自适应：显示宽度不够放下一行时隐藏尾部段避免换行（张老师要求）
// 2026-10-16 破纪录动态改版（张老师定）：新成绩提到箭头前（金粗可点不变），箭头后改放绝对提升值（方案 B）

"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { LEVEL_NAMES, LEVEL_SHORT, NEWS_TYPE, ORDER_NAMES, TITLES, TITLE_CLASSES, TITLE_CLASS_COLORS, TITLE_THRESHOLDS, type Level, type VideoLevel } from "@/lib/config";
import { score3bvs, scoreTime, TIME_YEAR, isRecent } from "@/lib/format";
import { RelTime } from "./RelTime";
import type { NewsItem } from "@/lib/queries";
import { AvatarCell, TitleBadge } from "./Cells";
import { FitBadge } from "./FitBadge";
import { DeltaArrow } from "./RankingRows";
import { fmtTourScore } from "@/lib/tour-metric";
import { useT as useTR, useLocale } from "./LocaleProvider";
import { localizedText } from "@/lib/i18n/core";
import { subMilestone } from "@/lib/sub-milestone";
import { rareProbability } from "@/lib/bbv-probability";

/** 级别→样式类（同 VideoRare/排行榜单一口径）：BV 极值行 hover 级别变色用 */
const LEVEL_CLS: Record<VideoLevel, string> = { beg: "lv_beg", int: "lv_int", exp: "lv_exp" };

function formatScore(order: string, value: number): string {
  return order === "time" ? scoreTime(value) : score3bvs(value);
}

/** 提升值（2026-10-16 破纪录动态改版，张老师定）：|新-旧| 绝对量，正负号由箭头方向表达
    （五轮：去括号去+-，值前放小三角箭头）；时间与 3BV/s 均 3 位小数（2026-11-05 与全站 scoreTime 升级口径同步） */
function formatDelta(order: string, oldScore: number, newScore: number): string {
  const dv = Math.abs(newScore - oldScore);
  return (dv / 1000).toFixed(3);
}

/** SUB 大关标签颜色 = 该秒数对应军衔档的文字色（SUB40→元帅金、SUB50→少将亮橙、SUB60→少校暗橙…）。
    从 TITLE_THRESHOLDS 找第一个 ≥ 大关值的军衔，经 TITLE_CLASSES → TITLE_CLASS_COLORS 取色
    （与军衔体系单一数据源，改阈值/配色自动跟走）。
    注意与 assess.ts title() 同口径：总司令不占阈值档位，thresholds[i] 对应 TITLES[i + 1]
    （2026-10-28 修 off-by-one：原 TITLES[i] 错取高一档军衔色，SUB80 少尉绿 → 应为上士灰） */
function subGateColor(gateSec: number): string {
  const i = TITLE_THRESHOLDS.findIndex((t) => t >= gateSec * 1000);
  const title = i >= 0 ? TITLES[i + 1] : TITLES[TITLES.length - 1];
  return TITLE_CLASS_COLORS[TITLE_CLASSES[title] ?? ""] ?? "#b1b1a4";
}

/** 英文序数词后缀（首页同人合并气泡用）：1st / 2nd / 3rd / 4th …，11~13 恒 th */
function ordinalEn(n: number): string {
  const r10 = n % 100;
  if (r10 >= 11 && r10 <= 13) return `${n}th`;
  return `${n}${(["th", "st", "nd", "rd"] as const)[n % 10] ?? "th"}`;
}

export function NewsCellView({ news, title, classic, rank, topTag, stagedFit }: { news: NewsItem; title: string; classic?: { name: string; color: string } | null; rank?: number; /** 单项 TOP10 金标（2026-12-23 张老师需求）：仅头条板块由查询层算好传入，新闻流不传不显示（2026-12-24 张老师定：只撤新闻流，头条保留）；nf=true=NF 盘按 NF 榜名次，气泡文案带 NF 前缀（2026-12-25 张老师需求） */ topTag?: { rank: number; metric: "time" | "3bvs" | "stnb"; nf?: boolean }; /** 分级窄宽降级（2026-12-30 张老师定，仅头条传）：先藏进步幅度，不够再依次藏 SUB、TOP 标签；不传保持新闻流原「提升值+SUB 整段一起藏」逻辑 */ stagedFit?: boolean }) {
                                                                                                                                             const tr = useTR();
  const locale = useLocale();
  const d = news.details as {
    lv?: string;
    od?: string;
    or?: number;
    cr?: number;
    tm?: number;
    bv?: number;
    t?: string;
    kind?: string;
    /** 评论动态的目标内容 id（2026-10-15 写入点起有；同步存量行无——渲染退避只跳文章） */
    cid?: number;
    /** 录像评论动态：NF 快照（1=NF；2026-10-22 写入点起有）。
     *  纪录动态（type=20）复用该键：nf=1=NF 独立纪录行（2026-12-25 起写入），
     *  渲染「刷新了NF高级3BVS纪录」（纪录名前 NF 前缀） */
    nf?: number;
    /** 纪录动态同盘双破标记（2026-12-25 张老师需求）：本行是 flag 纪录行，但同盘同项
     *  也刷新了 NF 纪录——不重复发 NF 行，成绩后加金色 NF 下标 */
    nfm?: number;
    /** 录像评论动态：楼主名快照（2026-10-22 写入点起有） */
    vn?: string;
    /** STNB 纪录新闻（type=60）：写入时刻的全站名次（严格更优数+1，lib/stnbnews.ts 快照） */
    top?: number;
    /** STNB 未舍入精确原值（cr 新成绩 / or 旧成绩；queries.getNews / stnbnews 注入，2026-12-29 3 位小数口径） */
    crx?: number;
    orx?: number;
  };
  // BV 收集动态（type=57，2026-11-19）：kind=first 首收（绿✓下标）/ kind=pb 破本BV最好成绩
  const isBv = news.type === NEWS_TYPE.BV_RECORD;
  const bvFirst = isBv && d.kind === "first";
  const authorCells = news.author && (
    <>
      {/* 头条行首金色编号（2026-12-12 张老师定）：1-8 综合分名次，仅头条板块传 rank */}
      {rank !== undefined && <span className="hl_rank">{rank}</span>}
      <AvatarCell id={news.author.id} name={news.author.chineseName} englishName={news.author.englishName} sex={news.author.sex} className="author" gender="small" link />
      {/* 英文版动态里隐藏军衔名（2026-12-10 张老师定）：只留盾形徽章，hover 气泡仍出全称；
          中文站不传 hideName，形态不变 */}
      <FitBadge title={title} classic={classic} link hideName={locale === "en"} />
    </>
  );
  // 关注/取关动态（2026-11-18）：被关注人（news.reference）批量带出为 news.followee，
  // 渲染「关注了/取关了 XX」；followee 缺失（脏数据防御）按 reference 直链兜底
  const isFollowType = news.type === NEWS_TYPE.FOLLOW || news.type === NEWS_TYPE.UNFOLLOW;
  const followee = news.followee;
  // SUB 大关（null = 本条不显示标签）：刷新纪录才判（首创行 or=0 旧成绩为大关外，天然 null）
  const subGate = subMilestone(d.od, d.lv, d.or ?? 0, d.cr ?? 0);

  // 破纪录行按行自适应（2026-10-15）：离屏克隆整格内容量单行宽度，放不下则隐藏箭头+提升值。
  // 克隆用 absolute+nowrap，不参与表格布局（table-layout:auto 改真节点会牵动整表列宽抖动）；
  // 行宽变化（窗口缩放/翻页换列宽）由 ResizeObserver 兜底重测。
  // 头条分级降级（2026-12-30 张老师定，stagedFit）：完整放不下 → 先只藏进步幅度（保留 SUB/TOP 标签）→
  // 仍放不下再藏 SUB 标签 → 最后才藏 TOP 标签。解决原「record_extra 整段一起藏」把本放得下的
  // SUB 标签一并误藏、行尾留一大片空白的问题。
  const cellRef = useRef<HTMLTableCellElement>(null);
  const extraRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const cell = cellRef.current;
    if (!cell) return;
    if (!stagedFit && !extraRef.current) return;

    const evaluate = () => {
      const ghost = document.createElement("span");
      ghost.style.position = "absolute";
      ghost.style.visibility = "hidden";
      ghost.style.whiteSpace = "nowrap";
      for (const node of Array.from(cell.childNodes)) ghost.appendChild(node.cloneNode(true));

      if (stagedFit) {
        const extra = cell.querySelector<HTMLElement>(".record_extra");
        const delta = cell.querySelector<HTMLElement>(".delta");
        const sub = cell.querySelector<HTMLElement>(".sub_tag");
        const top = cell.querySelector<HTMLElement>(".topn_tag");
        for (const el of [extra, delta, sub, top]) if (el) el.style.display = "";

        // 克隆会带上隐藏时的 inline display:none，量宽前全部恢复完整态
        const gExtra = ghost.querySelector<HTMLElement>(".record_extra");
        const gDelta = ghost.querySelector<HTMLElement>(".delta");
        const gSub = ghost.querySelector<HTMLElement>(".sub_tag");
        const gTop = ghost.querySelector<HTMLElement>(".topn_tag");
        for (const el of [gExtra, gDelta, gSub, gTop]) if (el) el.style.display = "";

        cell.appendChild(ghost);
        const cs = getComputedStyle(cell);
        const avail = cell.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
        const fits = () => ghost.offsetWidth <= avail + 1;
        let hideDelta = false;
        let hideSub = false;
        let hideTop = false;
        if (!fits()) {
          hideDelta = true;
          if (gDelta) gDelta.style.display = "none";
          if (!fits()) {
            hideSub = true;
            if (gSub) gSub.style.display = "none";
            if (!fits()) {
              hideTop = true;
              if (gTop) gTop.style.display = "none";
            }
          }
        }
        ghost.remove();
        if (delta) delta.style.display = hideDelta ? "none" : "";
        if (sub) sub.style.display = hideSub ? "none" : "";
        if (top) top.style.display = hideTop ? "none" : "";
        return;
      }

      // 始终按完整内容（含箭头+提升值）量宽：克隆会带上隐藏时的 inline display:none
      const ghostExtra = ghost.querySelector(".record_extra") as HTMLElement | null;
      if (ghostExtra) ghostExtra.style.display = "";
      cell.appendChild(ghost);
      const cs = getComputedStyle(cell);
      const avail = cell.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const overflow = ghost.offsetWidth > avail + 1;
      ghost.remove();
      const extra = extraRef.current;
      if (extra) extra.style.display = overflow ? "none" : "";
    };

    evaluate();
    // RO/fonts 回调 rAF 合帧（2026-12-11 性能修复）：FitBadge 的行级测量已于同日
    // 整体撤下（张老师定「不测量」），本 RO 不再有 FitBadge toggling 级联——
    // 合帧保留，防窗口缩放期连续克隆整格重测
    let raf = 0;
    const schedule = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        evaluate();
      });
    };
    const ro = new ResizeObserver(schedule);
    ro.observe(cell);
    // 字体晚到会改变文字宽度，加载完再校一次
    document.fonts?.ready.then(schedule);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      ro.disconnect();
      if (extraRef.current) extraRef.current.style.display = "";
      for (const sel of [".delta", ".sub_tag", ".topn_tag"]) {
        cell.querySelectorAll<HTMLElement>(sel).forEach((el) => {
          el.style.display = "";
        });
      }
    };
  }, [stagedFit]);

  // 合并行提升幅度（2026-12-29 张老师定）：xN（recordTimes24h>1）时取窗口内同项各条提升幅度之和
  // （服务端 recordDelta24h，score 域千分制原值），不再只显示最后一次的提升值
  const personDeltaText =
    news.recordTimes24h > 1 && typeof news.recordDelta24h === "number"
      ? (news.recordDelta24h / 1000).toFixed(3)
      : formatDelta(d.od ?? "time", d.or ?? 0, d.cr ?? 0);
  // STNB 3 位小数（2026-12-29 张老师定）：优先取未舍入精确值 crx/orx（非对 1 位值补零尾），
  // 旧缓存载荷未带 crx 时退化 cr/or 兜底仍显 3 位
  const stnbCr = typeof d.crx === "number" && d.crx > 0 ? d.crx : (d.cr ?? 0);
  const stnbOr = typeof d.orx === "number" && d.orx > 0 ? d.orx : (d.or ?? 0);

  return (
    <tr>
      <td ref={cellRef}>
        {news.type === NEWS_TYPE.NEWBIE && news.author && (
          <>
            {authorCells}
            <em>{tr("正式入伍，开始扫雷生涯！")}</em>
          </>
        )}
        {isBv && news.author && (
          <>
            {authorCells}
            {/* 文案（2026-11-19 四轮张老师定）：「刷新了中级 41 BV时间纪录 9.537」——
                3BV 数字嵌在级别名后、左右各一空格、亮灰加粗（.bv_num #b1b1a4），
                「中级 … BV时间纪录」整体 .record person 同样式（BV 大写，四轮回改）；
                成绩数字前保留空格（{" "} 显式补，JSX 换行空白剥离）；
                首收也是「刷新了」（首盘即该 BV 时间纪录） */}
            {tr("刷新了")}<span className="record person">
              {locale === "en" ? (LEVEL_SHORT[(d.lv ?? "sum") as Level] ?? d.lv) : (LEVEL_NAMES[(d.lv ?? "sum") as Level] ?? d.lv)}
              {" "}
              <b className="bv_num">{d.bv ?? ""}</b>
              {" "}
              {tr("BV时间纪录")}</span>
            {" "}
            {bvFirst ? (
              /* 首收：成绩后绿色 ✓ 下标（同录像列表本BV标记 .mk 绿色 #a6e22e 语言） */
              <Link href={`/video/${news.reference}`} target="_blank" prefetch={false} className="score record_score">
                {formatScore("time", d.cr!)}
                <i className="bv_check" aria-label={tr("首次收集本BV")}>✓</i>
              </Link>
            ) : (
              /* 破 PB：金色提升值，同首页破纪录动态形态（DeltaArrow 时间▼=更快）。
                  or 缺失（脏数据防御）按 0 兜底——delta 显示本盘成绩绝对值，箭头方向语义不变 */
              <Link href={`/video/${news.reference}`} target="_blank" prefetch={false} className="score record_score">
                {formatScore("time", d.cr!)}
              </Link>
            )}
            {!bvFirst && (
              <span className="record_extra">
                <span className="delta">
                  <DeltaArrow dir="down" />
                  {formatDelta("time", d.or ?? 0, d.cr ?? 0)}
                </span>
              </span>
            )}
          </>
        )}
        {news.type === NEWS_TYPE.PERSON_RECORD && news.author && (
          <>
            {authorCells}
            {news.bvExtreme ? (
              /* 头条 BV 极值形态（2026-12-12 张老师定）：因「级别全站 3BV 最大/最小录像」进头条的行
                  换渲染「刷新了 最大高级BV纪录 275」——最大/最小前缀 + 级别名 + BV纪录，
                  成绩位显示 BV 数字（同 record_score 亮灰粗体可点）；无提升值/SUB 标签 */
              <>
                {(d.or ?? 0) > 0 ? tr("刷新了") : tr("创造了")}
                <span className="record person">
                  {tr(news.bvExtreme === "max" ? "最大{lv}BV纪录" : "最小{lv}BV纪录", {
                    lv: locale === "en" ? (LEVEL_SHORT[(d.lv ?? "sum") as Level] ?? d.lv) : (LEVEL_NAMES[(d.lv ?? "sum") as Level] ?? d.lv),
                  })}
                </span>
                {" "}
                <Link href={`/video/${news.reference}`} target="_blank" prefetch={false} className={`score record_score bv_prob ${LEVEL_CLS[(d.lv ?? "exp") as VideoLevel] ?? ""}`}>
                  {news.bvValue}
                  {/* BV 下标（2026-12-12 张老师定）：同右侧稀有地图板块 .bv_unit 样式 */}
                  <span className="bv_unit">BV</span>
                  {/* hover 气泡：该 3BV 出现概率（2026-12-12 张老师定，与稀有地图板块一致）。
                      用 DOM 气泡（xn_tip 同款机制）而非 data-tip 伪元素——伪元素方案在本
                      环境渲染不出来（计算样式正常但不画），xn_tip 同 td 环境已验证可靠；
                      rareProbability 数据缺段返回 null 时兜底 "0" */}
                  <span className="bv_prob_tip">
                    {tr("出现概率：")}{rareProbability((d.lv ?? "exp") as VideoLevel, news.bvValue ?? 0) ?? "0"}%
                  </span>
                </Link>
              </>
            ) : (
              <>
                {(d.or ?? 0) > 0 ? tr("刷新了") : tr("创造了")}
                <span className="record person">
                  {/* NF 独立纪录行（details.nf=1，2026-12-25 张老师需求）：NF 紧跟级别名
                      「刷新了初级NF3BVS纪录」（2026-12-25 二轮张老师定：NF 移到级别名后）；
                      zh 无空格（初级NF），en 补空格（Exp NF） */}
                  {locale === "en"
                    ? (LEVEL_SHORT[(d.lv ?? "sum") as Level] ?? d.lv) + (d.nf === 1 ? " NF" : "")
                    : (LEVEL_NAMES[(d.lv ?? "sum") as Level] ?? d.lv) + (d.nf === 1 ? "NF" : "")}
                  {/* od 非法时按 3bvs 兜底显示（历史脏数据防御） */}
                  {/* en 级别名后一空格 + Time / 3BV/s（张老师 2026-12-09 定：无 Record 字样） */}
                  {locale === "en" ? " " : ""}
                  {tr((d.od ?? "") === "time" ? "时间纪录" : "3BVS纪录")}
                </span>
                {/* 新成绩配色（2026-10-16 四轮张老师试色）：亮灰 #b1b1a4 加粗（record_score），
                    提升值金 #fdc61a——颜色对调试验轮；「创造了」首创行同亮灰保持一致。
                    首创行此前 2026-10-14 曾定金色，如要回退只改本注释与 CSS 即可 */}
                {(d.or ?? 0) > 0 ? (
                  <>
                    {/* 2026-10-16 张老师定：新成绩在前可点，后跟绝对提升值
                        （formatDelta：时间负=更快、3BV/s +=更高；三轮已去箭头） */}
                    <Link href={`/video/${news.reference}`} target="_blank" prefetch={false} className="score record_score">
                      {formatScore(d.od ?? "time", d.cr!)}
                      {/* 同盘双破 NF 标（2026-12-25 张老师需求）：金色 NF 下标，
                          形态同录像列表 .nf 黄小字（.news_nf #fdc61d 11px） */}
                      {d.nfm === 1 && <span className="news_nf">NF</span>}
                    </Link>
                    {/* record_extra：宽度不够时整段隐藏（提升值），只留新成绩避免换行。
                        五轮张老师定：去括号去+-，值前放箭头小三角（时间▼=数值下降即更快、3BV/s ▲=更高），
                        颜色继承 .delta 金色，与排行页升降列同款箭头件 */}
                    <span className="record_extra" ref={extraRef}>
                      <span className="delta">
                        <DeltaArrow dir={(d.od ?? "time") === "time" ? "down" : "up"} />
                        {personDeltaText}
                      </span>
                      {/* SUB 大关标签（2026-10-16 张老师定；2026-10-25 SUB60 以下改 5s 一档）：
                          高级时间破纪录跨过整数大关时显示（≥60 每 10s、<60 每 5s 一档），
                          形态同首页论坛新帖 board_tag 徽章，字色 inline 按军衔档色传入；
                          置于 record_extra 内：新闻流窄屏与提升值一起收起；头条（stagedFit）分级降级，
                          先只藏提升值保留本标签 */}
                      {subGate && (
                        <span className="sub_tag" style={{ color: subGateColor(subGate) }}>
                          SUB {subGate}
                        </span>
                      )}
                    </span>
                  </>
                ) : (
                  <Link href={`/video/${news.reference}`} target="_blank" prefetch={false} className="score record_score">
                    {formatScore(d.od ?? "time", d.cr!)}
                    {/* 「创造了」首创行同样可能双破（首盘即 flag+NF 双纪录），NF 下标同步 */}
                    {d.nfm === 1 && <span className="news_nf">NF</span>}
                  </Link>
                )}
              </>
            )}
            {/* 首页同人合并徽标（2026-12-11 张老师定）：同一玩家同级别 24 小时内多次破纪录，
                首页只留最新一条、行尾绿色「xN」；hover 上方出标准带三角气泡「24小时内第N次」。
                放在 record_extra 之外——窄屏自适应隐藏提升值时徽标保留。
                recordTimes24h 仅首页口径带出（个人主页/关注流不合并，恒 0 不渲染） */}
            {news.recordTimes24h > 1 && (
              <span className="record_xn" aria-label={tr("24小时内第{n}次", { n: locale === "en" ? ordinalEn(news.recordTimes24h) : news.recordTimes24h })}>
                x{news.recordTimes24h}
                <span className="xn_tip" aria-hidden="true">
                  {tr("24小时内第{n}次", { n: locale === "en" ? ordinalEn(news.recordTimes24h) : news.recordTimes24h })}
                </span>
              </span>
            )}
            {/* 单项 TOP10 金标渲染已上提至所有类型分支之后（2026-12-24 判例：原放
                PERSON_RECORD 分支内，type=60 STNB 行走到不了，topTag 传入也不渲染）；
                ②BV 界限合成行查询层不带 top，天然无此标 */}
          </>
        )}
        {/* STNB 纪录新闻（type=60，2026-12-23 张老师需求）：个人 STNB 纪录且进该级别
            全站 TOP200（rating 页同源池，写入点 stnbnews.ts 定名次）才发——「额外」于
            时间/3BV/s 纪录动态，不参与同人合并（recordTimes24h 恒 0）。
            渲染同破纪录行形态：STNB 成绩与提升值均 3 位小数（未舍入精确值，2026-12-29 张老师定）、
            提升值 ▲（STNB 越高越强）。行尾金标=头条板块经 topTag prop 显示
            （快照 top 由 queries 层并入 row.top，≤10 才挂标）——快照不再在此
            自渲染（2026-12-24 张老师定：新闻流不出现任何 TOP 标签） */}
        {news.type === NEWS_TYPE.STNB_RECORD && news.author && (
          <>
            {authorCells}
            {(d.or ?? 0) > 0 ? tr("刷新了") : tr("创造了")}
            <span className="record person">
              {locale === "en" ? (LEVEL_SHORT[(d.lv ?? "sum") as Level] ?? d.lv) : (LEVEL_NAMES[(d.lv ?? "sum") as Level] ?? d.lv)}
              {locale === "en" ? " " : ""}
              {tr("STNB纪录")}
            </span>
            <Link href={`/video/${news.reference}`} target="_blank" prefetch={false} className="score record_score">
              {stnbCr.toFixed(3)}
            </Link>
            {(d.or ?? 0) > 0 && (
              <span className="record_extra" ref={extraRef}>
                <span className="delta">
                  <DeltaArrow dir="up" />
                  {Math.abs(stnbCr - stnbOr).toFixed(3)}
                </span>
              </span>
            )}
          </>
        )}
        {news.type === NEWS_TYPE.VIDEO && news.author && (
          <>
            {authorCells}
            {tr("上传了")}<span className="record person">
              {locale === "en" ? (LEVEL_SHORT[(d.lv ?? "sum") as Level] ?? d.lv) : (LEVEL_NAMES[(d.lv ?? "sum") as Level] ?? d.lv)}
              {locale === "en" ? " video" : tr("录像")}</span>
            <Link href={`/video/${news.reference}`} target="_blank" prefetch={false} className="score">
              {scoreTime(d.tm ?? 0)}
            </Link>
          </>
        )}
        {news.type === NEWS_TYPE.JOIN && news.author && (
          <>
            {authorCells}
            <em>{tr("加入扫雷网，成为雷界一员！")}</em>
          </>
        )}
        {news.type === NEWS_TYPE.AVATAR && news.author && (
          <>
            {authorCells}
            <em>{tr("更换了头像")}</em>
          </>
        )}
        {news.type === NEWS_TYPE.ARTICLE && news.author && (
          <>
            {authorCells}
            {tr("发表了")}<Link
              href={`/bbs/${news.reference}`}
              target="_blank" prefetch={false}
              className="score news_article"
              title={d.t ?? undefined}
            >
              《{d.t ?? tr("未命名")}》
            </Link>
          </>
        )}
        {news.type === NEWS_TYPE.COMMENT && news.author && (
          <>
            {authorCells}
            {d.kind === "bbs" ? (
              <>
                {tr("评论了文章")}{/* 2026-10-22 张老师要求：点击直达该条评论（不只跳文章）——
                    ?reply=<cid> 由详情页定位到楼层所在页 + 锚点滚动高亮；
                    存量无 cid 行不带参数，退回只跳文章 */}
                <Link
                  href={d.cid ? `/bbs/${news.reference}?reply=${d.cid}#reply-${d.cid}` : `/bbs/${news.reference}`}
                  target="_blank" prefetch={false}
                  className="score news_article"
                  title={d.t ?? undefined}
                >
                  《{d.t ?? tr("未命名")}》
                </Link>
              </>
            ) : (
              <>
                {/* 2026-10-22 张老师四轮：「录像」回到「评论了」后面
                    （评论了录像 迈克尔的高级40.44NF）；成绩色弃金（legacy .score 金是
                    破纪录行口径），改录像列表页三级灰度（beg #999994 / int #bbbbaf /
                    exp #ddddcf，同 .video_table td.score.lv_* 单一数据源 LEVEL_CLS 口径），
                    hover 保持全站绿；上标问题由 news_vscore 的 inline+baseline 解决（三轮） */}
                {/* 五轮（同日张老师反馈）：「录像」与楼主名之间补空隙——JSX 换行空白会被
                    剥离，需显式 {" "}（同 bbs 页 authorCells 与后续文字的分隔手法） */}
                {tr("评论了录像")}{" "}
                {d.lv || d.tm ? (
                  <>
                    {/* 语序（2026-12-10 02:12 张老师定）：zh＝[楼主名+的] [级别] [成绩]；
                        en＝[级别] [成绩] of [楼主名]——owner 段移到成绩后 */}
                    {(() => {
                      const ownerSeg = news.videoOwner ? (
                        <>
                          <AvatarCell
                            id={news.videoOwner.id}
                            name={news.videoOwner.chineseName}
                            englishName={news.videoOwner.englishName}
                            sex={news.videoOwner.sex}
                            className="author"
                            gender="small"
                            link
                          />
                          <FitBadge
                            title={news.videoOwner.titles?.m ?? ""}
                            classic={news.videoOwner.titles?.c ?? null}
                            link
                            hideName={locale === "en"}
                          />
                          {locale !== "en" && tr("的")}</>
                      ) : d.vn ? (
                        <span className="record person">{d.vn}{locale !== "en" && tr("的")}</span>
                      ) : null;
                      const scoreSeg = (
                        <>
                          <span className="record person">
                            {/* 级别名（2026-12-10 张老师定）：英文站用简称 Beg/Int/Exp（同本文件其余动态类型） */}
                            {locale === "en" ? (LEVEL_SHORT[(d.lv ?? "") as Level] ?? d.lv) : (LEVEL_NAMES[(d.lv ?? "") as Level] ?? d.lv)}
                          </span>
                          <Link
                            href={`/video/${news.reference}`}
                            target="_blank" prefetch={false}
                            className={`score news_vscore lv_${d.lv ?? ""}`}
                          >
                            {formatScore("time", d.tm ?? 0)}
                          </Link>
                          {d.nf ? <span className="news_nf">NF</span> : null}
                        </>
                      );
                      return locale === "en" ? (
                        <>
                          {scoreSeg}
                          {ownerSeg && <>{" of "}{ownerSeg}</>}
                        </>
                      ) : (
                        <>
                          {ownerSeg}
                          {scoreSeg}
                        </>
                      );
                    })()}
                  </>
                ) : null}
              </>
            )}
          </>
        )}
        {news.type === NEWS_TYPE.STAR && news.author && (
          <>
            {authorCells}
            <em className="news_star">{tr("当选了每日一星！")}</em>
          </>
        )}
        {/* 关注/取关动态（2026-11-18）：「关注了/取关了 + 被关注人」，仅「关注」筛选可见 */}
        {isFollowType && news.author && (
          <>
            {authorCells}
            {news.type === NEWS_TYPE.FOLLOW ? tr("关注了") : tr("取关了")}
            {followee ? (
              <>
                <AvatarCell
                  id={followee.id}
                  name={followee.chineseName}
                  englishName={followee.englishName}
                  sex={followee.sex}
                  className="author"
                  gender="small"
                  link
                />
                <FitBadge title={followee.title ?? ""} classic={followee.classic ?? null} link hideName={locale === "en"} />
              </>
            ) : (
              <Link href={`/user/${news.reference}`} target="_blank" prefetch={false} className="score news_article">
                #{news.reference}
              </Link>
            )}
          </>
        )}
        {/* 报名参赛动态（type=58，2026-11-19 张老师需求）：「报名参加了 FFFFF」——
            FFFFF=比赛全称可点跳详情页；个人主页「动态」+关注流可见。
            2026-11-22 20:04 张老师定：全称同完赛简称压回正文观感（news_finish_comp） */}
        {news.type === NEWS_TYPE.TOUR_JOIN && news.author && (
          <>
            {authorCells}{tr("报名参加了")}{news.tour ? (
              <Link
                href={`/tournaments/${news.tour.alias || news.reference}`}
                target="_blank"
                prefetch={false}
                className="score news_article news_finish_comp"
                title={news.tour.name}
              >
                {localizedText(locale, news.tour.name, news.tour.nameEn)}
              </Link>
            ) : (
              <Link href={`/tournaments/${news.reference}`} target="_blank" prefetch={false} className="score news_article news_finish_comp">
                #{news.reference}
              </Link>
            )}
          </>
        )}
        {/* 窗口赛完赛动态（type=59，2026-11-22 张老师五轮定稿）：「已完赛{简称}！最终成绩为 xxx」——
            xxx=个人窗口内比赛总分（score 域），按比赛计分项格式化（fmtTourScore）；
            简称可点跳详情页（title 带全称）；无有效成绩时不带成绩段。
            个人主页「动态」+关注流+首页新闻流可见（2026-11-22 进 NEWS_HOME_TYPES） */}
        {news.type === NEWS_TYPE.TOUR_FINISH && news.author && (
          <>
            {authorCells}
            {tr("已完赛")}{news.tour ? (
              <Link
                href={`/tournaments/${news.tour.alias || news.reference}`}
                target="_blank"
                prefetch={false}
                className="score news_article news_finish_comp"
                title={news.tour.name}
              >
                {localizedText(locale, news.tour.shortName, news.tour.shortNameEn)}
              </Link>
            ) : null}
            {tr("！")}{/* en 词典「！」→ 空格：句式 has finished X with result N（08:48 张老师定） */}
            {typeof news.details.score === "number" && news.tour ? (
              <>
                {tr("最终成绩为")}<b className="news_finish_score">{news.tour.digit ? String(Math.round(news.details.score)) : fmtTourScore(news.tour.metric, news.details.score)}</b>
              </>
            ) : null}
          </>
        )}
        {/* 晋升动态（type=53）已于 2026-10-17 张老师要求整体下线（存量已删、不再产生）；
            渲染块移除——details 的 ti/cond 字段随存量行一并消失 */}
        {/* 单项 TOP10 金标（2026-12-23 张老师需求）：Time/3BV/s/STNB 单项进全站前 10 的
            头条行尾金色「TOPN」徽标，hover 上方 DOM 气泡「全站X级XXXX第N位」
            （xn_tip 同款——data-tip 伪元素在 td 环境计算样式正常但不画，2026-12-12 判例）。
            2026-12-25 张老师需求：NF 盘（noflag=1）名次按 NF 榜算，气泡文案带 NF 标
            「全站高级NF3BV/s第N位」（二轮张老师定：NF 紧跟级别名，与纪录行前缀同序）。
            2026-12-24 张老师定「新闻流不出现任何 TOP 标签，头条保留」：topTag 仅头条板块
            由查询层算好传入（PERSON_RECORD 行=本行单项名次；type=60 STNB 行=快照名次
            queries 层并入 row.top，≤10 才挂标），新闻流不传不显示；快照不再自渲染。
            渲染放在类型分支之外统一处理——只挂 record 系行，BV 界限合成行/其他类型
            查询层不带 top 天然无标 */}
        {topTag && (
          <span className="topn_tag">
            TOP {topTag.rank}
            <span className="topn_tag_tip" aria-hidden="true">
              {/* NF 盘金标（2026-12-25 张老师需求）：名次按 NF 榜算，NF 紧跟级别名
                  「全站高级NF3BV/s第N位」；普通盘保持「全站高级3BV/s第N位」 */}
              {tr(topTag.nf ? "全站{lv}NF{metric}第{n}位" : "全站{lv}{metric}第{n}位", {
                lv: tr(LEVEL_NAMES[(d.lv ?? "exp") as VideoLevel] ?? d.lv ?? ""),
                // metric 名随语言：zh「时间」en「Time」；3BV/s、STNB 中英同形
                metric: topTag.metric === "time" ? (locale === "en" ? "Time" : "时间") : topTag.metric === "3bvs" ? "3BV/s" : "STNB",
                n: locale === "en" ? ordinalEn(topTag.rank) : topTag.rank,
              })}
            </span>
          </span>
        )}
        {![0, 10, 20, 21, 22, 30, 40, 50, 51, 52, 54, 55, 56, 57, 58, 59, 60].includes(news.type) && (
          <em>{JSON.stringify(news.details)}</em>
        )}
      </td>
      <td className={"time " + (isRecent(news.createTime) ? "time--recent" : "time--old")}>
        <RelTime time={news.createTime} max={TIME_YEAR} format="Y-n-j" />
      </td>
    </tr>
  );
}
