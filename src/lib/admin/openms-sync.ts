// 后台仪表盘「同步开源网录像」KPI 卡数据源（2026-11-10 原为详细状态卡；2026-12-10 张老师定：
// 开源网历史存量同步基本完成，详细监控卡下线，收敛为普通 KPI 卡——本文件随之精简为纯聚合口径）
//
// 数据源 openms_video_map（同步台账）：
//   state: 0=待处理 1=已导入 2=已拒收 3=重试耗尽放弃
//   update_time = 结论落定时刻 → 「今日导入」按它切天（不是录像上传时间）
//   趋势 = state=1 按 update_time 分日（+08:00），近 30 天，末位=今日至今
//
// 挂 unstable_cache 300s（铁律：热点统计必须挂缓存；改逻辑升版本号）。
// 原状态卡的实时细节（双脚本心跳/本轮计数/游标/状态灯）随监控卡一并下线；
// 排查请直接查库或跑批日志。

import { prisma } from "@/lib/db";
import { Prisma } from "@prisma/client";
import { unstable_cache } from "next/cache";
import { dayStart } from "@/lib/admin/stats";

const N = (v: unknown): number => Number(v ?? 0);

export type OpenmsSyncKpi = {
  now: number;
  /** 累计已导入（state=1） */
  imported: number;
  /** 今日落定 state=1 的盘数（按台账结论时刻，不是录像上传时间） */
  importedToday: number;
  /** 待下载队列（state=0） */
  pending: number;
  /** 近 30 天分日导入趋势（+08:00 切天，末位=今日至今） */
  trend: number[];
};

async function aggregate(): Promise<OpenmsSyncKpi> {
  const now = Math.floor(Date.now() / 1000);
  const today0 = dayStart(0);
  const todayIdx = Math.floor((today0 + 28800) / 86400);
  const fromIdx = todayIdx - 29;
  const from = BigInt(fromIdx * 86400 - 28800);

  const [groups, trendRows] = await Promise.all([
    // 台账按 state 分布（state 上有索引，轻量）
    prisma.openmsVideoMap.groupBy({ by: ["state"], _count: { _all: true } }),
    // 分日导入量：参数化聚合（裸拼 SQL 护栏 v2：值一律走占位符）
    prisma
      .$queryRaw<{ idx: number; c: bigint }[]>(
        Prisma.sql`
          SELECT FLOOR((update_time + 28800) / 86400) AS idx, COUNT(*) AS c
          FROM openms_video_map
          WHERE state = 1 AND update_time >= ${from}
          GROUP BY idx
        `
      )
      .catch(() => []),
  ]);

  const byState = new Map(groups.map((g) => [g.state, g._count._all]));
  const dayMap = new Map(trendRows.map((r) => [N(r.idx), N(r.c)]));
  const trend: number[] = [];
  for (let i = 0; i < 30; i++) trend.push(dayMap.get(fromIdx + i) ?? 0);

  return {
    now,
    imported: byState.get(1) ?? 0,
    // 今日数 = 趋势末位（同一段聚合，避免重复查询）
    importedToday: trend[29],
    pending: byState.get(0) ?? 0,
    trend,
  };
}

/** 缓存版（铁律：热点统计挂 unstable_cache） */
export const getOpenmsSyncKpi = unstable_cache(aggregate, ["admin-openms-kpi", "v1"], {
  revalidate: 300,
});
