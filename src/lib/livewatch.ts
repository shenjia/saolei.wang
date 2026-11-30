// 旁观活跃值口径——**服务端单一来源**（2026-11-30 张老师定）：
//   · 旁观练习每看满 1 分钟记 1 点活跃值，并入活跃榜「观看」列（watch_points）
//   · 同时开 N 个直播一分钟只记 1 点（分钟桶幂等，见表 user_live_watch_minute）
//   · 自己旁观自己不计
//   · **每日封顶 LIVE_WATCH_DAILY_CAP 点**（防挂机刷：挂一整天理论上限 1440，封顶后收益停住）
//
// 封顶两层（缺一不可）：
//   ① 路由层（/api/track/live-watch）：当日分钟行数 ≥ 上限 → 拒记 `{capped:true}`，省存储
//   ② 聚合层（活跃快照 useractivity.ts / 今日活跃值 practice.ts）：近 7 日按日 SUM 后
//      每日 LEAST(…, 上限) 再相加——即便路由层被并发绕过多落了行，计分也恒 ≤ 上限。
//      聚合层是**计分权威**，路由层只是省存储的前置闸。
//
// ⚠️ 本文件含 prisma 查询，**仅服务端 import**；客户端若需上限常量/文案，另起无依赖文件。

/** 每日旁观点上限（+08:00 自然日） */
export const LIVE_WATCH_DAILY_CAP = 300;

/** 某用户当日已记的旁观分钟数（走 (day, user_id) 索引点查） */
export async function getLiveWatchTodayCount(uid: number, day: number): Promise<number> {
  const { prisma } = await import("./db");
  const rows = await prisma.$queryRawUnsafe<{ c: bigint | number }[]>(
    `SELECT COUNT(*) c FROM user_live_watch_minute WHERE day = ? AND user_id = ?`,
    day,
    BigInt(uid),
  );
  return Number(rows[0]?.c ?? 0);
}
