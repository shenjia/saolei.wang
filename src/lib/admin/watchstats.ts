// 旁观统计（2026-11-30 张老师定）：仪表盘「今日旁观」KPI「X局 / Y人观看」。
// 数据源 watch_daily（旁观页引擎 onEnd 落行，见 /api/track/watched）。口径：
// · X = 当日全站看完局数（SUM plays）；Y = 当日去重观众数（COUNT 行，按观众去重——
//   2026-11-30 张老师定，与「今日练习 N 人参与」同构）
// · 同比 = 上周同一日同时段：watch_daily 是日汇总无逐局时刻，取「上周日全天 × 今日已过
//   时长占比」线性折算（与 traffic.ts practice 同构；PV/UV 的逐行精确窗口此处不适用）
// · 今日预估全天：today × 上周同日全天 / 上周同时段折算值；null = 上周同日无数据
//   （折算基数与外推互为倒数，实际恒等于 today × 86400/已过秒数，口径与 foot 同比一致）
// · foot 追加两行时长口径（2026-11-30 张老师定，16:45 由「主值换时长」改版回退而来：
//   主值仍局数，时长只在同比下方显示「总计N分钟 / 平均N分钟」，不显示小时）——
//   数据源 user_live_watch_minute 分钟桶（每用户每分钟幂等一行，天然去重多标签页，
//   每日单人封顶 300 分钟），只取当日 COUNT + DISTINCT user_id；平均 = 总分钟 ÷ 分钟桶
//   去重观众（看满 1 分钟才计，与总计同源）
// · 趋势聚合挂 unstable_cache 300s（铁律：热点统计必须挂缓存；改逻辑升版本号）
// · 起记日 2026-11-30：此前无数据，首周趋势线前段恒 0、同比恒「暂无」属正常

import { prisma } from "@/lib/db";
import { unstable_cache } from "next/cache";
import { dayStart } from "@/lib/admin/stats";

const N = (v: bigint | number | null | undefined): number => Number(v ?? 0);

export interface WatchedOverview {
  now: number;
  /** 今日看完局数 / 去重观众数 */
  today: number; todayUsers: number;
  /** 上周同一日同时段（线性折算，同比基数） */
  lastWeek: number;
  /** 今日预估全天（与同比同构外推）；null = 上周同日无数据 */
  todayEst: number | null;
  /** 近 30 天合计 */
  d30: number;
  /** 近 30 天分日趋势（+08:00 切天，末位=今日至今） */
  trend: number[];
  /** 近 30 天分日去重观众（与 trend 对齐，预留给后续扩展） */
  trendUsers: number[];
  /** 今日旁观总时长（分钟桶 COUNT，foot「总计N分钟」） */
  todayMinutes: number;
  /** 今日分钟桶去重观众（foot「平均N分钟」分母） */
  todayMinUsers: number;
}

async function aggregate(): Promise<WatchedOverview> {
  const now = Math.floor(Date.now() / 1000);
  const today0 = dayStart(0);
  const d30 = dayStart(29);
  const todayIdx = Math.floor((today0 + 28800) / 86400);
  const fromIdx = Math.floor((d30 + 28800) / 86400);
  const lastWeekIdx = todayIdx - 7;

  // 只取 30 天窗口（走 (day, user_id) 覆盖索引）；plays/user_id 在叶子，零回表
  const rows = await prisma.$queryRaw<Array<{ day: bigint; user_id: bigint; plays: bigint }>>`
    SELECT day, user_id, plays FROM watch_daily WHERE day >= ${fromIdx}
  `;

  const dayPlays = new Map<number, number>();
  const dayUsers = new Map<number, Set<string>>();
  for (const r of rows) {
    const idx = N(r.day);
    dayPlays.set(idx, (dayPlays.get(idx) ?? 0) + N(r.plays));
    let set = dayUsers.get(idx);
    if (!set) {
      set = new Set();
      dayUsers.set(idx, set);
    }
    set.add(String(N(r.user_id)));
  }

  const trend: number[] = [];
  const trendUsers: number[] = [];
  for (let i = 0; i < 30; i++) {
    trend.push(dayPlays.get(fromIdx + i) ?? 0);
    trendUsers.push(dayUsers.get(fromIdx + i)?.size ?? 0);
  }
  const today = trend[29];

  // 同比折算：上周同日全天 × 今日已过时长占比（now 恒 ≥ today0，比例 ∈ (0,1]）
  const lastWeekFull = dayPlays.get(lastWeekIdx) ?? 0;
  const lastWeek = Math.round(lastWeekFull * ((now - today0) / 86400));
  const todayEst =
    lastWeekFull > 0 && lastWeek > 0
      ? Math.max(today, Math.round((today * lastWeekFull) / lastWeek))
      : null;

  // 今日时长口径（foot 两行）：当日分钟桶点查，走 (day, user_id) 覆盖索引，零回表
  const minRows = await prisma.$queryRaw<Array<{ c: bigint; u: bigint }>>`
    SELECT COUNT(*) c, COUNT(DISTINCT user_id) u
    FROM user_live_watch_minute WHERE day = ${todayIdx}
  `;

  return {
    now,
    today,
    todayUsers: dayUsers.get(todayIdx)?.size ?? 0,
    lastWeek,
    todayEst,
    d30: trend.reduce((a, b) => a + b, 0),
    trend,
    trendUsers,
    todayMinutes: N(minRows[0]?.c),
    todayMinUsers: N(minRows[0]?.u),
  };
}

/** 缓存版（铁律：热点统计挂 unstable_cache；改聚合逻辑必须升 key 版本号） */
export const getWatchedOverview = unstable_cache(aggregate, ["admin-watched", "v3"], {
  revalidate: 300,
});
