"use client";

// 相对时间 + hover 气泡显示详细时间（2026-11-01 张老师要求）
// 适用：新闻动态 / 录像列表 / 录像播放页 / 评论 / 论坛 / 消息等所有相对时间处。
// 气泡复用全站 data-tip 立即弹机制（同军衔徽章 / 无效 3BV/s），替代原生 title 的 1s 延迟；
// 样式见 globals.css `.reltime[data-tip]`（暗底浅字小气泡，置于元素上方）。
//
// 2026-12-09 i18n：改成客户端组件以读语言上下文（英文站输出 "3d ago" / "Mar 9, 2026"）。
// 本组件零交互、零 effect，只读 context + 格式化，水合开销可忽略；这样 30+ 处调用方
// 无需逐个传 locale。中文站输出与改造前逐字一致。

import { formatDate, formatDateEn, timeOpposite } from "@/lib/format";
import { useLocale } from "./LocaleProvider";

export function RelTime({
  time,
  max,
  format = "Y年n月j日 H:i",
  tipFormat = "Y年n月j日 H:i:s",
  className,
}: {
  /** Unix 秒 */
  time: number;
  /** 超过该秒数显示绝对时间（透传 timeOpposite；不传默认一天内相对） */
  max?: number;
  /** 相对超限后的绝对时间格式 */
  format?: string;
  /** 气泡内的详细时间格式 */
  tipFormat?: string;
  className?: string;
}) {
  const locale = useLocale();
  const tip = locale === "en" ? formatDateEn(time, true, true) : formatDate(time, tipFormat);
  return (
    <span className={className ? `reltime ${className}` : "reltime"} data-tip={tip}>
      {timeOpposite(time, max, format, locale)}
    </span>
  );
}
