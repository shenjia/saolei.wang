// 个人纪录基准并入待审录像（2026-12-23 张老师报 BUG 判例）
//
// BUG 现象：A 盘破纪录但尚待审核 → 之后打出比 A 差、但比已审纪录好的 B 盘，
// 排行局结算仍弹「恭喜打破XX纪录！」——A 一旦过审，B 根本不是纪录，提示纯属误报。
//
// 根因：/api/online/ranked/pb 结算核查与上传破纪录豁免（record-exempt.ts）的
// 比对基准只读 user_scores(_nf) / user_stnb_best(_nf)，而这些表只在**过审时**
// 更新（review.ts:userScoresOnInsert / userstnb.ts:refreshUserStnb）——
// 待审盘再好也不进基准，于是「破纪录提示」会对着同一条待审纪录反复触发。
//
// 修法：基准 = merge(已审落盘值, 本人同池**待审盘**最优)。待审破纪录盘虽未过审，
// 但已是「事实上将成立的纪录」，后续更差盘不得再报破纪录；待审盘被拒/过审后
// status 变化，自动从查询中消失、基准随之回落，无需任何清理动作。
//
// 待审盘成绩换算与过审落库严格同源：
//   · time = vi.real_time（ms）
//   · 3bvs = videoScores(b3, rt, level)["3bvs"]（×1000 整数口径；低于
//     MIN_3BV_FOR_3BVS 记负 → 过滤，与 user_scores 记负语义一致）
//   · stnb = video_metrics.stnb（跑批已算出时，与 user_stnb_best 池同源），
//     缺行时退 stnbOf 纯函数估算（与 record-exempt 对本盘的估算同款）；
//     参与门槛 board_3bv ≥ MIN_3BV_FOR_STNB（统一 10，2026-12-23 张老师定）
//   · 运气盘（no_record=1）不进任何纪录链，排除
//
// 查询量级：本人该级别待审盘（通常 0~几行，user+level 索引点查），毫秒级。
// 排行局每盘结算都调一次（pb 路由），保持单查询、零全表扫描。

import { prisma } from "./db";
import { MIN_3BV_FOR_STNB, VIDEO_STATUS, type VideoLevel } from "./config";
import { videoScores } from "./format";
import { stnbOf } from "./videoradar";

export interface PendingBests {
  /** 待审盘最优时间（ms；null=无合格待审盘） */
  time: number | null;
  /** 待审盘最优 3BV/s（×1000 整数；null=无） */
  bvs: number | null;
  /** 待审盘最优 STNB（null=无） */
  stnb: number | null;
}

/** mergeMin：时间取更小（null 视为「尚无纪录」，有一边有值即取该值） */
export function mergeBestMin(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.min(a, b);
}

/** mergeMax：3BV/s / STNB 取更大（null 语义同上） */
export function mergeBestMax(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.max(a, b);
}

/**
 * 本人同池（级别 + FL/NF）待审录像的最优成绩。
 * 只查 status=NORMAL（待审 10）——已审盘的值已在 user_scores(_nf)/user_stnb_best(_nf)
 * 落盘，由调用方与待审值 merge；屏蔽盘（0）与过审盘（20）均不入本基准。
 */
export async function pendingRecordBests(
  uid: number,
  level: VideoLevel,
  noflag: boolean
): Promise<PendingBests> {
  const rows = await prisma.$queryRaw<{ rt: number; b3: number; st: number | null }[]>`
    SELECT vi.real_time rt, vi.board_3bv b3, m.stnb st
    FROM video v
    JOIN video_info vi ON vi.id = v.id
    LEFT JOIN video_metrics m ON m.id = v.id
    WHERE v.\`user\` = ${BigInt(uid)}
      AND v.level = ${level}
      AND v.status = ${VIDEO_STATUS.NORMAL}
      AND vi.noflag = ${noflag ? 1 : 0}
      AND vi.no_record = 0
      AND vi.real_time > 0
  `;
  let time: number | null = null;
  let bvs: number | null = null;
  let stnb: number | null = null;
  for (const r of rows) {
    if (time === null || r.rt < time) time = r.rt;
    const b = videoScores(r.b3, r.rt, level)["3bvs"];
    if (b > 0 && (bvs === null || b > bvs)) bvs = b;
    if (r.b3 >= MIN_3BV_FOR_STNB) {
      // video_metrics 已算出（自动审核跑批先行）用权威值，缺行退 stnbOf 估算
      const s = r.st !== null && Number(r.st) > 0 ? Number(r.st) : stnbOf(level, r.b3, r.rt);
      if (s > 0 && (stnb === null || s > stnb)) stnb = s;
    }
  }
  return { time, bvs, stnb };
}
