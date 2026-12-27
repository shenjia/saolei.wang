// 全站每 BV 纪录落盘 site_bv_best 的读写模块（2026-12-15 张老师需求）
//
// 需求：/records 左栏选级别（初级/中级/高级）后，和个人主页纪录板块一样显示 BV 墙，
// 聚合的是全站各 BV 的最快纪录（时间取最快 / 3BV/s 与 STNB 取最高）。
//
// 为什么落盘：全站 GROUP BY (level, board_3bv) 三指标各自取最优要对 30 万行录像做
// 窗口扫描（生产 ~秒级）——即使挂 24h 缓存，缓存过期的首个访客也要吃全量查询。
// 落盘后墙读取 ~400 行亚毫秒，且审核过审/屏蔽即时生效（revalidateTag 精准打脏）。
// 行数 = 级别×BV 组数（beg 2..54 / int 30..133 / exp 95..271，共 ~400 行），极小。
//
// 口径与全站纪录链完全同源（records.ts fetchRecordCurves 同款过滤）：
//   · v.status=REVIEWED（过审胜局）+ vi.no_record=0（运气盘不记成绩）+ vi.real_time>0
//   · 3BV/s 与 STNB 另加级别限界（初 10 / 中高 4，MIN_3BV_FOR_3BVS——低于限界不承认）
//   · time 无限界（低 BV 初级盘也认时间成绩，与个人纪录墙一致）
//   · 同分并列取 id 小者（注册序影像，与 user_stnb_best 惯例一致）
// 保持者姓名/性别/军衔不落盘（名字可改、军衔随观看者体系切换）——读取层 JOIN user/video
// 带出 + video 行内快照（exp_time/ranked，称号快照制口径，页面层 dualTitles 批量换算）。
// 评级在读取层按 video_metric_dist（bucket=-1 全组）分位现算，与个人纪录墙 rate() 同算法。
//
// ⚠️ 失同步风险与写入点（四处，改录像指标/状态相关逻辑时必查，同 userstnb.ts 惯例）：
//   ① lib/review.ts reviewVideo —— 过审（可能破纪录）/屏蔽（可能撤纪录）/重审回待审，
//      调 refreshSiteBvBest(level, bv, tx)（单组重算，board_3bv 索引点查 <50ms）
//   ② lib/videometrics.ts compute —— video_metrics 行落库后刷新 STNB 列
//      （审核钩子刷时指标行可能还没算出，这里才是真正生效的一次）
//   ③ scripts/video-metrics.ts 跑批收尾 —— stnb 值全量变的场景（引擎修 bug 重放）
//   ④ 全量重建命令 scripts/rebuild-site-bv-best.ts —— 幂等，对账用；
//      消费端保留「表空则自愈重建」路径，首次部署空表窗口期页面不空。

import { unstable_cache } from "next/cache";
import { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { VIDEO_STATUS, MIN_3BV_FOR_3BVS, type VideoLevel } from "./config";
import { DIST_BUCKET_ALL, MIN_DIST_SIZE, gradeOf } from "./videoscore";
import { stnbExactOf } from "./format";

/** Prisma 事务类型（与 review.ts / userstnb.ts 同款引用方式） */
type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];
type Db = typeof prisma | Tx;

const N = (v: bigint | number | null | undefined): number => Number(v ?? 0);

/** 墙的三级别（总计无 BV 轴，不出墙） */
export type WallLevel = "beg" | "int" | "exp";
const LEVELS3: WallLevel[] = ["beg", "int", "exp"];

/** 3BV 限界（初 10 / 中高 4）——与 records.ts B3BV_CASE 同口径 */
const b3bvLimit = (lv: string) => MIN_3BV_FOR_3BVS[lv as keyof typeof MIN_3BV_FOR_3BVS] ?? 4;

/** 纪录保持者信息（读取层 JOIN 带出，不落盘） */
export interface SiteBvHolder {
  uid: number;
  /** 中文名（chinese_name） */
  name: string;
  englishName: string;
  /** 0=女 1=男（AvatarCell 同口径） */
  sex: number;
  /** 纪录盘行内快照：过审时刻高级成绩 ms（hover 军衔=传那盘录像时的军衔，快照制口径） */
  expTime: number;
  /** 纪录盘行内快照：上传时刻是否在榜 */
  ranked: boolean;
}

/** 全站 BV 墙单格：某级别某 3BV 的三指标全站最优 */
export interface SiteBvWallCell {
  bv: number;
  /** 最快时间（毫秒；null=该 BV 无有效时间成绩）+ 纪录盘 id + 时间评级 + 保持者 */
  time: number | null;
  timeVid: number;
  timeGrade: string;
  timeHolder: SiteBvHolder | null;
  /** 最高 3BV/s（×1000 整数口径；null=无） */
  bvs: number | null;
  bvsVid: number;
  bvsGrade: string;
  bvsHolder: SiteBvHolder | null;
  /** 最高 STNB（video_metrics.stnb 原值；null=无） */
  stnb: number | null;
  stnbVid: number;
  stnbGrade: string;
  stnbHolder: SiteBvHolder | null;
}

/** 单组重算：某级别某 3BV 的三指标全站最优，写回 site_bv_best。
 *  幂等：无合格盘时删除该行（屏蔽最高盘后正确撤纪录）。
 *  组内行极少（同 3BV 的过审录像），一次点查 + TS 内存取优。
 *  索引路径：video_info(board_3bv, real_time) 等值 → video 主键 JOIN 过滤 level/status。 */
export async function refreshSiteBvBest(level: string, bv: number, db: Db = prisma): Promise<void> {
  const rows = await db.$queryRaw<
    { vid: bigint; rt: number; nf: number; nr: number; st: number | null }[]
  >`
    SELECT v.id vid, vi.real_time rt, vi.noflag nf, vi.no_record nr, m.stnb st
    FROM video_info vi
    JOIN video v ON v.id = vi.id
    LEFT JOIN video_metrics m ON m.id = vi.id
    WHERE vi.board_3bv = ${bv} AND v.level = ${level} AND v.status = ${VIDEO_STATUS.REVIEWED}
  `;
  // 三指标各自取最优（过滤与全站纪录链同源；同分取 id 小者）
  let bestTime: { v: number; vid: number; nf: boolean } | null = null;
  let bestBvs: { v: number; vid: number; nf: boolean } | null = null;
  let bestStnb: { v: number; vid: number; nf: boolean } | null = null;
  const lim = b3bvLimit(level);
  for (const r of rows) {
    const vid = N(r.vid);
    const rt = N(r.rt);
    const nf = N(r.nf) === 1;
    if (N(r.nr) === 0 && rt > 0) {
      if (!bestTime || rt < bestTime.v || (rt === bestTime.v && vid < bestTime.vid)) {
        bestTime = { v: rt, vid, nf };
      }
      // 3BV/s 与 STNB 另加级别限界：低于限界成绩不承认，恒无 bvs/stnb 纪录
      if (bv >= lim) {
        const bvs = Math.round((bv * 1e6) / rt);
        if (bvs > 0 && (!bestBvs || bvs > bestBvs.v || (bvs === bestBvs.v && vid < bestBvs.vid))) {
          bestBvs = { v: bvs, vid, nf };
        }
        const st = r.st === null ? 0 : Number(r.st);
        if (st > 0 && (!bestStnb || st > bestStnb.v || (st === bestStnb.v && vid < bestStnb.vid))) {
          bestStnb = { v: st, vid, nf };
        }
      }
    }
  }

  const now = BigInt(Math.floor(Date.now() / 1000));
  if (!bestTime && !bestBvs && !bestStnb) {
    // 组内无合格盘（屏蔽撤光/运气盘组）——删行撤纪录
    await db.$executeRaw`DELETE FROM site_bv_best WHERE level = ${level} AND bv = ${bv}`;
    return;
  }
  await db.siteBvBest.upsert({
    where: { level_bv: { level, bv } },
    create: {
      level,
      bv,
      timeMs: bestTime?.v ?? 0,
      timeVid: BigInt(bestTime?.vid ?? 0),
      timeNf: bestTime?.nf ?? false,
      bvs: bestBvs?.v ?? 0,
      bvsVid: BigInt(bestBvs?.vid ?? 0),
      bvsNf: bestBvs?.nf ?? false,
      stnb: bestStnb?.v ?? 0,
      stnbVid: BigInt(bestStnb?.vid ?? 0),
      stnbNf: bestStnb?.nf ?? false,
      updateTime: now,
    },
    update: {
      timeMs: bestTime?.v ?? 0,
      timeVid: BigInt(bestTime?.vid ?? 0),
      timeNf: bestTime?.nf ?? false,
      bvs: bestBvs?.v ?? 0,
      bvsVid: BigInt(bestBvs?.vid ?? 0),
      bvsNf: bestBvs?.nf ?? false,
      stnb: bestStnb?.v ?? 0,
      stnbVid: BigInt(bestStnb?.vid ?? 0),
      stnbNf: bestStnb?.nf ?? false,
      updateTime: now,
    },
  });
}

/** 全量重建（幂等）：跑批/对账/首次播种用。三指标各一条窗口查询（PARTITION BY
 *  level, board_3bv 各取 rn=1，同分取 id 小者），TS 合并后整表重写（~400 行）。
 *  重建窗口内有读请求会看到空表瞬间——消费端有 24h 缓存 + revalidateTag 精准打脏，
 *  实际影响可忽略；对账请选低峰期。 */
export async function rebuildSiteBvBest(db: Db = prisma): Promise<{ rows: number }> {
  // ① 时间纪录：运行序无关（全量窗口），每 (level, 3BV) 取 real_time 最小者
  const timeRows = await db.$queryRaw<{ level: string; b3: number; rt: number; vid: bigint; nf: number }[]>`
    SELECT t.level, t.b3, t.rt, t.vid, t.nf FROM (
      SELECT v.level, vi.board_3bv b3, vi.real_time rt, v.id vid, vi.noflag nf,
             ROW_NUMBER() OVER (PARTITION BY v.level, vi.board_3bv ORDER BY vi.real_time ASC, v.id ASC) rn
      FROM video v JOIN video_info vi ON vi.id = v.id
      WHERE v.status = ${VIDEO_STATUS.REVIEWED} AND vi.no_record = 0 AND vi.real_time > 0
        AND v.level IN ('beg','int','exp')
    ) t WHERE t.rn = 1
  `;
  // ② 3BV/s 纪录：×1000 口径取最大；限界 CASE 内联（初 10 / 中高 4）
  const bvsRows = await db.$queryRaw<{ level: string; b3: number; val: number; vid: bigint; nf: number }[]>`
    SELECT t.level, t.b3, t.val, t.vid, t.nf FROM (
      SELECT v.level, vi.board_3bv b3, ROUND(vi.board_3bv * 1000000.0 / vi.real_time) val,
             v.id vid, vi.noflag nf,
             ROW_NUMBER() OVER (PARTITION BY v.level, vi.board_3bv
               ORDER BY ROUND(vi.board_3bv * 1000000.0 / vi.real_time) DESC, v.id ASC) rn
      FROM video v JOIN video_info vi ON vi.id = v.id
      WHERE v.status = ${VIDEO_STATUS.REVIEWED} AND vi.no_record = 0 AND vi.real_time > 0
        AND v.level IN ('beg','int','exp')
        AND vi.board_3bv >= (CASE v.level
          WHEN 'beg' THEN ${MIN_3BV_FOR_3BVS.beg}
          WHEN 'int' THEN ${MIN_3BV_FOR_3BVS.int}
          ELSE ${MIN_3BV_FOR_3BVS.exp} END)
    ) t WHERE t.rn = 1
  `;
  // ③ STNB 纪录：video_metrics.stnb 取最大；限界同上
  const stnbRows = await db.$queryRaw<{ level: string; b3: number; st: number; vid: bigint; nf: number }[]>`
    SELECT t.level, t.b3, t.st, t.vid, t.nf FROM (
      SELECT v.level, vi.board_3bv b3, m.stnb st, v.id vid, vi.noflag nf,
             ROW_NUMBER() OVER (PARTITION BY v.level, vi.board_3bv ORDER BY m.stnb DESC, v.id ASC) rn
      FROM video v JOIN video_info vi ON vi.id = v.id
      JOIN video_metrics m ON m.id = v.id
      WHERE v.status = ${VIDEO_STATUS.REVIEWED} AND vi.no_record = 0 AND m.stnb > 0
        AND v.level IN ('beg','int','exp')
        AND vi.board_3bv >= (CASE v.level
          WHEN 'beg' THEN ${MIN_3BV_FOR_3BVS.beg}
          WHEN 'int' THEN ${MIN_3BV_FOR_3BVS.int}
          ELSE ${MIN_3BV_FOR_3BVS.exp} END)
    ) t WHERE t.rn = 1
  `;

  type Acc = {
    timeMs?: number; timeVid?: bigint; timeNf?: boolean;
    bvs?: number; bvsVid?: bigint; bvsNf?: boolean;
    stnb?: number; stnbVid?: bigint; stnbNf?: boolean;
  };
  const accs = new Map<string, Acc>();
  const key = (lv: string, b3: number) => `${lv}:${b3}`;
  for (const r of timeRows) accs.set(key(r.level, N(r.b3)), { timeMs: N(r.rt), timeVid: r.vid, timeNf: N(r.nf) === 1 });
  for (const r of bvsRows) {
    const a = accs.get(key(r.level, N(r.b3))) ?? {};
    a.bvs = N(r.val); a.bvsVid = r.vid; a.bvsNf = N(r.nf) === 1;
    accs.set(key(r.level, N(r.b3)), a);
  }
  for (const r of stnbRows) {
    const a = accs.get(key(r.level, N(r.b3))) ?? {};
    a.stnb = Number(r.st); a.stnbVid = r.vid; a.stnbNf = N(r.nf) === 1;
    accs.set(key(r.level, N(r.b3)), a);
  }

  const now = BigInt(Math.floor(Date.now() / 1000));
  // DELETE+INSERT 事务化：中断不落半表（2026-12-15 生产判例：部署后表空窗口期
  // 钩子先行写入零星行 → 9 行世界被 24h 共享缓存钉住，beg/int 墙整天缺失）
  const write = async (tx: Db) => {
    await tx.$executeRaw`DELETE FROM site_bv_best`;
    if (accs.size > 0) {
      await tx.siteBvBest.createMany({
        data: [...accs.entries()].map(([k, a]) => {
          const [lv, bvs] = k.split(":");
          return {
            level: lv,
            bv: Number(bvs),
            timeMs: a.timeMs ?? 0,
            timeVid: a.timeVid ?? BigInt(0),
            timeNf: a.timeNf ?? false,
            bvs: a.bvs ?? 0,
            bvsVid: a.bvsVid ?? BigInt(0),
            bvsNf: a.bvsNf ?? false,
            stnb: a.stnb ?? 0,
            stnbVid: a.stnbVid ?? BigInt(0),
            stnbNf: a.stnbNf ?? false,
            updateTime: now,
          };
        }),
      });
    }
  };
  if (db === prisma) {
    await prisma.$transaction(async (tx) => {
      await write(tx);
    });
  } else {
    await write(db);
  }
  return { rows: accs.size };
}

/** 并发重建锁（本模块私有，不与 queries.ts 的 singleFlight 共享注册表——
 *  88c72b4 判例：全局注册表必须按被包装函数隔离）：并发首访只放一个重建，
 *  其余共享同一 Promise，防并发 DELETE×N + createMany 主键冲突 */
let inflightRebuild: Promise<{ rows: number }> | null = null;

export function rebuildSiteBvBestExclusive(): Promise<{ rows: number }> {
  if (!inflightRebuild) {
    inflightRebuild = rebuildSiteBvBest().finally(() => {
      inflightRebuild = null;
    });
  }
  return inflightRebuild;
}

/** 全站 BV 墙读取（缓存回调）：
 *  · 自愈播种：表空**或任一级别零行**时 rebuildSiteBvBestExclusive() 播种一次。
 *    ⚠️ 只判表空不够——2026-12-15 生产判例：部署后指标钩子抢先写入 9 行 exp，
 *    首个墙访客到达时表已非空 → 自愈永不触发 → 9 行世界被 24h 共享缓存钉住，
 *    beg/int 墙整天缺失。级别行数判定：完整重建后三级别必有大量行（每级别每个
 *    BV 组都有关录像），任一为零即视作未完成播种 */
async function fetchSiteBvWall(): Promise<Record<WallLevel, SiteBvWallCell[]>> {
  let rows = await prisma.siteBvBest.findMany();
  const perLevel = new Map<string, number>();
  for (const r of rows) perLevel.set(r.level, (perLevel.get(r.level) ?? 0) + 1);
  const underseeded = LEVELS3.some((lv) => (perLevel.get(lv) ?? 0) === 0);
  if (rows.length === 0 || underseeded) {
    await rebuildSiteBvBestExclusive();
    rows = await prisma.siteBvBest.findMany();
  }

  // 保持者批量补齐（所有纪录盘 vid 一把查；名字可改故不落盘）
  const vids = new Set<bigint>();
  for (const r of rows) {
    if (r.timeVid > 0) vids.add(r.timeVid);
    if (r.bvsVid > 0) vids.add(r.bvsVid);
    if (r.stnbVid > 0) vids.add(r.stnbVid);
  }
  const holders = new Map<number, SiteBvHolder>();
  const vidMeta = new Map<number, { rt: number; b3: number }>();
  if (vids.size > 0) {
    const hs = await prisma.$queryRaw<
      { vid: bigint; uid: bigint; name: string; ename: string; sex: number; et: bigint; vrk: bigint; rt: number | null; b3: number | null }[]
    >`
      SELECT v.id vid, u.id uid, u.chinese_name name, u.english_name ename, u.sex,
             v.exp_time et, v.ranked vrk, vi.real_time rt, vi.board_3bv b3
      FROM video v JOIN \`user\` u ON u.id = v.\`user\`
        LEFT JOIN video_info vi ON vi.id = v.id
      WHERE v.id IN (${Prisma.join([...vids])})
    `;
    for (const h of hs) {
      holders.set(N(h.vid), {
        uid: N(h.uid),
        name: h.name,
        englishName: h.ename ?? "",
        sex: N(h.sex),
        expTime: N(h.et),
        ranked: N(h.vrk) === 1,
      });
      vidMeta.set(N(h.vid), { rt: N(h.rt), b3: N(h.b3) });
    }
  }

  // 评级分位基准（与 fetchUserRecordCurves 同款解析）
  const distRows = await prisma.videoMetricDist.findMany({
    where: { bucket: DIST_BUCKET_ALL },
    select: { level: true, noflag: true, size: true, time: true, bvs: true, stnb: true },
  });
  const dists = new Map<string, { time: number[]; bvs: number[]; stnb: number[] }>();
  for (const d of distRows) {
    if (d.size < MIN_DIST_SIZE) continue;
    const parse = (s: string) => s.split(",").filter((x) => x !== "").map(Number);
    dists.set(`${d.level}:${d.noflag ? 1 : 0}`, { time: parse(d.time), bvs: parse(d.bvs), stnb: parse(d.stnb) });
  }
  const rate = (v: number, arr: number[] | undefined, hib: boolean) =>
    arr && arr.length ? gradeOf(v, arr, hib) : "?";

  const walls: Record<WallLevel, SiteBvWallCell[]> = { beg: [], int: [], exp: [] };
  for (const r of rows) {
    const lv = r.level as WallLevel;
    if (!LEVELS3.includes(lv)) continue;
    // 纪录盘行意外消失（video 删行等）→ 该指标降级为无纪录（holder 缺失不展示）
    const pick = (
      v: number,
      vid: bigint,
      gradeV: number,
      arr: number[] | undefined,
      hib: boolean
    ): { v: number | null; vid: number; grade: string; holder: SiteBvHolder | null } => {
      if (!v || vid <= 0) return { v: null, vid: 0, grade: "", holder: null };
      const holder = holders.get(N(vid)) ?? null;
      if (!holder) return { v: null, vid: 0, grade: "", holder: null };
      return { v, vid: N(vid), grade: rate(gradeV, arr, hib), holder };
    };
    const nft = r.timeNf ? 1 : 0;
    const nfb = r.bvsNf ? 1 : 0;
    const nfs = r.stnbNf ? 1 : 0;
    const t = pick(N(r.timeMs), r.timeVid, N(r.timeMs) / 1000, dists.get(`${lv}:${nft}`)?.time, false);
    const b = pick(N(r.bvs), r.bvsVid, N(r.bvs) / 1000, dists.get(`${lv}:${nfb}`)?.bvs, true);
    const s = pick(Number(r.stnb), r.stnbVid, Number(r.stnb), dists.get(`${lv}:${nfs}`)?.stnb, true);
    walls[lv].push({
      bv: N(r.bv),
      time: t.v,
      timeVid: t.vid,
      timeGrade: t.grade,
      timeHolder: t.holder,
      bvs: b.v,
      bvsVid: b.vid,
      bvsGrade: b.grade,
      bvsHolder: b.holder,
      stnb: (() => {
        // 精确 3 位小数展示值（未舍入公式按纪录盘 3BV+用时算），评级 grade 仍按原 1 位小数分位口径
        if (s.v === null) return null;
        const m = vidMeta.get(s.vid);
        const ex = m ? stnbExactOf(lv, m.b3, m.rt) : 0;
        return ex > 0 ? ex : s.v;
      })(),
      stnbVid: s.vid,
      stnbGrade: s.grade,
      stnbHolder: s.holder,
    });
  }
  for (const lv of LEVELS3) walls[lv].sort((a, b) => a.bv - b.bv);
  return walls;
}

/** 全站 BV 纪录墙（/records 左栏级别筛选配套）：
 *  24h TTL + tag records-bv-wall（审核动作在 review.ts revalidateTag 精准打脏——
 *  落盘表本身即维护好，打脏只是让墙面「审完即新」，不依赖 TTL 兜底）。
 *  ⚠️ 改口径（过滤条件/限界/并列语义/返回包）必须升版本号 v1 → v2。 */
export const getSiteBvWall = unstable_cache(fetchSiteBvWall, ["site-bv-wall-v2"], {
  revalidate: 86400,
  tags: ["records-bv-wall"],
});

/** 页面层消费的类型守卫（级别 key 收窄） */
export const isWallLevel = (lv: string): lv is WallLevel => (LEVELS3 as string[]).includes(lv);

/** VideoLevel 收窄复用（config 的 VideoLevel 与 WallLevel 同集子集） */
export type SiteWallVideoLevel = Extract<VideoLevel, WallLevel>;
