// 首页头条板块（2026-12-12 四类新口径；12-11 张老师定「TOP 成绩先下掉，想清楚了再加」，
// 原①TOP20 成绩 video 行渲染随 queries.ts 一并移除，完整实现在 d4a7d6ab 历史）：固定 9 席精选。
// 候选与排序口径见 queries.ts「首页头条板块」段（①TOP200 新纪录 ②BV 界限 ③比赛第 1 名
// ④SUB 大关，TOP 质量系数 ÷ 动态天数^1.2）。
// 行渲染：news 行与新闻流完全同款（NewsCellView，BV 极值/SUB 标签/概率气泡全保留）；
// ③tour 行「刷新了？？？的赛事记录 YYY」（张老师文案口径，？？？=比赛简称带链接）。
// news 行不参与 24h 合并计数（recordTimes24h 恒 0）；
// 标题尾问号 = 热门录像同款 star_help + data-tip 规则气泡（朝下弹出、允许多行）。

import Link from "next/link";
import type { HeadlineRow } from "@/lib/queries";
import { NewsCellView } from "./NewsCellView";
import { AvatarCell } from "./Cells";
import { FitBadge } from "./FitBadge";
import { RelTime } from "./RelTime";
import { getI18n } from "@/lib/i18n/server";
import { localizedText } from "@/lib/i18n/core";
import { TIME_YEAR, isRecent } from "@/lib/format";
import { fmtTourScore } from "@/lib/tour-metric";

export async function HeadlinesBoard({
  items,
  metas,
}: {
  items: HeadlineRow[];
  /** 行军衔/旧称号（服务端评定：news 行按新闻流口径、tour 行带 getTourRanking 值） */
  metas: { title: string; classic: { name: string; color: string } | null }[];
}) {
  const { t, locale } = await getI18n();
  if (!items.length) return null;
  const tourLink = (id: number, alias: string) => `/tournaments/${alias || id}`;
  return (
    <div id="headlines" className="box">
      <h2>
        {t("头条")}
        <span
          className="star_help"
          data-tip={t(
            "从首页新闻与比赛中精选四类成绩：①各级别时间 / 3BV/s / STNB 进入全站 TOP200 的新纪录；②各级别刷新全站 3BV 最大或最小界限的录像；③各比赛的最佳比赛记录（第 1 名）；④刷出 SUB 标签（SUB100~SUB30）的高级时间纪录。同人同级别只留综合分最高的一条，同比赛只留最好成绩一条，按“TOP质量系数（1.4 − 0.2·lg(TOP排名)，限 0.7~1.4）÷ 动态天数^1.2”排序取前 9 条：质量越高，停留时间越长。"
          )}
        >
          <svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <circle cx="10" cy="10" r="8.4" />
            <path d="M7.6 8a2.5 2.5 0 1 1 3.4 2.33c-.7.28-1 .77-1 1.47v.3" strokeLinecap="round" />
            <circle cx="10" cy="14.6" r="0.9" fill="currentColor" stroke="none" />
          </svg>
        </span>
      </h2>
      <table cellPadding={0} cellSpacing={0} className="table">
        <tbody>
          {items.map((row, i) => {
            const meta = metas[i] ?? { title: "", classic: null };
            if (row.kind === "news") {
              return (
                <NewsCellView key={`n${row.news.id}`} news={row.news} title={meta.title} classic={meta.classic} rank={i + 1} />
              );
            }
            const tour = row.tour;
            const ct = tour.createTime;
            const link = tourLink(tour.comp.id, tour.comp.alias);
            return (
              <tr key={`t${tour.comp.id}`}>
                <td>
                  <span className="hl_rank">{i + 1}</span>
                  <AvatarCell id={tour.player.uid} name={tour.player.name} englishName={tour.player.englishName} sex={tour.player.sex} className="author" gender="small" link />
                  <FitBadge title={meta.title} classic={meta.classic} link hideName={locale === "en"} />
                  {/* ③行文案（张老师 2026-12-12 定）：「XXX 刷新了？？？的赛事记录 YYY」
                      ？？？=比赛简称带链接（title 全称）；YYY=比赛总分按计分项格式化，同样可点 */}
                  {t("刷新了")}
                  <Link href={link} target="_blank" prefetch={false} className="score news_article news_finish_comp" title={localizedText(locale, tour.comp.name, tour.comp.nameEn)}>
                    {localizedText(locale, tour.comp.shortName, tour.comp.shortNameEn)}
                  </Link>
                  {t("的赛事记录")}{" "}
                  <Link href={link} target="_blank" prefetch={false} className="score record_score">
                    {fmtTourScore(tour.metric, tour.score)}
                  </Link>
                </td>
                <td className={"time " + (isRecent(ct) ? "time--recent" : "time--old")}>
                  <RelTime time={ct} max={TIME_YEAR} format="Y-n-j" />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
