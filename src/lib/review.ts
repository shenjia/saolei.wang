// 审核与成绩管线
// 移植 logic/Review.php、logic/VideoScores.php、logic/UserScores.php、models/UserScoresModel.php
//
// 与旧版的两处刻意差异（均按旧代码意图修正，注释保留）：
// 1. UserScores::removeVideo 旧版把「找次优录像」误写成 `$video->id == getHighScore(...)`（对象与整数比较恒假），
//    导致屏蔽最优录像后该级别成绩被直接清零；这里按意图实现为「有次优则顶替，没有才清零」。
// 2. News::publish 的 user_score 旧版用的是审核前加载的（过期）sum_time，这里用成绩更新后的最新值。

import { Prisma } from "@prisma/client";
import { after } from "next/server";
import { revalidateTag } from "next/cache";
import { prisma } from "./db";
import { ensureVideoMetrics } from "./videometrics";
import {
  isManager,
  LEVEL_MIN_3BV,
  MIN_3BV_FOR_3BVS,
  NEWS_TYPE,
  USER_ROLE,
  VIDEO_STATUS,
  type Order,
  type VideoLevel,
} from "./config";
import { videoScores } from "./queries";
import { refreshHomeNewsCache } from "./homenews-refresh";
import { bumpTourRankRev } from "./tournament";
import { invalidateVideoDetailCache } from "./videocache";
import { publishNews } from "./news";
import { sendSystemMessage } from "./message";
import { refreshUserStnb, refreshUserStnbNf } from "./userstnb";
import { publishStnbRecordNewsIfNeeded } from "./stnbnews";
import { refreshUserBvCollection } from "./userbvcollection";
import { refreshSiteBvBest } from "./site-bv-best";
import { applyRankScoreChange } from "./userrank";
import { LEVEL_NAMES } from "./config";
import { scoreTime } from "./format";
import { syncTitleSnapshots, recheckVideoSnapshotsAlongUpload } from "./titlesnapshots";

type Tx = Prisma.TransactionClient;

const ORDERS: Order[] = ["time", "3bvs"];

// ---------- 录像成绩表（video_scores_{level}(_nf)，主键=录像 id） ----------

function videoScoresTable(tx: Tx, level: VideoLevel, nf: boolean) {
  const key = `videoScores${level[0].toUpperCase()}${level.slice(1)}${nf ? "Nf" : ""}` as const;
  return (tx as unknown as Record<string, VideoScoresDelegate>)[key];
}

interface VideoScoresDelegate {
  findUnique(args: { where: { id: bigint } }): Promise<unknown>;
  findFirst(args: {
    where: Record<string, unknown>;
    orderBy: Record<string, string>;
  }): Promise<{ id: bigint } | null>;
  findMany(args: {
    where: Record<string, unknown>;
    select: Record<string, boolean>;
  }): Promise<{ id: bigint; scoreTime: number; score3bvs: number; createTime: bigint }[]>;
  upsert(args: {
    where: { id: bigint };
    create: Record<string, unknown>;
    update: Record<string, unknown>;
  }): Promise<unknown>;
  deleteMany(args: { where: { id: bigint } }): Promise<unknown>;
}

// user_scores 与 user_scores_nf 结构一致，收敛为统一委托类型（同 queries.ts 的 ScoresDelegate 手法）
interface UserScoresDelegate {
  findUnique(args: { where: { id: bigint } }): Promise<unknown>;
  upsert(args: {
    where: { id: bigint };
    create: Record<string, unknown>;
    update: Record<string, unknown>;
  }): Promise<unknown>;
  update(args: { where: { id: bigint }; data: Record<string, unknown> }): Promise<unknown>;
}

function userScoresTable(tx: Tx, nf: boolean): UserScoresDelegate {
  return (nf ? tx.userScoresNf : tx.userScores) as unknown as UserScoresDelegate;
}

/** 录像成绩：time=real_time(ms)，3bvs=board_3bv×1e6/real_time（3BV 低于级别限界记负——2026-10-16 起初级 ≥10 才有效，入 video_scores 时取 max(0)） */
interface ReviewVideo {
  id: number;
  level: VideoLevel;
  user: number;
  createTime: number;
  reviewTime: number | null;
  noflag: boolean;
  board3bv: number;
  realTime: number;
  /** 运气盘（2026-11-02 张老师定）：上传时低于级别 3BV 下限，不记成绩——
   *  过审时不入 video_scores、user_scores、名次、纪录动态、STNB 榜（video_info.no_record） */
  noRecord: boolean;
  /** 所属比赛 id（2026-11-22）：VideoListItem 新增字段，审核侧读盘载荷同步带上（此流程不消费） */
  tournamentId: number | null;
}

/** VideoScores::update —— 把录像写入对应级别成绩表 */
async function upsertVideoScores(tx: Tx, v: ReviewVideo, nf: boolean) {
  const s = videoScores(v.board3bv, v.realTime, v.level);
  const table = videoScoresTable(tx, v.level, nf);
  await table.upsert({
    where: { id: BigInt(v.id) },
    create: {
      id: BigInt(v.id),
      user: BigInt(v.user),
      scoreTime: s.time,
      score3bvs: Math.max(s["3bvs"], 0),
      createTime: BigInt(v.createTime),
    },
    update: { scoreTime: s.time, score3bvs: Math.max(s["3bvs"], 0) },
  });
}

/** VideoScores::getHighScore —— 用户在某级别某榜的最优录像 id */
async function getHighScoreVideoId(
  tx: Tx,
  userId: number,
  level: VideoLevel,
  order: Order,
  nf: boolean
): Promise<number | null> {
  const table = videoScoresTable(tx, level, nf);
  const row = await table.findFirst({
    where: {
      user: BigInt(userId),
      ...(order === "time" ? { scoreTime: { gt: 0 } } : { score3bvs: { gt: 0 } }),
    },
    orderBy: order === "time" ? { scoreTime: "asc" } : { score3bvs: "desc" },
  });
  return row ? Number(row.id) : null;
}

// ---------- 用户成绩（user_scores(_nf)，主键=用户 id） ----------

type UserScoresRow = Record<string, bigint | number | null> & { id: bigint };

const F = (level: string, order: Order, suffix: "" | "Video" | "Date" = "") =>
  `${level}${order === "time" ? "Time" : "3bvs"}${suffix}`;

/** updateSumScores：时间三级都有才合计；3BV/s 允许「有初级成绩但未达 3BV 限界」按 0 参与合计。
 *  完全没有初级成绩时仍是 null，不能误当 0 生成总计（2026-10-26 张老师定）。 */
function withSum(row: Record<string, number | null>): void {
  const hasBeg = (row[F("beg", "time")] ?? 0) > 0;
  if (hasBeg && row[F("beg", "3bvs")] == null) row[F("beg", "3bvs")] = 0;
  if (!hasBeg && row[F("beg", "3bvs")] === 0) row[F("beg", "3bvs")] = null;
  const t = ["beg", "int", "exp"].map((l) => row[F(l, "time")] ?? 0);
  const b = ["beg", "int", "exp"].map((l) => row[F(l, "3bvs")] ?? 0);
  row.sumTime = t.every((x) => x > 0) ? t.reduce((a, c) => a + c, 0) : 0;
  row.sum3bvs = hasBeg && b[1] > 0 && b[2] > 0 ? b.reduce((a, c) => a + c, 0) : 0;
}

function rowToNumbers(row: UserScoresRow | null): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  if (row) {
    for (const [k, v] of Object.entries(row)) {
      if (k === "id") continue;
      out[k] = v == null ? null : Number(v);
    }
  }
  return out;
}

/** UserScores::insertVideo —— 录像通过审核后更新用户最好成绩，返回更新前后成绩（供发动态） */
async function userScoresOnInsert(
  tx: Tx,
  v: ReviewVideo,
  nf: boolean
): Promise<{ original: Record<string, number | null>; updated: Record<string, number | null> }> {
  const table = userScoresTable(tx, nf);
  const existing = (await table.findUnique({ where: { id: BigInt(v.user) } })) as UserScoresRow | null;
  const original = rowToNumbers(existing);
  const merged = { ...original };
  const s = videoScores(v.board3bv, v.realTime, v.level);

  // updateScore：时间更小 / 3BV/s 更大才更新（移植 insertVideo 的比较逻辑）
  const curTime = merged[F(v.level, "time")] ?? 0;
  if (curTime === 0 || s.time < curTime) {
    merged[F(v.level, "time")] = s.time;
    merged[F(v.level, "time", "Video")] = v.id;
    merged[F(v.level, "time", "Date")] = v.createTime;
  }
  const cur3bvs = merged[F(v.level, "3bvs")] ?? 0;
  if ((cur3bvs === 0 || s["3bvs"] > cur3bvs) && s["3bvs"] > 0) {
    merged[F(v.level, "3bvs")] = s["3bvs"];
    merged[F(v.level, "3bvs", "Video")] = v.id;
    merged[F(v.level, "3bvs", "Date")] = v.createTime;
  }
  withSum(merged);

  const now = BigInt(Math.floor(Date.now() / 1000));
  const data = Object.fromEntries(
    Object.entries(merged).map(([k, val]) => [
      k,
      val == null ? null : k.endsWith("Video") || k.endsWith("Date") ? BigInt(val) : val,
    ])
  );
  await table.upsert({
    where: { id: BigInt(v.user) },
    create: { id: BigInt(v.user), ...data, createTime: now, updateTime: now },
    update: { ...data, updateTime: now },
  });
  return { original, updated: merged };
}

/** UserScores::removeVideo —— 录像被屏蔽后，若它是用户最优成绩则用次优顶替，否则清零。
 *  返回更新前后成绩（供名次落盘判断 sum_time 变化方向；与 userScoresOnInsert 同款） */
async function userScoresOnRemove(
  tx: Tx,
  v: ReviewVideo,
  nf: boolean
): Promise<{ original: Record<string, number | null>; updated: Record<string, number | null> }> {
  const table = userScoresTable(tx, nf);
  const existing = (await table.findUnique({ where: { id: BigInt(v.user) } })) as UserScoresRow | null;
  if (!existing) return { original: {}, updated: {} };
  const merged = rowToNumbers(existing);

  for (const order of ORDERS) {
    if (Number(existing[F(v.level, order, "Video")] ?? 0) !== v.id) continue;
    const nextId = await getHighScoreVideoId(tx, v.user, v.level, order, nf);
    if (nextId) {
      const nv = await loadReviewVideo(tx, nextId);
      if (nv) {
        const s = videoScores(nv.board3bv, nv.realTime, nv.level);
        merged[F(v.level, order)] = s[order];
        merged[F(v.level, order, "Video")] = nv.id;
        merged[F(v.level, order, "Date")] = nv.createTime;
        continue;
      }
    }
    // resetScore
    merged[F(v.level, order)] = null;
    merged[F(v.level, order, "Video")] = null;
    merged[F(v.level, order, "Date")] = null;
  }
  withSum(merged);

  await table.update({
    where: { id: BigInt(v.user) },
    data: {
      ...Object.fromEntries(
        Object.entries(merged).map(([k, val]) => [
          k,
          val == null ? null : k.endsWith("Video") || k.endsWith("Date") ? BigInt(val) : val,
        ])
      ),
      updateTime: BigInt(Math.floor(Date.now() / 1000)),
    },
  });
  const original = rowToNumbers(existing);
  return { original, updated: merged };
}

// ---------- 动态（发布走 lib/news.ts 公共入口；user_score 取成绩更新后的 sum_time，见文件头说明 2） ----------

// ---------- 录像计数（user_stat.beg/int/exp_videos） ----------
//
// 2026-10-26 钱1033旭程报障发现：这三列只有同步管线（transform.py 从旧站
// MSSQL IsLive 实时 COUNT）在写，新站审核/上传/删除流程从未维护 →
// 上线后过审的录像全部漏计（生产 189 人偏少、106 封禁号残留偏多）。
// 修复口径（与前台可见性一致）：status<>0 即计数（待审 10 + 通过 20），
// 屏蔽 0 不计——旧站前台也是实时 COUNT(IsLive=1)（含未审），同语义。

/** 按状态是否计入 user_stat 录像计数（待审 10 / 通过 20 计，屏蔽 0 不计） */
function countsVideo(status: number): boolean {
  return status !== VIDEO_STATUS.BANNED;
}

/** 审核状态变迁时同步 user_stat 计数（旧态/新态差值，差 0 不动作）。
 *  upsert：行可能缺失（merge-migration ingest 段只建 user/user_auth 漏建 stat 行） */
async function syncUserStatVideoCount(
  tx: Tx,
  userId: number,
  level: string,
  delta: number
) {
  if (!delta) return;
  const field =
    level === "beg" ? "begVideos" : level === "int" ? "intVideos" : "expVideos";
  const now = BigInt(Math.floor(Date.now() / 1000));
  await tx.userStat.upsert({
    where: { id: BigInt(userId) },
    create: { id: BigInt(userId), [field]: Math.max(delta, 0), createTime: now, updateTime: now },
    update: { [field]: { increment: delta }, updateTime: now },
  });
}

// ---------- 纪录动态链一致化（2026-11-01，乱序审倒挂治理） ----------
//
// 问题：纪录动态的 or/cr 取「审核时刻」快照，动态时间却取「上传时刻」。当审核顺序 ≠
// 上传顺序（乱序审/跨池分批/重审翻案）时，动态流里会出现时间倒挂、or 链断裂的纪录对。
// 方案：以 video_scores_{level}（只含已过审，@index([user]) 单表范围扫描）为唯一真相，
// 按上传序 (create_time, id) 重放该玩家该级别的 time / 3bvs 两条纪录链，
// 与库中 PERSON_RECORD 动态对齐（删伪点 / 补缺失点 / 修 or 链）。
// 性能（张老师 2026-11-01 定：不少玩家录像上千，必须找性能好的解法）：
// · 快路径：顺序审（含批量按成绩从优到劣排序后）时本录像上传时间恒晚于已有纪录动态，
//   hasLaterRecordNews（[user, create_time] 索引点查）不命中 → 维持原逐条发布，零重放。
// · 慢路径（仅乱序审触发）：重放范围=单玩家单级别，单表索引扫描千行级 ~1ms +
//   该玩家纪录动态 diff（纪录动态数=改进次数，几十行量级）。与全站录像总量无关。
// 口径：与原发布逻辑一致——严格更优才成点（平手不发），首点 or=0（首创「创造了」）；
// 补发的缺失点快照 exp_time 按补发点 ct 重放高级 running best（2026-11-21 改，
// 原取当下值会把未来军衔写进历史行——/user/25669「元帅 SUB45」判例）。
// 2026-11-21 脏数据治理：重放源 JOIN video_info 带出 board_3bv，3bvs 链加级别限界判定
// （初 10 / 中高 4，MIN_3BV_FOR_3BVS）——此前老站迁移的 video_scores 低限界正值脏行
// （10-16 清零未覆盖）被当合法纪录点，重放把「初级3BVS纪录」伪动态补发回 news。

/** 乱序检测：该玩家是否已有「上传时间不早于本录像」的纪录动态。命中＝本录像按上传序
 *  插在已有纪录链中间，逐条发布会倒挂 → 走全量重放对齐。[user, create_time] 索引点查。 */
export async function hasLaterRecordNews(tx: Tx, userId: number, createTime: number): Promise<boolean> {
  const row = await tx.news.findFirst({
    where: {
      user: BigInt(userId),
      type: NEWS_TYPE.PERSON_RECORD,
      createTime: { gte: BigInt(createTime) },
    },
    select: { id: true },
  });
  return row !== null;
}

/** 按上传序重放该玩家该级别纪录链，与 PERSON_RECORD 动态对齐（删/补/修 or）。
 *  snapshot 参数已废弃（2026-11-21 补发点快照改按 ct 重放，见 ⑤），保留签名兼容旧调用。 */
export async function syncRecordNewsChain(
  tx: Tx,
  userId: number,
  level: VideoLevel,
  _snapshot?: { expTime: number }
): Promise<void> {
  // ① 重放数据源：该玩家该级别全部已过审成绩（屏蔽的已从本表删除，天然排除）。
  // JOIN video_info 取 board_3bv 做 3BV/s 限界判定（2026-11-21 脏数据治理）：
  // 历史脏行（老站迁移 3BV<10 但 score_3bvs>0 正值，10-16 限界收紧时清零未覆盖
  // video_scores 存量）曾被本重放当合法纪录点，把「初级3BVS纪录」伪动态补发回 news。
  // 现按现行记分口径过滤：3bvs 链只认 board_3bv ≥ MIN_3BV_FOR_3BVS（初 10 / 中高 4）；
  // score_3bvs=0 的行（含低限界清零行）天然不进链。time 链不受限界约束。
  const b3Min = MIN_3BV_FOR_3BVS[level];
  const rows = await tx.$queryRaw<
    { id: bigint; t: number; b: number; b3: number; ct: bigint }[]
  >`
    SELECT vs.id, vs.score_time t, vs.score_3bvs b, vi.board_3bv b3, vs.create_time ct
    FROM video_scores_${Prisma.raw(level)} vs
    JOIN video_info vi ON vi.id = vs.id
    WHERE vs.user = ${BigInt(userId)}
  `;
  const evs = rows
    .map((r) => ({ id: Number(r.id), t: Number(r.t), b: Number(r.b), b3: Number(r.b3), ct: Number(r.ct) }))
    .sort((a, b) => a.ct - b.ct || a.id - b.id);
  // ② 重放两条链：key=`${od}:${vid}`，与原发布口径一致（严格更优、首点 or=0）
  const desired = new Map<string, { or: number; cr: number; ct: number; nfm?: number }>();
  let prevT = 0;
  let prevB = 0;
  for (const e of evs) {
    if (e.t > 0 && (prevT === 0 || e.t < prevT)) {
      desired.set(`time:${e.id}`, { or: prevT, cr: e.t, ct: e.ct });
      prevT = e.t;
    }
    // 3bvs 链：board_3bv 过级别限界才认（脏正值行不上链；score_3bvs=0 行天然排除）
    if (e.b > 0 && e.b3 >= b3Min && e.b > prevB) {
      desired.set(`3bvs:${e.id}`, { or: prevB, cr: e.b, ct: e.ct });
      prevB = e.b;
    }
  }
  // ②b NF 链重放（2026-12-25 张老师需求）：源表 video_scores_{level}_nf（只含 NF 盘
  // 过审行），重放口径与 flag 链一致（严格更优、首点 or=0、3bvs 限界同闸）。
  // 同盘同项同时是 flag 链点与 NF 链点 → 合并进 flag 点（nfm=1）并从 NF 期望集移除，
  // 与发布链（REVIEWED 分支）同口径——不重复发同成绩的 NF 行。
  const nfRowsRaw = await tx.$queryRaw<
    { id: bigint; t: number; b: number; b3: number; ct: bigint }[]
  >`
    SELECT vs.id, vs.score_time t, vs.score_3bvs b, vi.board_3bv b3, vs.create_time ct
    FROM video_scores_${Prisma.raw(level)}_nf vs
    JOIN video_info vi ON vi.id = vs.id
    WHERE vs.user = ${BigInt(userId)}
  `;
  const nfEvs = nfRowsRaw
    .map((r) => ({ id: Number(r.id), t: Number(r.t), b: Number(r.b), b3: Number(r.b3), ct: Number(r.ct) }))
    .sort((a, b) => a.ct - b.ct || a.id - b.id);
  const desiredNf = new Map<string, { or: number; cr: number; ct: number }>();
  let prevNt = 0;
  let prevNb = 0;
  for (const e of nfEvs) {
    if (e.t > 0 && (prevNt === 0 || e.t < prevNt)) {
      desiredNf.set(`time:${e.id}`, { or: prevNt, cr: e.t, ct: e.ct });
      prevNt = e.t;
    }
    if (e.b > 0 && e.b3 >= b3Min && e.b > prevNb) {
      desiredNf.set(`3bvs:${e.id}`, { or: prevNb, cr: e.b, ct: e.ct });
      prevNb = e.b;
    }
  }
  for (const key of [...desiredNf.keys()]) {
    const fp = desired.get(key);
    if (fp) {
      fp.nfm = 1;
      desiredNf.delete(key);
    }
  }
  // ③ 现存本玩家纪录动态（行数=改进次数，量小），按 details 过滤出本级别
  // flag 链（nf≠1）与 NF 链（nf=1）两组
  const newsRows = await tx.news.findMany({
    where: { user: BigInt(userId), type: NEWS_TYPE.PERSON_RECORD },
    select: { id: true, reference: true, detailsData: true },
  });
  type Det = { lv?: string; od?: string; or?: number; cr?: number; nf?: number; nfm?: number };
  const parseDet = (s: string): Det => {
    try {
      return JSON.parse(s) as Det;
    } catch {
      return {};
    }
  };
  const mine = newsRows
    .map((r) => ({ id: Number(r.id), ref: Number(r.reference), det: parseDet(r.detailsData) }))
    .filter((r) => r.det.lv === level && (r.det.od === "time" || r.det.od === "3bvs"));
  const mineFlag = mine.filter((r) => (r.det.nf ?? 0) !== 1);
  const mineNf = mine.filter((r) => r.det.nf === 1);
  // ④ 删：不在期望点集的（历史乱序审产出的伪点 / 撤点残留）
  const delIds = mineFlag.filter((r) => !desired.has(`${r.det.od}:${r.ref}`)).map((r) => BigInt(r.id));
  if (delIds.length) await tx.news.deleteMany({ where: { id: { in: delIds } } });
  const delNfIds = mineNf.filter((r) => !desiredNf.has(`${r.det.od}:${r.ref}`)).map((r) => BigInt(r.id));
  if (delNfIds.length) await tx.news.deleteMany({ where: { id: { in: delNfIds } } });
  // ⑤ 改/补：or 链修正 + 缺失点补发（快照按补发点的 ct 重放高级 running best，
  // 2026-11-21 张老师报障 /user/25669「元帅 SUB45」：原取传入 snapshot.expTime=
  // 屏蔽后的当下值，未来/当下军衔被写进历史动态行）。流水基底=video_scores_exp
  // 全表该用户（非只本级别——军衔只看高级时间，任何级别的过审时刻都可能改变它）。
  // 重放口径与 lib/titlesnapshots.replayExpBest 一致：严格早于补发点 ct。
  const u = await tx.user.findUnique({ where: { id: BigInt(userId) }, select: { status: true } });
  const ranked = BigInt(u?.status === 0 ? 1 : 0);
  const expFlows = await tx.$queryRaw<{ st: number; ct: bigint }[]>`
    SELECT score_time st, create_time ct FROM video_scores_exp
    WHERE user = ${BigInt(userId)} AND score_time > 0
  `;
  const expBest = expFlows
    .map((f) => ({ ct: Number(f.ct), st: Number(f.st) }))
    .sort((a, b) => a.ct - b.ct);
  const replayBestAt = (ct: number): number => {
    let best = 0;
    for (const f of expBest) {
      if (f.ct >= ct) break;
      if (best === 0 || f.st < best) best = f.st;
    }
    return best;
  };
  for (const [key, pt] of desired) {
    const idx = key.indexOf(":");
    const od = key.slice(0, idx);
    const vid = Number(key.slice(idx + 1));
    const ex = mineFlag.find((r) => r.det.od === od && r.ref === vid);
    if (ex) {
      // 历史行 details 里 or/cr 可能是字符串（旧站遗留），Number 归一后再比，
      // 只在值真变时才改写（避免把整条历史链的字符串批量重写成数字）。
      // nfm（同盘双破 NF 标）一并纳入比对——NF 重判/重放后标记要对齐
      const exOr = ex.det.or == null ? 0 : Number(ex.det.or);
      const exCr = ex.det.cr == null ? 0 : Number(ex.det.cr);
      const exNfm = ex.det.nfm == null ? 0 : Number(ex.det.nfm);
      if (exOr !== pt.or || exCr !== pt.cr || exNfm !== (pt.nfm ?? 0)) {
        await tx.news.update({
          where: { id: BigInt(ex.id) },
          data: { detailsData: JSON.stringify({ ...ex.det, or: pt.or, cr: pt.cr, nfm: pt.nfm ?? 0 }) },
        });
      }
    } else {
      await tx.news.create({
        data: {
          type: NEWS_TYPE.PERSON_RECORD,
          user: BigInt(userId),
          expTime: BigInt(replayBestAt(pt.ct)),
          ranked,
          reference: BigInt(vid),
          detailsData: JSON.stringify({ lv: level, od, or: pt.or, cr: pt.cr, nf: 0, ...(pt.nfm ? { nfm: 1 } : {}) }),
          createTime: BigInt(pt.ct),
        },
      });
    }
  }
  // ⑤b NF 链改/补：or 链修正 + 缺失点补发（details.nf=1，军衔快照同按 ct 重放）
  for (const [key, npt] of desiredNf) {
    const idx = key.indexOf(":");
    const od = key.slice(0, idx);
    const vid = Number(key.slice(idx + 1));
    const ex = mineNf.find((r) => r.det.od === od && r.ref === vid);
    if (ex) {
      const exOr = ex.det.or == null ? 0 : Number(ex.det.or);
      const exCr = ex.det.cr == null ? 0 : Number(ex.det.cr);
      if (exOr !== npt.or || exCr !== npt.cr) {
        await tx.news.update({
          where: { id: BigInt(ex.id) },
          data: { detailsData: JSON.stringify({ ...ex.det, or: npt.or, cr: npt.cr }) },
        });
      }
    } else {
      await tx.news.create({
        data: {
          type: NEWS_TYPE.PERSON_RECORD,
          user: BigInt(userId),
          expTime: BigInt(replayBestAt(npt.ct)),
          ranked,
          reference: BigInt(vid),
          detailsData: JSON.stringify({ lv: level, od, or: npt.or, cr: npt.cr, nf: 1 }),
          createTime: BigInt(npt.ct),
        },
      });
    }
  }
}

// ---------- 审核主流程 ----------

async function loadReviewVideo(tx: Tx, id: number): Promise<ReviewVideo | null> {
  const v = await tx.video.findUnique({ where: { id: BigInt(id) } });
  if (!v) return null;
  const info = await tx.videoInfo.findUnique({ where: { id: v.id } });
  if (!info) return null;
  return {
    id: Number(v.id),
    level: v.level as VideoLevel,
    user: Number(v.user),
    createTime: Number(v.createTime),
    reviewTime: v.reviewTime ? Number(v.reviewTime) : null,
    noflag: info.noflag,
    board3bv: info.board3bv,
    realTime: info.realTime,
    noRecord: info.noRecord,
    tournamentId: v.tournamentId ? Number(v.tournamentId) : null,
  };
}

/**
 * Review::video —— 审核录像
 * 校验：管理员权限 / 录像存在 / 必须先看过（防盲审）/ 状态合法 / 已审过的仅超管可重审
 * 防盲审口径（2026-10-19 扩展）：下载过（downloads>0）或在后台播放器里看过（admin_watched）
 * 都算「看过」；免核定的通过（批量与单个同口径，2026-10-29）由 opts.skipWatchCheck
 * 跳过（池内零触发器命中，分拣闸门保证）。
 */
export async function reviewVideo(
  reviewerId: number,
  reviewerRole: number,
  videoId: number,
  status: number,
  opts: {
    skipWatchCheck?: boolean;
    silent?: boolean;
    /** 批内不打首页缓存（2026-12-14 张老师需求：首页一键过分批滚动，每批结束由
     *  ops 的 batchReview 收口统一打脏一次，「全部审完之后再刷缓存」）——
     *  不传保持原行为（逐条 refreshHomeNewsCache，kickPreheat 合并窗口兜底） */
    skipHomeRefresh?: boolean;
  } = {}
): Promise<{ ok: boolean; error?: string; /** 首页全板块重算收口序号（水位轮询用，skipHomeRefresh 时无） */ homeRefreshSeq?: number }> {
  if (!isManager(reviewerRole)) return { ok: false, error: "没有审核权限" };
  if (![VIDEO_STATUS.BANNED, VIDEO_STATUS.NORMAL, VIDEO_STATUS.REVIEWED].includes(status as 0 | 10 | 20)) {
    return { ok: false, error: "非法的审核状态" };
  }

  const video = await prisma.video.findUnique({ where: { id: BigInt(videoId) } });
  if (!video) return { ok: false, error: "录像不存在" };
  if (!opts.skipWatchCheck) {
    const stat = await prisma.videoStat.findUnique({ where: { id: video.id } });
    if (!stat || (stat.downloads === 0 && stat.adminWatched === 0)) {
      return { ok: false, error: "请先下载观看该录像后再审核（禁止盲审）" };
    }
  }
  if (video.reviewUser && reviewerRole !== USER_ROLE.ADMINISTRATOR) {
    return { ok: false, error: "该录像已审核过，仅超级管理员可以重审" };
  }

  // 屏蔽通知要在事务外发（见下方），先把录像关键信息带出来
  // （对象包装避免 TS 闭包赋值收窄为 never）
  const rvOut: { v: { id: number; user: number; level: string; realTime: number; tournamentId: number | null } | null } = { v: null };

  // ⚠️ 必须显式放宽事务超时（2026-12-18 张老师报：后台批量审核总是失败）：
  //    事务内除状态改写外还挂了 BV 纪录重算/收集区间/动态重放/军衔快照等大量落盘，
  //    批量过审与指标队列抢锁时单事务耗时轻易超 Prisma 默认 5000ms —— P2028
  //    （Transaction not found / already closed）冲出 runOp 兜底 = 「服务端异常，已记录日志」。
  //    放宽到 { maxWait: 5000, timeout: 30000 }（同 useractivity.ts 快照事务惯例，
  //    也留足 innodb_lock_wait_timeout=50 内的排队余量），单条语义不变。
  await prisma.$transaction(
    async (tx) => {
    const now = BigInt(Math.floor(Date.now() / 1000));
    await tx.video.update({
      where: { id: BigInt(videoId) },
      data: {
        status,
        reviewUser: BigInt(reviewerId),
        reviewTime: now,
        updateTime: now,
        // 人工审核动作重置连坐标记（2026-10-16 限时封禁）：防止残留 status_bak 在账号解禁时误恢复
        statusBak: 0,
      },
    });

    // user_stat 录像计数（2026-10-26 补）：按「审核前旧态 → 新态」的计数差调整；
    // 普通待审→通过 +1、通过→屏蔽 -1、屏蔽→通过 +1（重审翻案）、同态差 0 不动作。
    // countsVideo 口径与前台可见性一致（待审/通过计、屏蔽不计）
    const countDelta =
      (countsVideo(status) ? 1 : 0) - (countsVideo(Number(video.status)) ? 1 : 0);
    if (countDelta !== 0) {
      await syncUserStatVideoCount(tx, Number(video.user), video.level, countDelta);
    }

    const rv = await loadReviewVideo(tx, videoId);
    if (!rv) throw new Error("录像数据不完整");
    rv.reviewTime = Number(now);
    rvOut.v = { id: rv.id, user: rv.user, level: rv.level, realTime: rv.realTime, tournamentId: rv.tournamentId };

    // 全站每 BV 纪录落盘（2026-12-15 张老师需求，/records 全站 BV 纪录墙）：
    // 过审破纪录 / 屏蔽撤纪录 / 重审回待审都可能改 (level, bv) 组的全站最优——
    // 统一单组重算（board_3bv 索引点查 <50ms，同 refreshUserStnb 惯例）；运气盘
    // 不在口径内，重算天然 no-op（组内本就没有它的行）。
    await refreshSiteBvBest(rv.level, rv.board3bv, tx);

    if (status === VIDEO_STATUS.BANNED) {
      // VideoScores::removeVideo
      await videoScoresTable(tx, rv.level, false).deleteMany({ where: { id: BigInt(videoId) } });
      const removed = await userScoresOnRemove(tx, rv, false);
      // 名次落盘（2026-10-22 张老师定）：屏蔽撤纪录 → sum_time 变大/掉榜，增量搬位
      await applyRankScoreChange(tx, rv.user, removed.original.sumTime ?? 0, removed.updated.sumTime ?? 0);
      if (rv.noflag) {
        await videoScoresTable(tx, rv.level, true).deleteMany({ where: { id: BigInt(videoId) } });
        await userScoresOnRemove(tx, rv, true);
      }
      // STNB 榜落盘表（2026-10-20）：屏蔽可能撤掉该用户该级最高 STNB → 单组重算
      await refreshUserStnb(rv.user, rv.level, tx);
      if (rv.noflag) await refreshUserStnbNf(rv.user, rv.level, tx);
      // BV 收集榜落盘表（2026-12-15）：屏蔽撤掉该用户的 3BV 收集 → 单用户重算（毫秒级）
      await refreshUserBvCollection(rv.user, false, tx);
      if (rv.noflag) await refreshUserBvCollection(rv.user, true, tx);
      // 屏蔽级联（2026-10-22 张老师定）：录像下线时，其评论与引用它的动态一并删除——
      // 详情页不再有挂空评论/「XX破纪录」动态指向屏蔽录像的问题（video.delete 已同款）。
      // 2026-11-01：PERSON_RECORD 单独删并捕获条数——删到纪录动态说明撤掉了一个链上点，
      // 后继点的 or 会指向已删的 cr（断链）→ 触发 syncRecordNewsChain 重放对齐
      //（屏蔽后 video_scores 行已删，重放天然不含本录像；链上后继点 or 自动回填为前点 cr）
      await tx.comment.deleteMany({ where: { video: BigInt(videoId) } });
      const recNewsDel = await tx.news.deleteMany({
        where: { reference: BigInt(videoId), type: NEWS_TYPE.PERSON_RECORD },
      });
      await tx.news.deleteMany({
        where: {
          reference: BigInt(videoId),
          type: {
            in: [
              NEWS_TYPE.AREA_RECORD,
              NEWS_TYPE.NATION_RECORD,
              NEWS_TYPE.VIDEO,
              // 2026-10-22：录像评论动态（kind=video 的 type=52）一并撤下——
              // 评论行已级联删除，动态再挂着就是「评论了一盘录像」挂空链
              NEWS_TYPE.COMMENT,
              // BV 收集动态（2026-11-19 type=57）一并撤下：屏蔽后不挂空链。
              // 翻案（0→20）走 REVIEWED 分支存在性检查自动补发
              NEWS_TYPE.BV_RECORD,
              // STNB 纪录新闻（2026-12-23 type=60）一并撤下：屏蔽后不挂空链，
              // 翻案（0→20）走 publishStnbRecordNewsIfNeeded 幂等重发
              NEWS_TYPE.STNB_RECORD,
            ],
          },
        },
      });
      if (recNewsDel.count > 0) {
        await syncRecordNewsChain(tx, rv.user, rv.level, { expTime: removed.original.expTime ?? 0 });
        // 行内军衔快照统一重放（2026-11-05）：撤掉链上点＝当且仅当被封的是纪录录像——
        // 屏蔽后军衔重放基底（video_scores_exp）变化，news/comment/bbs/video 行内
        // exp_time 不重放会残留由已封成绩派生的旧值（/user/28321「大徽章上士、
        // 行内全上尉」事故）；口径见 lib/titlesnapshots.ts
        await syncTitleSnapshots(tx, rv.user);
      }
    } else if (status === VIDEO_STATUS.REVIEWED && !rv.noRecord) {
      // VideoScores::insertVideo → flag 榜（含动态），NF 录像同时入 NF 榜。
      // 2026-12-25 张老师需求：破 NF 的 Time/3BV/s 个人纪录也发纪录动态（details.nf=1，
      // 渲染「刷新了NF高级3BVS纪录」）；同盘同项双破 flag+NF 纪录时不重复发，
      // flag 行带 nfm=1 → 渲染层成绩后加金色 NF 下标。
      // 运气盘（noRecord，2026-11-02 张老师定）整个分支跳过：不入 video_scores_*/
      // user_scores/名次落盘/STNB 榜/破纪录/入伍动态/收集区间——录像本体照常过审展示。
      //（收集区间扩展随分支跳过：运气盘 bv 恒被钳在级别下限，对已有行是 no-op）
      // 屏蔽分支无需特判：运气盘从无成绩行，deleteMany/OnRemove 天然 no-op
      await upsertVideoScores(tx, rv, false);
      const { original, updated } = await userScoresOnInsert(tx, rv, false);
      // 行内军衔快照过审时刻重写（2026-11-21 张老师定，起因 /user/35193 同批多录像
      // 只有破纪录那盘显新军衔）：video.exp_time 语义从「上传时刻」改为「过审时刻」的
      // user_scores.exp_time——同审核周期过审的录像统一显过审时军衔，与动态体系同口径。
      // 并沿上传序做前缀 min 钳制（recheckVideoSnapshotsAlongUpload）：乱序审（快成绩
      // 后传先审/慢成绩先传后审）时，「只写当下值」会让后传的录像显旧军衔而先传的显新
      // 军衔＝新录像军衔比旧录像还低，前缀 min 根治。
      // 运气盘不走本分支（无成绩不入军衔评定），保持上传快照原样。
      await recheckVideoSnapshotsAlongUpload(tx, rv.user);
      // 名次落盘（2026-10-22 张老师定）：破纪录 sum_time 变小 / 首次入伍进榜，增量搬位
      await applyRankScoreChange(tx, rv.user, original.sumTime ?? 0, updated.sumTime ?? 0);
      // NF 榜同步：NF 录像同时入 NF 榜。2026-12-25 张老师需求：破 NF 的 Time/3BV/s
      // 纪录也发动态——返回值（original/updated）供下方纪录动态发布链判定 NF 破纪录点
      //（同盘同项双破 flag+NF 时合并进 flag 行带 nfm 标，不重复发 NF 行，见发布循环）。
      let nfScores:
        | { original: Record<string, number | null>; updated: Record<string, number | null> }
        | null = null;
      if (rv.noflag) {
        await upsertVideoScores(tx, rv, true);
        nfScores = await userScoresOnInsert(tx, rv, true);
      }
      // STNB 榜落盘表（2026-10-20）：新过审录像可能破该用户该级最高 STNB → 单组重算
      // （注意：审核时 video_metrics 行可能还没算出来——ensureVideoMetrics 在事务提交后跑，
      //  那里会再刷新一次；此处先刷是兜「已算过行」的重新审核路径）
      await refreshUserStnb(rv.user, rv.level, tx);
      if (rv.noflag) await refreshUserStnbNf(rv.user, rv.level, tx);
      // STNB 纪录新闻（2026-12-23 张老师需求 type=60）：审核事务内兜「指标行已算出」的
      // 常规路径（上传时 ensureVideoTriage 已落行）——过审后才补算出的路径由
      // videometrics.compute 收口。内部整函数吞错（新闻属锦上添花，不影响审核主流程）
      await publishStnbRecordNewsIfNeeded(tx, rv.id);
      // BV 收集榜落盘表（2026-12-15）：新过审录像可能带来新收集 3BV → 单用户重算（毫秒级）
      await refreshUserBvCollection(rv.user, false, tx);
      if (rv.noflag) await refreshUserBvCollection(rv.user, true, tx);

      const sumTime = updated.sumTime ?? 0;
      // 个人纪录动态（时间取录像上传时间）——快照取覆盖前旧 exp_time（显示破之前军衔）
      // 2026-10-24 张老师定：入伍与破纪录不再互斥（原 if/else 会让首次入伍吞掉同刻的
      // 各级首纪录动态）——先发纪录动态（首创行 or=0 渲染成「创造了」），最后发入伍动态收尾。
      // 口径演变：最初取 rv.createTime（上传时间）→ 2026-10-19 因「补审积压旧录像时
      // 动态 id 追表尾而时间是旧的，打破 id 序=create_time 序铁律」改取审核时间（b83e20e）
      // → 2026-10-20 张老师再定改回上传时间（一批补审的动态时间不该全挤在过审时刻），
      // 铁律问题改由消费端解决：动态流排序一律 (create_time, id) 倒序，不再依赖 id 序。
      // 成绩时间语义由 details 的 or/cr（毫秒级成绩）保留；入伍动态仍取审核时间。
      // 2026-11-01 乱序审倒挂治理：顺序审（快路径，[user,create_time] 索引点查不命中）
      // 维持原逐条链尾追加；乱序审（本录像上传时间早于已有纪录动态）走 syncRecordNewsChain
      // 全量重放对齐——性能口径见 syncRecordNewsChain 文件头说明。
      if (await hasLaterRecordNews(tx, rv.user, rv.createTime)) {
        await syncRecordNewsChain(tx, rv.user, rv.level, { expTime: original.expTime ?? 0 });
      } else {
        // NF 纪录动态口径（2026-12-25 张老师需求）：
        // · 同一（级别，成绩项）flag 与 NF 指针同被本盘刷新 → 只发 flag 行，
        //   details 带 nfm=1（渲染层成绩后金色 NF 下标），不重复发同成绩的 NF 行；
        // · 仅 NF 指针被刷新 → 发 NF 独立行 details.nf=1（渲染「刷新了NF高级3BVS纪录」），
        //   or/cr 取 NF 池（user_scores_nf）覆盖前后值，与 flag 链互不影响。
        const nf = nfScores;
        for (const level of ["beg", "int", "exp"] as VideoLevel[]) {
          for (const order of ORDERS) {
            const flagBroken = Number(updated[F(level, order, "Video")] ?? 0) === rv.id;
            const nfBroken = nf != null && Number(nf.updated[F(level, order, "Video")] ?? 0) === rv.id;
            if (flagBroken) {
              await publishNews({
                tx,
                type: NEWS_TYPE.PERSON_RECORD,
                userId: rv.user,
                expTimeOverride: original.expTime ?? 0,
                reference: rv.id,
                details: {
                  lv: level,
                  od: order,
                  or: original[F(level, order)] ?? 0,
                  cr: updated[F(level, order)] ?? 0,
                  nf: 0,
                  ...(nfBroken ? { nfm: 1 } : {}),
                },
                createTime: rv.createTime,
              });
            } else if (nfBroken && nf) {
              await publishNews({
                tx,
                type: NEWS_TYPE.PERSON_RECORD,
                userId: rv.user,
                expTimeOverride: original.expTime ?? 0,
                reference: rv.id,
                details: {
                  lv: level,
                  od: order,
                  or: nf.original[F(level, order)] ?? 0,
                  cr: nf.updated[F(level, order)] ?? 0,
                  nf: 1,
                },
                createTime: rv.createTime,
              });
            }
          }
        }
      }

      if ((original.sumTime ?? 0) === 0 && sumTime > 0) {
        // 入伍新兵动态收尾（时间取审核时间）——快照取更新后 exp_time（含同刻：显示入伍时军衔）。
        // 发布顺序在纪录动态之后（2026-10-24 张老师定：先纪录、后入伍）
        await publishNews({
          tx, type: NEWS_TYPE.NEWBIE, userId: rv.user,
          expTimeOverride: updated.expTime ?? 0,
          createTime: rv.reviewTime!,
        });
      }

      // 上传录像动态已停发（2026-10-17 张老师定：录像一上传就刷屏动态流，撤出）。
      // 2026-09-24 曾启用「每盘通过审核的录像都产生 type=30 动态」，现已不再写入；
      // 存量 type=30 行保留（管理后台仍可按类型查询），但动态流一律不展示（NEWS_FEED_EXCLUDED）

      // 3BV 收集区间扩展（2026-10-13 张老师方案）：新通过录像的 board_3bv 突破
      // level_3bv_range 上下限时扩边，只扩不缩（屏蔽不回缩）；
      // INSERT ... ON DUPLICATE KEY UPDATE 幂等——行不存在时顺便播种。
      // 2026-10-14 张老师：下限按现行排行规则钳到 LEVEL_MIN_3BV（初 2 / 中 30 / 高 100），
      // 低于下限的 3BV 不拉低统计区间（2026-11-02 起新上传不再拒收低 3BV 盘，
      // 但运气盘整个跳过本分支，本钳制只防旧数据路径）
      const bv = Math.max(rv.board3bv, LEVEL_MIN_3BV[rv.level as VideoLevel]);
      await tx.$executeRaw`
        INSERT INTO level_3bv_range (level, min_3bv, max_3bv, create_time, update_time)
        VALUES (${rv.level}, ${bv}, ${bv}, ${now}, ${now})
        ON DUPLICATE KEY UPDATE
          min_3bv = LEAST(min_3bv, VALUES(min_3bv)),
          max_3bv = GREATEST(max_3bv, VALUES(max_3bv)),
          update_time = VALUES(update_time)
      `;

      // BV 收集动态（2026-11-19 张老师需求 type=57）：过审时按 video.first_bv/pb_bv
      // 发布「刷新了初级40BV时间纪录 x.xxx」——首收（kind=first）带绿✓、
      // 破本BV最好成绩（kind=pb）带金色提升值（同破纪录动态形态）。
      // 时间取录像上传时间（同 PERSON_RECORD 口径）；进个人主页级别筛选
      // （2026-12-16 张老师定：新BV/破PB纳入 NEWS_LEVEL_TYPES，details.lv 正常匹配）；
      // 阶段筛选（首页 stage SQL）仍不含 57，天然排除。
      // 本BV标记与 type=20 纪录动态完全独立（时间链 vs 收集链），互不影响。
      // 快照（2026-11-21 张老师报障 /user/25669）：createTime 回写为上传时刻后，
      // 快照也必须按「上传时刻」取——publishNews 缺省取当下值，批量补审时（上传时刻
      // 远早于审核时刻）军衔徽章会显示成审核时的军衔而非当时军衔。此处在事务内
      // 按上传时刻重放 video_scores_exp running best 显式传入。
      // 发布前存在性检查（reference+type 唯一语义）：重审翻案（0→20）重走本分支时
      // 幂等，不重复发；NF 交互说明：本BV池查询不分 NF（video_info 无 NF 维度，
      // upload 路由同口径），NF 盘破同池纪录同样发（链语义以 real_time 为准）。
      if ((video.firstBv === 1 || video.pbBv === 1) && !rv.noRecord) {
        const existing = await tx.news.findFirst({
          where: { reference: BigInt(videoId), type: NEWS_TYPE.BV_RECORD },
          select: { id: true },
        });
        if (!existing) {
          // 破 PB 行的旧纪录值：上传落库时未存——按上传序取池内前序最好成绩
          //（同 user+level+board_3bv、status<>0、上传时间早于本盘的 MIN(real_time)）。
          // 与 first_bv/pb_bv 判定同源同口径（upload 路由 prevAgg 的时序版）。
          // 平手盘（prevBest===timeMs，pb_bv=0）与首收行不进此查询
          let bvPrev = 0;
          if (video.pbBv === 1) {
            const prevRows = await tx.$queryRaw<{ mt: number | null }[]>`
              SELECT MIN(vi.real_time) AS mt
              FROM video v2
              JOIN video_info vi ON vi.id = v2.id
              WHERE v2.\`user\` = ${BigInt(rv.user)}
                AND v2.level = ${rv.level}
                AND vi.board_3bv = ${rv.board3bv}
                AND v2.status <> ${VIDEO_STATUS.BANNED}
                AND (v2.create_time < ${BigInt(rv.createTime)}
                  OR (v2.create_time = ${BigInt(rv.createTime)} AND v2.id < ${BigInt(videoId)}))
            `;
            bvPrev = prevRows[0]?.mt ?? 0;
          }
          const bvKind = video.firstBv === 1 ? "first" : "pb";
          const bvSnapRows = await tx.$queryRaw<{ best: number | null }[]>`
            SELECT MIN(score_time) AS best FROM video_scores_exp
            WHERE user = ${BigInt(rv.user)} AND score_time > 0
              AND create_time < ${BigInt(rv.createTime)}
          `;
          const bvSnap = bvSnapRows[0]?.best ?? 0;
          await publishNews({
            tx,
            type: NEWS_TYPE.BV_RECORD,
            userId: rv.user,
            expTimeOverride: bvSnap,
            reference: rv.id,
            details: { lv: rv.level, kind: bvKind, or: bvPrev, cr: rv.realTime, bv: rv.board3bv },
            createTime: rv.createTime,
          });
        }
      }
    }
    },
    { maxWait: 5000, timeout: 30000 },
  );

  // 屏蔽通知（2026-10-23 张老师需求）：录像被屏蔽后系统消息告知本人，正文带
  // 详情页可点链接（MSG_LINK_RE 语法）。放事务外——通知失败不应把屏蔽操作带崩
  // （成绩回退/级联清理已提交，消息属锦上添花）；文案不带理由（张老师拍板）。
  // silent（2026-12-06）：存量清理脚本静默屏蔽——文件早已丢失的「死录像」下架
  // 不该打扰玩家（本人没有任何可感知变化，榜单成绩本就随屏蔽自动回退）。
  const rv0 = rvOut.v;
  if (status === VIDEO_STATUS.BANNED && rv0 && !opts.silent) {
    try {
      const lv = LEVEL_NAMES[rv0.level as keyof typeof LEVEL_NAMES] ?? rv0.level;
      await sendSystemMessage(
        rv0.user,
        `你上传的录像 [url /video/${rv0.id}]#${rv0.id}[/url]（${lv} ${scoreTime(rv0.realTime)} 秒）未通过审核，如有疑问请联系管理员。`
      );
    } catch (e) {
      console.warn("[review] 屏蔽通知发送失败", videoId, e);
    }
  }

  // 个人纪录进步历程缓存（2026-11-06 张老师定）：过审加点 / 屏蔽撤点都会改本人的
  // 纪录链——打掉 per-user 曲线缓存（tag: user-records-curves，独立于全站曲线的
  // records-curves），主页「纪录」图表不再等 24h TTL。运气盘不入链但无效打掉无害，
  // 从简不特判。放事务外；try/catch 兜「脚本直调不在请求上下文」的场景（TTL 兜底）。
  if (status === VIDEO_STATUS.REVIEWED || status === VIDEO_STATUS.BANNED) {
    try {
      // ⚠️ 必须 { expire: 0 }（立即过期）不能用 "max"——"max" 是 SWR 标脏语义，
      // 下次读缓存立即返回旧曲线、重建走后台（2026-11-09 源码实证，与首页新闻流
      // 不更新同根因，详见 homenews-refresh.ts 长注）。阻塞重建才有「审完即新」。
      revalidateTag("user-records-curves", { expire: 0 });
      // 全站 BV 纪录墙（2026-12-15）：同款 { expire: 0 } 立即过期语义——落盘表已
      // 在事务内维护好，打脏只是让 /records 墙面「审完即新」
      revalidateTag("records-bv-wall", { expire: 0 });
    } catch {
      // 非请求上下文（批量脚本直调 reviewVideo）静默跳过
    }
  }

  // 录像指标后置补算（2026-10-14 张老师需求：新录像不必等跑批）
  // 必须排在事务提交「之后」—— ensureVideoMetrics 自己开连接读 video/video_info，
  // 在事务内会读到未提交的中间态（而且事务回滚时白写一行）。
  // caveat：上传入口只能拿到 status=10（待审），所以在线路径只有这里能触发；
  //         同步管线（scripts/sync/transform.py）是直接灌表的，越过这里，靠跑批兜。
  if (status === VIDEO_STATUS.REVIEWED) {
    try {
      after(() => ensureVideoMetrics(videoId));
    } catch {
      // 不在请求上下文（脚本/单测直调 reviewVideo）时 after() 不可用，退化为即时异步执行
      void ensureVideoMetrics(videoId);
    }
  }

  // 首页缓存主动刷新（2026-11-06 张老师需求）：审核动作（通过发纪录/入伍动态、
  // 屏蔽撤动态、重审翻案）都会即时改写 news 表。
  // 2026-12-17 张老师需求升级「先算后换」：SWR 标脏（"max"，条目不废弃——重算完成前
  // 访客继续吃旧值，零阻塞零 miss）+ 后台串行重算首页全部板块访客键并原子换新，
  // 完成水位供首页一键过客户端轮询后再刷新（见 homenews-refresh.ts 文件头三代语义）。
  // 批量审核（video.batchReview）逐条走本函数，重算由水位链天然合并（多次调用只串行跑
  // 一轮；分批路径批内 skipHomeRefresh，收口由 ops 的 batchReview 统一调用一次）。
  // 单操作（屏蔽/通过/翻案/删除）也回传收口序号（2026-12-17 张老师报：屏蔽后头条
  // 慢 ~13s 才换新，客户端不轮询水位就 router.refresh 会看到旧头条——与 11-09
  // 「刷早了吃 SWR 旧值」同根因，单操作路径此前漏接）。
  const homeRefreshSeq = opts.skipHomeRefresh ? undefined : refreshHomeNewsCache();

  // 比赛名次快照打脏（2026-11-28）：过审(→20)/屏蔽(→0)/重审翻案都改变该录像
  // 是否计入所挂比赛（status<>0 口径）→ 排行变。只在录像挂了比赛时打；放事务外、
  // 自带 try/catch 不拖垮审核主流程（漏打由快照 60s TTL 兜底）。
  if (rv0?.tournamentId && (status === VIDEO_STATUS.REVIEWED || status === VIDEO_STATUS.BANNED)) {
    await bumpTourRankRev(rv0.tournamentId);
  }

  // 详情 Redis 缓存失效（2026-12-18 张老师定）：审核改 status（展示层状态行/审核者/
  // 可见性都变）。放事务外、失败静默（TTL 300s 兜底）。
  void invalidateVideoDetailCache(videoId);

  return { ok: true, homeRefreshSeq };
}
