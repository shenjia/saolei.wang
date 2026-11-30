// 搜索统计（2026-12-01 张老师定）：仪表盘「今日搜索」KPI + /admin/search 搜索数据页。
// 数据源 search_log（GlobalSearch settle 防抖落行，见 schema.prisma SearchLog 头注与
// GlobalSearch.tsx 落盘段）。口径：
// · 一次搜索 = search_log 一行；使用人数 = 去重 user_id（回填 target 的 updateMany 不产生新行）
// · 同比 = 上周同一日同时段（逐行精确窗口，与 PV/UV / 今日胜负同构）
// · 趋势聚合挂 unstable_cache 300s（铁律：热点统计必须挂缓存；改逻辑升版本号）
// · Top10（关键词 / 用户）范围由 /admin/search ?range=1|7 指定（2026-12-01 张老师：
//   今天/7天，默认今天；张老师未要 30 天档，不设）
// · 最近搜索列表 = 轻量查询实时取，按 create_time desc 排（从新到旧），分页 50 条/页
// · 玩家名展示口径：中文名优先，退英文名，再退 #id（与 vsstats 同款表达式）

import { prisma } from "@/lib/db";
import { Prisma } from "@prisma/client";
import { unstable_cache } from "next/cache";
import { dayStart } from "@/lib/admin/stats";

const N = (v: unknown): number => Number(v ?? 0);

// ---------- KPI 概览（趋势挂 300s 缓存） ----------

export interface SearchOverview {
  now: number;
  /** 今日搜索次数 / 使用人数（去重 user_id） */
  today: number; todayUsers: number;
  /** 上周同一日同时段（同比基数） */
  lastWeek: number;
  /** 今日预估全天（与同比同构外推）；null = 上周同日无数据 */
  todayEst: number | null;
  /** 近 30 天合计 */
  d30: number;
  /** 近 30 天分日趋势（+08:00 切天，末位=今日至今） */
  trend: number[];
  /** 趋势 x 轴日期（与 trend 对齐；RSC 禁 Date.now()，日期在聚合层生成） */
  dates: string[];
}

async function aggregate(): Promise<SearchOverview> {
  const now = Math.floor(Date.now() / 1000);
  const today0 = dayStart(0);
  const todayIdx = Math.floor((today0 + 28800) / 86400);
  const fromIdx = todayIdx - 29;
  const from = BigInt(fromIdx * 86400 - 28800);
  const lastWeek0 = today0 - 7 * 86400;
  const lastWeekEnd = now - 7 * 86400;

  const rows = await prisma.searchLog.findMany({
    where: { createTime: { gte: from } },
    select: { createTime: true, userId: true },
  });

  const dayMap = new Map<number, number>();
  const searchers = new Set<string>(); // 今日使用人数去重
  let today = 0;
  let lastWeek = 0;
  for (const r of rows) {
    const t = N(r.createTime);
    const idx = Math.floor((t + 28800) / 86400);
    dayMap.set(idx, (dayMap.get(idx) ?? 0) + 1);
    if (t >= today0) {
      today += 1;
      searchers.add(String(N(r.userId)));
    }
    if (t >= lastWeek0 && t < lastWeekEnd) lastWeek += 1;
  }
  const trend: number[] = [];
  const dates: string[] = [];
  for (let i = 0; i < 30; i++) {
    trend.push(dayMap.get(fromIdx + i) ?? 0);
    dates.push(new Date((fromIdx + i) * 86400000).toISOString().slice(0, 10));
  }

  // 今日预估全天：今日至今 × 上周同日全天 / 上周同日同时段（与 PV 同构）
  const lastWeekFull = dayMap.get(todayIdx - 7) ?? 0;
  const todayEst =
    lastWeek > 0 && lastWeekFull > 0
      ? Math.max(today, Math.round((today * lastWeekFull) / lastWeek))
      : null;

  return {
    now,
    today,
    todayUsers: searchers.size,
    lastWeek,
    todayEst,
    d30: trend.reduce((a, b) => a + b, 0),
    trend,
    dates,
  };
}

/** 缓存版（铁律：热点统计挂 unstable_cache） */
export const getSearchOverview = unstable_cache(aggregate, ["admin-search-log", "v1"], {
  revalidate: 300,
});

// ---------- Top10（关键词 / 用户，范围 days=1|7，页面默认今天） ----------

/** 展示名表达式（中文名优先 → 英文名 → #id；alias 固定 u，内联一致） */
const NAME_EXPR = `COALESCE(NULLIF(u.chinese_name, ''), NULLIF(u.english_name, ''), CONCAT('#', u.id))`;

export interface TopKeyword {
  keyword: string;
  count: number;
}

export async function getTopKeywords(days = 1): Promise<TopKeyword[]> {
  const from = BigInt(dayStart(days - 1));
  const rows = await prisma
    .$queryRaw<{ keyword: string; c: bigint }[]>(
      // 值走参数化（${from}），无外部输入拼 SQL
      Prisma.sql`
        SELECT keyword, COUNT(*) AS c
        FROM search_log
        WHERE create_time >= ${from}
        GROUP BY keyword
        ORDER BY c DESC, keyword ASC LIMIT 10
      `
    )
    .catch(() => []);
  return rows.map((r) => ({ keyword: r.keyword, count: N(r.c) }));
}

export interface TopSearchUser {
  uid: number;
  name: string;
  count: number;
}

export async function getTopSearchUsers(days = 1): Promise<TopSearchUser[]> {
  const from = BigInt(dayStart(days - 1));
  const rows = await prisma
    .$queryRaw<{ uid: bigint; name: string; c: bigint }[]>(
      Prisma.sql`
        SELECT l.user_id AS uid, ${Prisma.raw(NAME_EXPR)} AS name, COUNT(*) AS c
        FROM search_log l JOIN \`user\` u ON u.id = l.user_id
        WHERE l.create_time >= ${from}
        GROUP BY l.user_id, u.chinese_name, u.english_name, u.id
        ORDER BY c DESC, uid ASC LIMIT 10
      `
    )
    .catch(() => []);
  return rows.map((r) => ({ uid: N(r.uid), name: r.name, count: N(r.c) }));
}

// ---------- 最近搜索列表（从新到旧，分页 50 条/页） ----------

export interface SearchLogRow {
  id: number;
  /** 搜索时刻 Unix 秒 */
  time: number;
  keyword: string;
  /** all=全量搜索 user=只搜玩家 */
  scope: string;
  /** 跳转目标页（站内路径；null=未跳转） */
  target: string | null;
  uid: number;
  uname: string;
}

export async function getRecentSearches(
  page = 1,
  pageSize = 50
): Promise<{ rows: SearchLogRow[]; total: number; pageSize: number }> {
  const offset = (Math.max(1, page) - 1) * pageSize;
  const [rows, cnt] = await Promise.all([
    prisma
      .$queryRaw<{
        id: bigint; create_time: bigint; keyword: string; scope: string;
        target: string | null; uid: bigint; uname: string;
      }[]>(
        Prisma.sql`
          SELECT l.id, l.create_time, l.keyword, l.scope, l.target, l.user_id AS uid,
                 ${Prisma.raw(NAME_EXPR)} AS uname
          FROM search_log l JOIN \`user\` u ON u.id = l.user_id
          ORDER BY l.create_time DESC, l.id DESC LIMIT ${pageSize} OFFSET ${offset}
        `
      )
      .catch(() => []),
    // 总数（COUNT 走主键索引，轻量）
    prisma
      .$queryRaw<{ c: bigint }[]>(Prisma.sql`SELECT COUNT(*) AS c FROM search_log`)
      .then((r) => N(r[0]?.c))
      .catch(() => 0),
  ]);
  return {
    total: cnt,
    pageSize,
    rows: rows.map((r) => ({
      id: N(r.id),
      time: N(r.create_time),
      keyword: r.keyword,
      scope: r.scope,
      target: r.target,
      uid: N(r.uid),
      uname: r.uname,
    })),
  };
}
