// STNB 纪录新闻写入点（2026-12-23 张老师需求，type=NEWS_TYPE.STNB_RECORD）
//
// 需求：个人 STNB 纪录成绩进该级别全站 TOP200（按 rating 页标准）时，「额外」产生
// 一条新闻（STNB 纪录本身不走 time/3bvs 的 PERSON_RECORD 链，原本不发任何动态）。
//
// 判定口径（三条同时满足才发）：
//   ① 胜局入池：录像过审（status=20）+ stnb>0 + board_3bv 过级别限界 + 非运气盘
//      （与 user_stnb_best 单组重算 WHERE 完全同款，见 lib/userstnb.ts）
//   ② 个人纪录：新 STNB **严格更优**于本人该级别其余过审胜局的最好 STNB（平手不发，
//      同纪录链口径）；or=此前最好值（无则 0，渲染「创造了」）
//   ③ 全站 TOP200：新成绩在 user_stnb_best 该级别池（stnb>0）里「严格更优数+1」≤ 200
//      ——池与 rating 页阈值同源（scripts/reset-distribution.mjs 每日从 user_stnb_best
//      重算），排名取法同头条 TOP 排名口径（queries.ts rankInDesc 语义）。
//      排名 SQL 排除本人行：无论 user_stnb_best 是否已刷成本盘新值，严格大于本盘
//      stnb 的行都不可能包含本人的旧值（本盘已是个人最好，旧值必然更小）。
//
// 双写入路径（video_metrics 是审核事务提交后异步算出的，两处都要兜）：
//   · review.ts 审核事务内（metrics 行已算出的常规路径——上传时 ensureVideoTriage 已落行）
//   · lib/videometrics.ts compute() 指标行首次落库后（过审时行还没算出的补算路径）
//   幂等：reference+type 存在性检查（重审翻案 0→20 重走事务路径不重复发；
//   屏蔽撤下后翻案重发，createTime=上传时刻口径不变）。
//   快照：expTimeOverride=上传时刻前的高级 running best（同 BV_RECORD 判例——
//   补审时缺省快照会把审核时军衔写进历史行，/user/25669 判例）。
//
// 容错：整函数静默吞错（后置链路放行原则）——新闻属锦上添花，
// 绝不能把审核事务 / 指标补算带崩。

import { prisma } from "./db";
import { NEWS_TYPE, MIN_3BV_FOR_STNB, VIDEO_STATUS } from "./config";
import { publishNews } from "./news";
import { stnbExactOf } from "./format";

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];
type Db = typeof prisma | Tx;

/** STNB 新闻收录名次：新成绩须进该级别全站（user_stnb_best 池）前 200 名 */
const STNB_NEWS_GATE_RANK = 200;

/** 判定并发布 STNB 纪录新闻（条件不足静默跳过，失败静默吞错，幂等可重入）。
 *  db 传事务 client 时随业务事务一并提交（review.ts 路径）；传 prisma 独立提交
 *  （videometrics.compute 路径）。 */
export async function publishStnbRecordNewsIfNeeded(db: Db, videoId: number): Promise<void> {
  try {
    const id = BigInt(videoId);
    const [v, info, m] = await Promise.all([
      db.video.findUnique({
        where: { id },
        select: { user: true, level: true, createTime: true, status: true },
      }),
      db.videoInfo.findUnique({ where: { id }, select: { board3bv: true, realTime: true, noRecord: true } }),
      db.videoMetrics.findUnique({ where: { id }, select: { stnb: true } }),
    ]);
    if (!v || !info || !m) return;
    const level = v.level;
    // ① 胜局入池口径（运气盘 noRecord 整个跳过，同审核 REVIEWED 分支）
    if (v.status !== VIDEO_STATUS.REVIEWED || !level || info.noRecord || m.stnb <= 0) return;
    if (info.board3bv < MIN_3BV_FOR_STNB) return; // 2026-12-23 张老师定：3BV<10 的图 STNB 不算
    const uid = BigInt(v.user);
    // ② 个人纪录（严格更优）：本人该级别其余过审胜局的最好 STNB
    const prevRows = await db.$queryRaw<{ best: number | null; b3: number | null; rt: number | null }[]>`
      SELECT m2.stnb AS best, vi2.board_3bv AS b3, vi2.real_time AS rt
      FROM video_metrics m2
      JOIN video v2 ON v2.id = m2.id
      JOIN video_info vi2 ON vi2.id = v2.id
      WHERE v2.\`user\` = ${uid} AND v2.level = ${level} AND v2.id <> ${id}
        AND v2.status = ${VIDEO_STATUS.REVIEWED} AND m2.stnb > 0
        AND vi2.board_3bv >= ${MIN_3BV_FOR_STNB} AND vi2.no_record = 0
      ORDER BY m2.stnb DESC, m2.id ASC
      LIMIT 1
    `;
    const prev = prevRows[0]?.best ?? 0;
    if (!(m.stnb > prev)) return;
    // ③ 全站 TOP200（rating 页同源池，严格更优数+1）
    const cntRows = await db.$queryRaw<{ c: bigint }[]>`
      SELECT COUNT(*) AS c FROM user_stnb_best
      WHERE level = ${level} AND stnb > ${m.stnb} AND \`user\` <> ${uid}
    `;
    const rank = Number(cntRows[0]?.c ?? 0) + 1;
    if (rank > STNB_NEWS_GATE_RANK) return;
    // 幂等：同录像只发一条（重审翻案重走不重复）
    const existing = await db.news.findFirst({
      where: { reference: id, type: NEWS_TYPE.STNB_RECORD },
      select: { id: true },
    });
    if (existing) return;
    // 快照：上传时刻前的高级 running best（严格早于，同 BV_RECORD 判例）
    const snapRows = await db.$queryRaw<{ best: number | null }[]>`
      SELECT MIN(score_time) AS best FROM video_scores_exp
      WHERE \`user\` = ${uid} AND score_time > 0
        AND create_time < ${v.createTime}
    `;
    const snap = snapRows[0]?.best ?? 0;
    const u = await db.user.findUnique({ where: { id: uid }, select: { status: true } });
    await publishNews({
      tx: db as Tx,
      type: NEWS_TYPE.STNB_RECORD,
      userId: Number(v.user),
      expTimeOverride: snap,
      reference: videoId,
      // crx/orx＝未舍入精确 STNB（2026-12-29 张老师定动态/新闻/头条显 3 位小数；
      // or/cr 保留原 1 位落库口径，展示层优先取 crx/orx 经 stnbExactOf 现算值）
      details: {
        lv: level,
        od: "stnb",
        or: prev,
        cr: m.stnb,
        crx: stnbExactOf(level, info.board3bv, info.realTime) || m.stnb,
        orx: (prevRows[0]?.b3 ? stnbExactOf(level, prevRows[0].b3, prevRows[0].rt ?? 0) : 0) || prev,
        top: rank,
        nf: 0,
      },
      createTime: Number(v.createTime),
    });
  } catch {
    // 后置链路失败放行：新闻缺失最多少一条动态，不影响审核/指标主流程
  }
}
