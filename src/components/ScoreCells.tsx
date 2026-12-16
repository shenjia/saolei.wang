"use client";

// 成绩单元格（2026-12-16 i18n 从 Cells.tsx 拆出，客户端化以读语言上下文——
// hover 气泡 title 走词典，英文站不再漏翻）。先例：TitleBadge / PlayerNameCells
// 同样「拆分至独立客户端组件 + Cells.tsx re-export」，Cells.tsx 原 26 处引用点零改动。

import Link from "next/link";
import { INVALID_3BVS_TIP } from "@/lib/config";
import { score3bvs, scoreTime, TIME_NEVER } from "@/lib/format";
import { RelTime } from "./RelTime";
import { useT } from "./LocaleProvider";

/** 时间成绩（移植 common/score_time） */
export function ScoreTime({
  score,
  videoId,
  date,
  noflag = false,
  className = "",
  unit = true,
}: {
  score: number | null;
  videoId?: number | null;
  date?: number | null;
  noflag?: boolean;
  className?: string;
  /** 「秒」单位（2026-12-09 张老师定：英文版隐藏） */
  unit?: boolean;
}) {
  const t = useT();
  return (
    <span className={`score_time ${className}`}>
      {score && score > 0 ? (
        <>
          {videoId ? (
            <Link href={`/video/${videoId}`} target="_blank" prefetch={false}>
              <em>{scoreTime(score)}</em>
            </Link>
          ) : (
            <em>{scoreTime(score)}</em>
          )}
          {unit && "秒"}
        </>
      ) : (
        // 2026-10-22 张老师要求：「?」用 em 包住，与成绩数字同位同字体（位置天然对齐），仅灰色
        <em className="null" title={t("在此级别没有被承认成绩的录像，因此没有纪录")}>
          ?
        </em>
      )}
      {noflag && <ins title={t("仅用左键点击完成游戏，全程不用右键标雷")}>NF</ins>}
      {/* 2026-10-13 张老师要求：日期包 .score_date，用户主页窄屏（≤768）整体隐藏 */}
      {date ? <span className="score_date">(<RelTime time={date} max={TIME_NEVER} />)</span> : null}
    </span>
  );
}

/** 3BV/s 成绩（移植 common/score_3bvs） */
export function Score3bvs({
  score,
  videoId,
  date,
  className = "",
  allowZero = false,
}: {
  score: number | null;
  videoId?: number | null;
  date?: number | null;
  className?: string;
  /** 初级有成绩但 3BV 未达限界时，0 是有效零纪录；其他无成绩场景仍显示「?」 */
  allowZero?: boolean;
}) {
  const t = useT();
  return (
    <span className={`score_3bvs ${className}`}>
      3BV/s
      {score !== null && (score > 0 || (allowZero && score === 0)) ? (
        videoId ? (
          <Link href={`/video/${videoId}`} target="_blank" prefetch={false}>
            <em>{score3bvs(score)}</em>
          </Link>
        ) : (
          <em>{score3bvs(score)}</em>
        )
      ) : score && score < 0 ? (
        // 无效成绩 hover 弹自定义气泡（2026-10-13 张老师要求，同录像详情页）
        <del data-tip={t(INVALID_3BVS_TIP)} aria-label={t(INVALID_3BVS_TIP)}>
          {score3bvs(-score)}
        </del>
      ) : (
        // 2026-10-22 张老师要求：「?」用 em 包住，与成绩数字同位同字体（位置天然对齐），仅灰色
        <em className="null" title={t("在此级别没有被承认成绩的录像，因此没有纪录")}>
          ?
        </em>
      )}
      {date ? <span className="score_date">(<RelTime time={date} max={TIME_NEVER} />)</span> : null}
    </span>
  );
}
