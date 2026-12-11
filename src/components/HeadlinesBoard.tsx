// 首页头条板块（2026-12-12 四类新口径 + 全部/纪录/比赛筛选器；12-11 张老师定「TOP 成绩先下掉，
// 想清楚了再加」，原①TOP20 成绩 video 行渲染随 queries.ts 一并移除，完整实现在 d4a7d6ab 历史）：
// 固定 9 席精选，候选统一动态排序竞争席位（张老师定：不做固定席位混排）。
// 筛选器：全部/纪录/比赛三档（HeadlinesTabs 客户端显隐，默认「全部」，不落 cookie）——
// 纪录=news 行（①②④），比赛=③最佳记录刷新/⑤启动报名/⑥结束行。
// 行渲染：news 行与新闻流完全同款（NewsCellView，BV 极值/SUB 标签/概率气泡全保留）；
// ③tour 行「刷新了？？？的赛事记录 YYY」（？？？=比赛简称带链接，YYY=总分）；
// ⑤start 行「比赛 全称 报名进行中/正在举行」（张老师口径：点击比赛全称到详情页）；
// ⑥end 行「比赛 全称 已结束，第一名 XXX」（张老师口径：要说明第一名是谁）。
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

export async function HeadlinesBoard({
  items,
  metas,
}: {
  items: HeadlineRow[];
  /** 行军衔/旧称号（服务端评定：news 行按新闻流口径、③⑥行带 getTourRanking 值；⑤行无玩家主体） */
  metas: { title: string; classic: { name: string; color: string } | null }[];
}) {
  const { t, locale } = await getI18n();
  if (!items.length) return null;
  const tourLink = (id: number, alias: string) => `/tournaments/${alias || id}`;
  // 行节点 + 所属筛选档（news→纪录；③⑤⑥比赛行→比赛），排序即「全部」档动态排序结果
  const rows: { tab: "record" | "comp"; node: ReactNode }[] = items.map((row, i) => {
    const meta = metas[i] ?? { title: "", classic: null };
    if (row.kind === "news") {
      return {
        tab: "record" as const,
        node: (
          <NewsCellView key={`n${row.news.id}`} news={row.news} title={meta.title} classic={meta.classic} rank={i + 1} />
        ),
      };
    }
    const tour = row.tour;
    const ct = tour.createTime;
    const link = tourLink(tour.comp.id, tour.comp.alias);
    const fullName = localizedText(locale, tour.comp.name, tour.comp.nameEn);
    const timeCell = (
      <td className={"time " + (isRecent(ct) ? "time--recent" : "time--old")}>
        <RelTime time={ct} max={TIME_YEAR} format="Y-n-j" />
      </td>
    );
    // ③行文案（张老师 2026-12-12 定）：「XXX 刷新了？？？的赛事记录 YYY」
    // ？？？=比赛简称带链接（title 全称）；YYY=比赛总分按计分项格式化，同样可点
    if (row.kind === "tour") {
      return {
        tab: "comp" as const,
        node: (
          <tr key={`t${tour.comp.id}`}>
            <td>
              <span className="hl_rank">{i + 1}</span>
              <AvatarCell id={row.tour.player.uid} name={row.tour.player.name} englishName={row.tour.player.englishName} sex={row.tour.player.sex} className="author" gender="small" link />
              <FitBadge title={meta.title} classic={meta.classic} link hideName={locale === "en"} />
              {t("刷新了")}
              <Link href={link} target="_blank" prefetch={false} className="score news_article news_finish_comp" title={fullName}>
                {localizedText(locale, tour.comp.shortName, tour.comp.shortNameEn)}
              </Link>
              {t("的赛事记录")}{" "}
              <Link href={link} target="_blank" prefetch={false} className="score record_score">
                {fmtTourScore(row.tour.metric, row.tour.score)}
              </Link>
            </td>
            {timeCell}
          </tr>
        ),
      };
    }
    // ⑤行（比赛启动报名，2026-12-12 张老师比赛分类口径）：
    // 「比赛 全称 报名进行中/正在举行」——点击比赛全称到详情页；无玩家主体不渲染头像/称号
    if (row.kind === "tourStart") {
      return {
        tab: "comp" as const,
        node: (
          <tr key={`s${tour.comp.id}`}>
            <td>
              <span className="hl_rank">{i + 1}</span>
              {t("比赛（头条行）")}
              <Link href={link} target="_blank" prefetch={false} className="score news_article news_finish_comp" title={fullName}>
                {fullName}
              </Link>
              {row.tour.phase === "signup" ? t("报名进行中") : t("正在举行")}
            </td>
            {timeCell}
          </tr>
        ),
      };
    }
    // ⑥行（比赛结束，2026-12-12 张老师口径：要说明第一名是谁）：
    // 「比赛 全称 已结束，第一名 XXX」——XXX=第 1 名（头像+名字带主页链接）
    return {
      tab: "comp" as const,
      node: (
        <tr key={`e${tour.comp.id}`}>
          <td>
            <span className="hl_rank">{i + 1}</span>
            {t("比赛（头条行）")}
            <Link href={link} target="_blank" prefetch={false} className="score news_article news_finish_comp" title={fullName}>
              {fullName}
            </Link>
            {t("已结束，第一名")}
            <AvatarCell id={row.tour.player.uid} name={row.tour.player.name} englishName={row.tour.player.englishName} sex={row.tour.player.sex} className="author" gender="small" link />
            <FitBadge title={meta.title} classic={meta.classic} link hideName={locale === "en"} />
          </td>
          {timeCell}
        </tr>
      ),
    };
  });
  return (
    <div id="headlines" className="box">
      <h2>
        {t("头条")}
        <span
          className="star_help"
          data-tip={t(
            "筛选器可按「纪录 / 比赛」分档查看：纪录=各级别时间 / 3BV/s / STNB 进入全站 TOP200 的新纪录、刷新全站 3BV 最大或最小界限的录像、SUB 大关（SUB100~SUB30）高级时间纪录；比赛=比赛报名/进行中、比赛结束（含第 1 名）与各比赛最佳比赛记录刷新。全部档下所有符合头条标准的候选一起按“TOP质量系数（1.4 − 0.2·lg(TOP排名)，限 0.7~1.4）÷ 动态天数^1.2”排序取前 9 条：质量越高，停留时间越长。"
          )}
        >
          <svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <circle cx="10" cy="10" r="8.4" />
            <path d="M7.6 8a2.5 2.5 0 1 1 3.4 2.33c-.7.28-1 .77-1 1.47v.3" strokeLinecap="round" />
            <circle cx="10" cy="14.6" r="0.9" fill="currentColor" stroke="none" />
          </svg>
        </span>
      </h2>
      <HeadlinesTabs
        rows={rows}
        labels={{ all: t("全部"), record: t("纪录"), comp: t("比赛") }}
        empty={t("还没有记录。")}
      />
    </div>
  );
}
