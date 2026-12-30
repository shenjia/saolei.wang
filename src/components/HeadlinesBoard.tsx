// 首页头条板块（2026-12-12 四类新口径 + 全部/晋升/比赛筛选器；12-11 张老师定「TOP 成绩先下掉，
// 想清楚了再加」，原①TOP20 成绩 video 行渲染随 queries.ts 一并移除，完整实现在 d4a7d6ab 历史）：
// 固定 9 席精选，候选统一动态排序竞争席位（张老师定：不做固定席位混排）。
// 筛选器二轮口径（12-12 张老师指正「比赛档恒空」）：全部=统一动态排序 9 席；晋升=查询层
// subRows 独立列表（12-12 五轮张老师定「晋升档重新拉取 9 条、同一算法排序」——带 SUB 大关
// 标签的 news 候选独立成池按同一综合分重排前 9、独立编号，见 queries.ts getHomeHeadlines
// 的 subPool/subRows，非全部档 9 席的子集过滤）；比赛=独立列表（③记录刷新/⑤启动报名/
// ⑥结束行按动态时刻倒序前 9，见 queries.ts getHomeHeadlines.compRows——比赛行按衰减
// 必然掉出统一池，共享池下比赛档恒空）。
// tabs 布局二轮（同日指正）：标题+tabs 同排（全站 .news_head 形态，同首页新闻板块），
// 底线只随 tabs 内容宽——不再独立成行撑满。
// 行渲染：news 行与新闻流完全同款（NewsCellView，BV 极值/SUB 标签/概率气泡全保留）；
// ②BV 界限行（2026-12-13 独立 video 路的合成动态行）复用同一 NewsCellView 的 BV 极值形态；
// ③tour 行「刷新了？？？的赛事纪录 YYY」（？？？=比赛简称带链接，YYY=玩家总分）；
// ⑤start 行（2026-12-15 张老师口径）：未开赛=「{全称} 将于x天后开始（x人已报名）」，
//        比赛当日未到开赛时刻=「将于今天H:i开始」；已开赛=「{全称} 开始了！（x人已完赛）」；
//        人数为 0 时括号整段不显示；行时刻：未开赛=比赛日当天 00:00、已开赛=开赛时刻；
// ⑥end 行「{比赛全称} 已结束！冠军：XXX」（四轮张老师口径：去「比赛」开头/去完赛人数/金色）；
//        英文版五轮改「XXX won yyy」（玩家名在前，yyy=比赛全名）。
// news 行不参与 24h 合并计数（recordTimes24h 恒 0）；
// 标题尾问号 = 热门录像同款 star_help + data-tip 规则气泡（朝下弹出、允许多行）。

import Link from "next/link";
import type { ReactNode } from "react";
import type { HeadlineRow } from "@/lib/queries";
import { NewsCellView } from "./NewsCellView";
import { AvatarCell } from "./Cells";
import { FitBadge } from "./FitBadge";
import { RelTime } from "./RelTime";
import { getI18n } from "@/lib/i18n/server";
import { localizedText } from "@/lib/i18n/core";
import { TIME_YEAR, isRecent } from "@/lib/format";
import { fmtTourScore } from "@/lib/tour-metric";
import { HeadlinesTabs } from "./HeadlinesTabs";
import { HeadlineWhen } from "./HeadlineWhen";

type HeadlineTourKindRow = Extract<HeadlineRow, { kind: "tour" | "tourStart" | "tourEnd" }>;

export async function HeadlinesBoard({
  items,
  metas,
  subItems,
  subMetas,
  compItems,
  compMetas,
}: {
  /** 全部档：统一动态排序 9 席 */
  items: HeadlineRow[];
  metas: { title: string; classic: { name: string; color: string } | null }[];
  /** 晋升档独立列表（SUB 候选同算法重排前 9，queries.ts subRows 直出） */
  subItems: HeadlineRow[];
  subMetas: { title: string; classic: { name: string; color: string } | null }[];
  /** 比赛档独立列表（③⑤⑥按动态时刻倒序前 9，queries.ts 直出） */
  compItems: HeadlineRow[];
  compMetas: { title: string; classic: { name: string; color: string } | null }[];
}) {
  const { t, locale } = await getI18n();
  if (!items.length && !subItems.length && !compItems.length) return null;
  const tourLink = (id: number, alias: string) => `/tournaments/${alias || id}`;
  // 「将于今天{hm}开始」用的开赛时刻 HH:MM（本地时区；纯函数不含 now，RSC 安全）
  const hmOf = (ts: number) => {
    const d = new Date(ts * 1000);
    const p = (n: number) => String(n).padStart(2, "0");
    return `${p(d.getHours())}:${p(d.getMinutes())}`;
  };
  type HeadlineMeta = { title: string; classic: { name: string; color: string } | null };
  const metaOf = (metas: HeadlineMeta[], i: number): HeadlineMeta => metas[i] ?? { title: "", classic: null };
  // ③⑤⑥比赛行节点（rank 由调用方按档独立编号：全部档=统一排序位次，比赛档=独立列表位次）
  const tourRowNode = (row: HeadlineTourKindRow, meta: { title: string; classic: { name: string; color: string } | null }, rank: number): ReactNode => {
    const tour = row.tour;
    const ct = tour.createTime;
    const link = tourLink(tour.comp.id, tour.comp.alias);
    const fullName = localizedText(locale, tour.comp.name, tour.comp.nameEn);
    const timeCell = (
      <td className={"time " + (isRecent(ct) ? "time--recent" : "time--old")}>
        <RelTime time={ct} max={TIME_YEAR} format="Y-n-j" />
      </td>
    );
    // ③行文案（张老师 2026-12-12 四轮定）：「XXX 刷新了？？？的赛事纪录 YYY」
    // ？？？=比赛简称带链接（title 全称）；YYY=该玩家比赛总分按计分项格式化，同样可点；
    // 「的赛事纪录」色 #939387（张老师指定）。
    // 七轮（张老师定）：中文版「的」单独深灰 #636359、左右加空格；EN 的 "'s" 必须紧贴
    // 简称不能拆，保持整段 's tournament record 原样；record 后补空格再接成绩（八轮定）
    if (row.kind === "tour") {
      return (
        <tr key={`t${tour.comp.id}-${rank}`}>
          <td>
            <span className="hl_rank">{rank}</span>
            <AvatarCell id={row.tour.player.uid} name={row.tour.player.name} englishName={row.tour.player.englishName} sex={row.tour.player.sex} className="author" gender="small" link />
            <FitBadge title={meta.title} classic={meta.classic} link hideName={locale === "en"} />
            {row.tour.tied ? t("追平了") : t("刷新了")}{" "}
            <Link href={link} target="_blank" prefetch={false} className="score news_article news_finish_comp" title={fullName}>
              {localizedText(locale, tour.comp.shortName, tour.comp.shortNameEn)}
            </Link>
            {locale === "en" ? (
              <>
                <span className="comp_record_word">{t("的赛事纪录")}</span>{" "}
              </>
            ) : (
              <>
                {" "}
                <span className="comp_record_of">{t("的")}</span>{" "}
                <span className="comp_record_word">{t("赛事纪录")}</span>{" "}
              </>
            )}
            <Link href={link} target="_blank" prefetch={false} className="score record_score">
              {row.tour.digit ? String(Math.round(row.tour.score)) : fmtTourScore(row.tour.metric, row.tour.score)}
            </Link>
          </td>
          {timeCell}
        </tr>
      );
    }
    // ⑤行（2026-12-15 张老师口径）：未开赛=「{全称} 将于x天后开始（x人已报名）」，
    // 比赛当日未到开赛时刻=「将于今天H:i开始」（days=0 时钟点由 startTime 本地取）；
    // 已开赛未结束=「{全称} 开始了！（x人已完赛）」。人数为 0 时括号整段不显示
    // （同比赛列表 TourBlock 口径）。行时刻（时间列）由 queries.ts 按「未开赛=比赛日
    // 当天 00:00 / 已开赛=开赛时刻」落好，这里照常走 RelTime。点击比赛全称到详情页。
    // 中文全称与文案间不加空格（按张老师示例「XXXX将于x天后开始」），英文站补空格。
    // 样式（同日张老师定）：全称与⑥结束行同款 .avatar_link（16px，news_finish_comp
    // 在头条区被压 14px 正文观感，字面偏小）；倒计时短语金色（同⑥「已结束！冠军：」
    // 的 .comp_ev_official，也同「开始了！」）；括号人数 #939387 站内正文灰。
    if (row.kind === "tourStart") {
      const st = row.tour;
      // 括号在组件里拼、词典键不带括号——zh 的 displayZh 会把结尾整段（…）当「语境键
      // 后缀」剥掉（CTX_SUFFIX_RE），键含括号会被吃成空串（2026-12-15 dev 实证）
      const lp = locale === "en" ? "(" : "（";
      const rp = locale === "en" ? ")" : "）";
      const pre = locale === "en" ? " " : "";
      const regSuffix = st.registrations > 0 ? `${pre}${lp}${t("{n}人已报名", { n: st.registrations })}${rp}` : "";
      const finSuffix = st.finishers > 0 ? `${pre}${lp}${t("{n}人已完赛", { n: st.finishers })}${rp}` : "";
      const hm = hmOf(st.startTime);
      const started = st.phase === "ongoing";
      // 倒计时：比赛当日（days=0）走「将于今天H:i开始」；n=1 中文同义「明天」
      //（英文版 "1 days" 复数不自然，同改 tomorrow）；n≥2 走「将于{n}天后开始」
      const when =
        st.days === 0
          ? t("将于今天{hm}开始", { hm })
          : st.days === 1
            ? t("将于明天开始")
            : t("将于{n}天后开始", { n: st.days });
      const paren = started ? finSuffix : regSuffix;
      return (
        <tr key={`s${tour.comp.id}-${rank}`}>
          <td>
            <span className="hl_rank">{rank}</span>
            <Link href={link} target="_blank" prefetch={false} className="avatar_link" title={fullName}>
              {fullName}
            </Link>
            {locale === "en" ? " " : ""}
            {/* 窄宽分级（2026-12-30 张老师定）：宽度不够折行时先藏具体时间（仅当天未开赛有钟点可藏，
                「将于今天20:00开始」→「将于今天开始」）；其余倒计时/已开赛文案无钟点原样显示 */}
            <HeadlineWhen
              full={started ? t("开始了！") : when}
              short={!started && st.days === 0 ? t("将于今天开始") : undefined}
            />
            {paren && <span className="comp_start_count">{paren}</span>}
          </td>
          {timeCell}
        </tr>
      );
    }
    // ⑥行（比赛结束，2026-12-12 张老师口径）：中文「{比赛全称} 已结束！冠军：XXX」
    // 四轮改版（张老师定）：去开头「比赛」二字；比赛全称与人名字体同款（.avatar_link）；
    // 去完赛人数（不上头条）；文案「已结束！冠军：」金色（同官方事件 .comp_ev_official）。
    // 英文版五轮定（张老师）：版式改「XXX won yyy」——玩家名在前，yyy=比赛全名
    if (locale === "en") {
      return (
        <tr key={`e${tour.comp.id}-${rank}`}>
          <td>
            <span className="hl_rank">{rank}</span>
            <AvatarCell id={row.tour.player.uid} name={row.tour.player.name} englishName={row.tour.player.englishName} sex={row.tour.player.sex} className="author" gender="small" link />
            <FitBadge title={meta.title} classic={meta.classic} link hideName />
            <b className="comp_ev_official">{t("赢得了")}</b>{" "}
            <Link href={link} target="_blank" prefetch={false} className="avatar_link" title={fullName}>
              {fullName}
            </Link>
          </td>
          {timeCell}
        </tr>
      );
    }
    return (
      <tr key={`e${tour.comp.id}-${rank}`}>
        <td>
          <span className="hl_rank">{rank}</span>
          <Link href={link} target="_blank" prefetch={false} className="avatar_link" title={fullName}>
            {fullName}
          </Link>{" "}
          <b className="comp_ev_official">{t("已结束！冠军：")}</b>
          <AvatarCell id={row.tour.player.uid} name={row.tour.player.name} englishName={row.tour.player.englishName} sex={row.tour.player.sex} className="author" gender="small" link />
          <FitBadge title={meta.title} classic={meta.classic} link />
        </td>
        {timeCell}
      </tr>
    );
  };
  // 全部档行集：统一动态排序位次编号
  // ② bv 行（2026-12-13 张老师定独立 video 路）是合成动态行，与 news 行共用 NewsCellView
  // 的 BV 极值形态（「刷新了 最小中级BV纪录 24」+ 概率气泡 + 英文版），key 用路内独立标识
  const allRows = items.map((row, i) =>
    row.kind === "news" || row.kind === "bv" ? (
      <NewsCellView
        key={row.kind === "bv" ? `b${row.bv.level}-${row.bv.extreme}-${row.bv.videoId}` : `n${row.news.id}`}
        news={row.kind === "bv" ? row.bv.news : row.news}
        title={metaOf(metas, i).title}
        classic={metaOf(metas, i).classic}
        rank={i + 1}
        topTag={row.kind === "news" ? row.top : undefined}
        stagedFit
      />
    ) : (
      tourRowNode(row, metaOf(metas, i), i + 1)
    )
  );
  // 晋升档行集（12-12 五轮张老师定）：查询层 subRows 独立重排前 9，独立编号 1..n——
  // 非全部档子集过滤，行节点独立渲染（同 news 行形态，SUB 标签/概率气泡全保留）
  const subRowNodes = subItems.map((row, i) => {
    const meta = metaOf(subMetas, i);
    return row.kind === "news" ? (
      <NewsCellView
        key={`s${row.news.id}`}
        news={row.news}
        title={meta.title}
        classic={meta.classic}
        rank={i + 1}
        topTag={row.top}
        stagedFit
      />
    ) : null;
  });
  // 比赛档行集：独立列表、独立编号（同一比赛行在两档各渲染一份，位次互不干扰）
  const compRows = compItems.map((row, i) => tourRowNode(row as HeadlineTourKindRow, metaOf(compMetas, i), i + 1));
  const title = (
    <h2>
      {t("头条")}
      <span
        className="star_help"
        data-tip={t(
          "从首页新闻与比赛中精选四类内容：①中级 / 高级时间、各级别 3BV/s 进入全站 TOP200（初级时间纪录不上头条）、NF 的中级 / 高级时间与各级别 3BV/s 进入 NF 榜 TOP50、STNB 进入全站 TOP50 的新纪录；②各级别刷新全站 3BV 最大或最小界限的录像；③比赛动态与最佳成绩：报名、开赛、结束（含冠军）以及各比赛最近三条第一名成绩刷新或追平；④刷出 SUB 标签（SUB100~SUB30）的高级时间纪录。同人同级别只留综合分最高的一条，同比赛只留最好成绩一条，按“TOP质量系数（1.4 − 0.2·lg(TOP排名)，限 0.7~1.4）÷ 动态天数^1.2”排序取前 9 条：质量越高，停留时间越长；带 TOP 金标的行另按名次加权（×(1+1/名次)），排名越高留得越久。"
        )}
      >
        <svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <circle cx="10" cy="10" r="8.4" />
          <path d="M7.6 8a2.5 2.5 0 1 1 3.4 2.33c-.7.28-1 .77-1 1.47v.3" strokeLinecap="round" />
          <circle cx="10" cy="14.6" r="0.9" fill="currentColor" stroke="none" />
        </svg>
      </span>
    </h2>
  );
  return (
    <div id="headlines" className="box">
      <HeadlinesTabs
        title={title}
        all={allRows}
        record={subRowNodes}
        comp={compRows}
        labels={{ all: t("全部"), record: t("晋升"), comp: t("比赛") }}
        empty={t("还没有记录。")}
      />
    </div>
  );
}
