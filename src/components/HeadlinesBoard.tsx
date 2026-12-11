// 首页头条板块（2026-12-12 五类新口径，张老师定）：新闻流之上的固定 9 席精选。
// 候选与排序口径见 queries.ts「首页头条板块」段（①TOP20 成绩 ②TOP200 新纪录 ③BV 界限
// ④比赛第 1 名 ⑤SUB 大关，TOP 质量系数 ÷ 动态天数^1.2）。
// 行渲染：news 行与新闻流完全同款（NewsCellView，BV 极值/SUB 标签/概率气泡全保留）；
// ①video 行新形态「创造了全站TOPN高级时间成绩 yyy.yyy」、④tour 行「刷新了？？？的赛事记录 YYY」
// （张老师文案口径，？？？=比赛简称带链接）。news 行不参与 24h 合并计数（recordTimes24h 恒 0）；
// 标题尾问号 = 热门录像同款 star_help + data-tip 规则气泡（朝下弹出、允许多行）。

import Link from "next/link";
import type { HeadlineRow } from "@/lib/queries";
import { NewsCellView } from "./NewsCellView";
import { AvatarCell } from "./Cells";
import { FitBadge } from "./FitBadge";
import { RelTime } from "./RelTime";
import { getI18n } from "@/lib/i18n/server";
import { localizedText } from "@/lib/i18n/core";
import { scoreTime, score3bvs, TIME_YEAR, isRecent } from "@/lib/format";
import { fmtTourScore } from "@/lib/tour-metric";
import { LEVEL_NAMES, LEVEL_SHORT, type Level } from "@/lib/config";

/** ①行维度词（zh/en 同形：3BV/s、STNB、IOE 本就是英文记号） */
const HEADLINE_DIM_ZH = { time: "时间", "3bvs": "3BV/s", stnb: "STNB", ioe: "IOE" } as const;
const HEADLINE_DIM_EN = { time: "time", "3bvs": "3BV/s", stnb: "STNB", ioe: "IOE" } as const;

/** ①行成绩显示：time=毫秒 3 位小数 / 3bvs=score 域 3 位小数 / STNB 1 位 / IOE 3 位（全站惯例） */
function headlineDimValue(dim: "time" | "3bvs" | "stnb" | "ioe", value: number): string {
  if (dim === "time") return scoreTime(value);
  if (dim === "3bvs") return score3bvs(value);
  if (dim === "stnb") return value.toFixed(1);
  return value.toFixed(3);
}

export async function HeadlinesBoard({
  items,
  metas,
}: {
  items: HeadlineRow[];
  /** 行军衔/旧称号（服务端评定：news 行按新闻流口径、video 行按当前高级最好成绩、tour 行带 getTourRanking 值） */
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
            "从首页新闻与全站录像中精选五类成绩：①各级别时间 / 3BV/s / STNB / IOE 进入全站 TOP20 的成绩；②各级别时间 / 3BV/s / STNB 进入全站 TOP200 的新纪录；③各级别刷新全站 3BV 最大或最小界限的录像；④各比赛的最佳比赛记录（第 1 名）；⑤刷出 SUB 标签（SUB100~SUB30）的高级时间纪录。同人同级别只留综合分最高的一条，同比赛只留最好成绩一条，按“TOP质量系数（1.4 − 0.2·lg(TOP排名)，限 0.7~1.4）÷ 动态天数^1.2”排序取前 9 条：质量越高，停留时间越长。"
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
            const video = row.kind === "video" ? row.video : null;
            const tour = row.kind === "tour" ? row.tour : null;
            const player = video?.player ?? tour?.player;
            const ct = video?.createTime ?? tour?.createTime ?? 0;
            const link = tour ? tourLink(tour.comp.id, tour.comp.alias) : "";
            return (
              <tr key={video ? `v${video.videoId}` : `t${tour?.comp.id}`}>
                <td>
                  {player && (
                    <>
                      <span className="hl_rank">{i + 1}</span>
                      <AvatarCell id={player.uid} name={player.name} englishName={player.englishName} sex={player.sex} className="author" gender="small" link />
                      <FitBadge title={meta.title} classic={meta.classic} link hideName={locale === "en"} />
                    </>
                  )}
                  {video && (
                    <>
                      {/* ①行文案（张老师 2026-12-12 定）：「XXX 创造了全站TOPN高级时间成绩 yyy.yyy」
                          N=实际 TOP 排名；en 语序 set the overall Top-N {lv} {dim} score of yyy */}
                      {t("创造了")}
                      <span className="record person">
                        {t("全站TOP{n}{lv}{dim}成绩", {
                          lv: locale === "en" ? LEVEL_SHORT[video.level as Level] : LEVEL_NAMES[video.level as Level],
                          dim: locale === "en" ? HEADLINE_DIM_EN[video.dim] : HEADLINE_DIM_ZH[video.dim],
                          n: video.rank,
                        })}
                      </span>{" "}
                      <Link href={`/video/${video.videoId}`} target="_blank" prefetch={false} className="score record_score">
                        {headlineDimValue(video.dim, video.value)}
                      </Link>
                    </>
                  )}
                  {tour && (
                    <>
                      {/* ④行文案（张老师 2026-12-12 定）：「XXX 刷新了？？？的赛事记录 YYY」
                          ？？？=比赛简称带链接（title 全称）；YYY=比赛总分按计分项格式化，同样可点 */}
                      {t("刷新了")}
                      <Link href={link} target="_blank" prefetch={false} className="score news_article news_finish_comp" title={localizedText(locale, tour.comp.name, tour.comp.nameEn)}>
                        {localizedText(locale, tour.comp.shortName, tour.comp.shortNameEn)}
                      </Link>
                      {t("的赛事记录")}{" "}
                      <Link href={link} target="_blank" prefetch={false} className="score record_score">
                        {fmtTourScore(tour.metric, tour.score)}
                      </Link>
                    </>
                  )}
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
