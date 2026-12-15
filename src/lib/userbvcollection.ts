// BV 收集榜落盘表 user_bv_collection 的读写模块（2026-12-15 张老师拍板落盘 + 每日化）
//
// 为什么落盘：fetchBvCollection 实时聚合（video⋈video_info 40 万行
// COUNT(DISTINCT board_3bv) GROUP BY，FORCE INDEX 后仍 avg 2.4s/次）挂 1h 缓存，
// 每天到期重建 20 次 ×2 键（nf 双池），慢日志实证 20 条 / 40.1s；落盘后读端为
// ~1 万行紧凑数字行，内存排序切片逻辑零变化。
//
// 口径与原实时聚合（queries.ts fetchBvCollection 旧形态）完全同源：
//   · 参与条件：v.status=20（过审）+ vi.board_3bv ≥ LEVEL_MIN_3BV（初 2 / 中 30 / 高 100）
//   · 分级 COUNT(DISTINCT board_3bv)，total = beg + inter + exp
//   · 用户须正常（u.status=0）；exp_time 快照取 user_scores.exp_time（军衔时间）
//   · nf 池仅统计 noflag=1 的录像（行内 nf 列区分，单表双池——与 STNB 双表惯例不同）
//
// ⚠️ 失同步风险与写入点（四处，改录像状态/board_3bv 相关逻辑时必查，同 userstnb.ts）：
//   ① lib/review.ts reviewVideo —— 审核通过（新 3BV 入集）/屏蔽（撤集），
//      调 refreshUserBvCollection(user, nf, tx)（单用户重算，(user,level) 索引点查毫秒级）
//   ② lib/videometrics.ts —— 指标落库后（重放/修数改 board_3bv 的场景），失败静默
//   ③ scripts/video-metrics.ts 跑批尾 —— 全量 rebuild（同 STNB 榜跳过条件）
//   ④ scripts/rebuild-user-bv-collection.ts —— 幂等对账命令（生产避峰守卫，
//      同 rebuild-site-bv-best.ts 判例），另挂每日 4:00 cron 低峰全量重建
// user 合并（lib/admin/ops.ts）同 STNB 榜惯例：源行 deleteMany + 目标单用户重算。
// exp_time 军衔快照依赖审核事务内刷新；站外改军衔的极端路径由每日对账兜底。

import { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { VIDEO_STATUS, LEVEL_MIN_3BV } from "./config";

/** Prisma 事务类型（与 userstnb.ts 同款引用方式） */
type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];
type Db = typeof prisma | Tx;

const LIM = LEVEL_MIN_3BV;

/** 单用户重算（单池）：该用户某池的 beg/inter/exp 收集数，写回 user_bv_collection。
 *  幂等：无合格盘（或用户被禁）时删除该行。口径 = 原 fetchBvCollection 聚合
 *  收窄到单用户（(video_user_level_idx) 索引点查，毫秒级）。 */
export async function refreshUserBvCollection(user: number, nf: boolean, db: Db = prisma): Promise<void> {
  const uid = BigInt(user);
  await db.$executeRaw`
    DELETE FROM user_bv_collection WHERE user = ${uid} AND nf = ${nf ? 1 : 0}
  `;
  await db.$executeRaw`
    INSERT INTO user_bv_collection (user, nf, beg, inter, exp, total, exp_time, update_time)
    SELECT t.user, ${nf ? 1 : 0}, t.beg, t.inter, t.exp, t.beg + t.inter + t.exp,
           COALESCE(us.exp_time, 0), UNIX_TIMESTAMP()
    FROM (
      SELECT v.user,
        COUNT(DISTINCT CASE WHEN v.level = 'beg' AND vi.board_3bv >= ${LIM.beg} THEN vi.board_3bv END) AS beg,
        COUNT(DISTINCT CASE WHEN v.level = 'int' AND vi.board_3bv >= ${LIM.int} THEN vi.board_3bv END) AS inter,
        COUNT(DISTINCT CASE WHEN v.level = 'exp' AND vi.board_3bv >= ${LIM.exp} THEN vi.board_3bv END) AS exp
      FROM video v JOIN video_info vi ON vi.id = v.id
      WHERE v.user = ${uid} AND v.status = ${VIDEO_STATUS.REVIEWED}
        ${nf ? Prisma.sql`AND vi.noflag = 1` : Prisma.empty}
      GROUP BY v.user
      HAVING beg + inter + exp > 0
    ) t
    JOIN user u ON u.id = t.user AND u.status = 0
    LEFT JOIN user_scores us ON us.id = t.user
  `;
}

/** 全量重建（幂等）：跑批 / 对账 / 每日 4:00 cron 用。逐池 DELETE 后 INSERT…SELECT
 *  （40 万行聚合各一条，生产低谷 1~2.5s）；重建窗口内读端可见毫秒级不一致，
 *  对账请选低峰期（与 userstnb.ts 同判例）。 */
export async function rebuildUserBvCollection(db: Db = prisma): Promise<{ rows: number }> {
  for (const nf of [false, true]) {
    await db.$executeRaw`DELETE FROM user_bv_collection WHERE nf = ${nf ? 1 : 0}`;
    await db.$executeRaw`
      INSERT INTO user_bv_collection (user, nf, beg, inter, exp, total, exp_time, update_time)
      SELECT t.user, ${nf ? 1 : 0}, t.beg, t.inter, t.exp, t.beg + t.inter + t.exp,
             COALESCE(us.exp_time, 0), UNIX_TIMESTAMP()
      FROM (
        SELECT v.user,
          COUNT(DISTINCT CASE WHEN v.level = 'beg' AND vi.board_3bv >= ${LIM.beg} THEN vi.board_3bv END) AS beg,
          COUNT(DISTINCT CASE WHEN v.level = 'int' AND vi.board_3bv >= ${LIM.int} THEN vi.board_3bv END) AS inter,
          COUNT(DISTINCT CASE WHEN v.level = 'exp' AND vi.board_3bv >= ${LIM.exp} THEN vi.board_3bv END) AS exp
        FROM video v JOIN video_info vi ON vi.id = v.id
        WHERE v.status = ${VIDEO_STATUS.REVIEWED}
          ${nf ? Prisma.sql`AND vi.noflag = 1` : Prisma.empty}
        GROUP BY v.user
        HAVING beg + inter + exp > 0
      ) t
      JOIN user u ON u.id = t.user AND u.status = 0
      LEFT JOIN user_scores us ON us.id = t.user
    `;
  }
  const cnt = await db.userBvCollection.count();
  return { rows: cnt };
}
