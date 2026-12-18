"use client";

// 比赛成绩「计算过程」气泡（2026-11-22 从详情页 page.tsx 抽出共享）：
// 排行榜前10 / 右栏「成绩」最好成绩 / 动态板块成绩数字（张老师 2026-11-22 需求）
// 三处共用；各级别一行、级别名绿/橙/金，末行总计金色，保底直接写在过程中。
// 渲染结构同 .comp_calc 实元素气泡（hover 触发由锚点类 comp_score_tip 承担）。

import { LEVEL_NAMES, LEVEL_SHORT, type Level } from "@/lib/config";
import { useT, useLocale } from "../LocaleProvider";
import { fmtTourScore, type TourMetricKey } from "@/lib/tour-metric";

/* 气泡级别配色（2026-11-22 张老师定）：初级绿/中级橙/高级金，同 .comp_lv_plain */
const LV_TIP_COLOR: Record<string, string> = {
  beg: "comp_calc_beg",
  int: "comp_calc_int",
  exp: "comp_calc_exp",
};

export function TourCalcTip({
  calc,
  metric,
  score,
  digit,
}: {
  calc: { lv: string; n: number; real: number; fill: number; floorScore: number }[];
  metric: TourMetricKey;
  score: number;
  /** digit_count（2026-12-18）：成绩=数字出现次数（整数原值，非 score 域）——
   *  各级与总计直接显示次数，不按 metric 折算 */
  digit?: boolean;
}) {
  const t = useT();
  const locale = useLocale();
  const fmt = (v: number) => (digit ? String(Math.round(v)) : fmtTourScore(metric, v));
  return (
    <span className="comp_calc">
      {calc.map((seg) => {
        const lvName = locale === "en" ? LEVEL_SHORT[seg.lv as keyof typeof LEVEL_SHORT] ?? seg.lv : LEVEL_NAMES[seg.lv as Level] ?? seg.lv;
        const fillPart =
          seg.fill > 0 && seg.floorScore > 0
            ? t(" +{n}×保底{score}", { n: seg.fill, score: fmt(seg.floorScore) })
            : "";
        return (
          <span key={seg.lv} className="comp_calc_row">
            <i className={"comp_calc_lv" + (seg.lv in LV_TIP_COLOR ? ` ${LV_TIP_COLOR[seg.lv]}` : "")}>
              {lvName}
            </i>
            {t("{n} games {score}", { n: seg.n, score: fmt(seg.real) }) + fillPart}
          </span>
        );
      })}
      <span className="comp_calc_row comp_calc_total">{t("总计")} {fmt(score)}</span>
    </span>
  );
}
