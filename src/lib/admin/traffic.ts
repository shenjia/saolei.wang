// 后台流量统计（2026-10-16 仪表盘 UV/PV，参考 01xue.com /api/admin/stats/overview；
// 2026-10-26 张老师定：同比基数为「上周同一日同时段」，避免 weekday/weekend 流量差异干扰；
// 2026-11-01 张老师定：剔除「零行为」爬虫访客 + 新增 API 调用量聚合）
//
// 口径约定（与 stats.ts 一致）：
// · page_view.create_time 为 Unix 秒；「按天」聚合一律 +08:00 切天（FLOOR((t+28800)/86400)），
//   不依赖服务器时区。
// · PV = page_view 行数（排除 isAdmin）；UV = 按日去重 visitorId。
// · 爬虫剔除（2026-11-01）：假 UA 分布式爬虫不存 cookie，每次请求生成新 vid，当日全部 PV
//   无 dwell 回写也无点击（真人 dwell 覆盖率 ~96%，爬虫 ≈ 0%），把 UV 刷高数倍。
//   按「访客×日」判：该访客当日所有 PV 零 dwell 且零 click → 判爬虫剔除。
//   宽限窗 30 分钟：dwell 要等离开页面才回写，近期行无法判定一律保留，
//   故「今日」最多含半小时内的未判定爬虫（≈十几个 UV），随缓存刷新收敛。
// · 伪装流量剔除（2026-11-05 张老师定，v14）：新版刷量会执行 JS 回写极短 dwell
//   逃过上一条——特征是 referrer 全 direct（无站内跳转行）、当日累计 dwell<10s、
//   全程零点击。生产实证（11-04/11-05 落地 /video 的刷量）：96% dwell<10s、
//   661/670 会话单页、点击率 2%，占当日 UV 一半。真人「直达短停 8 秒即走」会被
//   误伤剔除，属拍板接受的可接受代价；访客当日只要有一点站内跳转/点击/足量
//   停留即整访客保留。宽限窗语义同上。
// · 同比口径：今日 00:00~取数时刻 vs 上周同一日 00:00~上周同一时刻（窗口秒数对齐）；
//   缓存 300s，「此刻」最多滞后 5 分钟。
// · 30 天流水一次拉全量内存聚合（个人站量级，上线初期即全量）。
// · 整个聚合挂 unstable_cache 300s（铁律：热点统计必须挂缓存；改查询逻辑必须升版本号）。

import { prisma } from "@/lib/db";
import { unstable_cache } from "next/cache";
import { dayStart } from "@/lib/admin/stats";

const N = (v: bigint | number | null | undefined): number => Number(v ?? 0);

// ---------- 类型 ----------

export interface TrafficHit {
  label: string;
  path: string;
  /** 录像级别（beg/int/exp，metaFor 补齐） */
  level: string;
  pv: number;
  uv: number;
}

export interface ExitPage {
  path: string;
  pv: number;
  exits: number;
  /** 退出率（0-1）；PV < 5 不入榜，避免小样本噪声 */
  exitRate: number;
  /** 有停留数据的退出数（覆盖率 = covered/exits） */
  covered: number;
  /** 中位停留毫秒（null = 无样本） */
  medianMs: number | null;
  /** 中位滚动深度 0-100 */
  medianScrollPct: number | null;
  /** 无交互占比（有停留样本中 clicked=false 的比例，%） */
  noClickPct: number | null;
  /** 流失诊断 */
  diagnosis: { type: DiagnosisType; label: string; hint: string };
}

export type DiagnosisType = "bounce" | "shallow" | "read_leave" | "normal" | "collecting";

const DIAGNOSIS: Record<DiagnosisType, { label: string; hint: string }> = {
  bounce: { label: "秒退为主", hint: "≥半数访客 10 秒内离开 → 查首屏/标题与流量来源是否匹配" },
  shallow: { label: "浅读离开", hint: "滚动深度低 → 核心内容没被看到，精简首屏、关键信息前置" },
  read_leave: { label: "看完即走", hint: "读完且无点击 → 内容 OK 但缺下一步，强化导流" },
  normal: { label: "阅读后离开", hint: "停留与滚动正常，属内容页自然行为" },
  collecting: { label: "数据积累中", hint: "停留埋点覆盖不足，需几天积累后才能诊断" },
};

export interface TrafficOverview {
  /** 取数时刻（Unix 秒） */
  now: number;
  today: { pv: number; uv: number };
  /** 今日预估全天（2026-11-02 张老师定）：同比外推法——
   *  今日至今 × 上周同日全天 / 上周同日同时段；null = 上周同时段无数据不可估 */
  todayEst: { pv: number | null; uv: number | null };
  /** 昨日全天 PV（趋势图当日桶，保留给未来用） */
  yesterdayFull: { pv: number; uv: number };
  /** 上周同一日同时段（上周同一日 00:00 ~ 上周 now 同一时刻，同比基数） */
  lastWeek: { pv: number; uv: number };
  d30: { pv: number; uv: number };
  /** 近 30 天分日趋势（+08:00 切天，与业务趋势同 x 轴） */
  trend: { dates: string[]; pv: number[]; uv: number[] };
  /** 近 30 天入口来源 Top（外站域名 + direct，不含 internal） */
  referrers: { source: string; visits: number }[];
  /** 落地页 Top（会话首条 PV 且来源非站内；/video/:id 归类过滤 ID；三档） */
  entryPages: { today: { path: string; entries: number }[]; d7: { path: string; entries: number }[]; d30: { path: string; entries: number }[] };
  /** 访问页 Top（2026-11-11 张老师定：近 7 天全站页面 PV，按去参数裸 URI 聚合，
   *  /video/:id 归类过滤 ID；uv 为该页去重访客数） */
  topPages: { path: string; pv: number; uv: number }[];
  /** 近 30 天设备分布 */
  devices: { uaClass: string; pv: number }[];
  /** 活跃玩家：登录态访问去重用户（trend 为分日去重数，与 trend.dates 对齐） */
  active: { today: number; yesterday: number; d7: number; d30: number; trend: number[] };
  /** 练习局数（practice_daily 日汇总，2026-10-16 起；胜/负都记，trend 为分日局数；
   *  users 为去重玩家数——登录态去重 user_id，游客局并入「人次」口径（ip+ua 不可靠，不强行去重）；
   *  lastWeek 为上周同一日同时段练习局数（同比基数，与其他 KPI 同构）；
   *  todayLevels 为今日初/中/高局数（2026-10-27 加级别列起记，历史日期三列恒 0，
   *  自定义盘只进 today 总数不进三列——「自」占比=total-三项差额） */
  practice: {
    today: number; todayUsers: number;
    yesterday: number; yesterdayUsers: number;
    lastWeek: number;
    /** 今日预估全天局数（2026-11-02）：与同比同构的线性外推（today × 上周同日全天 / 上周同时段折算值）；
     *  practice_daily 是日汇总无逐盘时刻，只能线性折算；null = 上周同日无数据 */
    todayEst: number | null;
    d30: number; d30Users: number;
    trend: number[]; trendUsers: number[];
    todayLevels: { beg: number; int: number; exp: number };
  };
  // VS 对决统计（2026-11-11 张老师定「今日胜负」KPI）已迁独立数据源 vs_duel
  // 权威表（/vs/:id 页落行，带比分/结果），见 lib/admin/vsstats.ts——
  // 不再走 page_view 埋点口径（本聚合是对「访问」的统计，对决是业务事件）
  /** 高流失页（会话末页占该页 PV 比；录像详情页看完即走正常，排除；三档） */
  exits: { today: ExitPage[]; d7: ExitPage[]; d30: ExitPage[] };
  /** 高粘性页（2026-12-01 张老师定）：近 7 天用户平均停留时长最多的页面 Top10——
   *  分母=有 dwell 回写的 PV（真人 dwell 覆盖率 ~96%），covered<5 的小样本不入榜 */
  sticky: { path: string; pv: number; avgMs: number; covered: number }[];
  /** 热门录像页（/video/:id 三档 Top 10，带玩家名/级别） */
  topVideos: { today: TrafficHit[]; d7: TrafficHit[]; d30: TrafficHit[] };
}

// ---------- 工具 ----------

/** /video/123 → /video/:id（topVideos 分组仍按数字 ID，用 VIDEO_RE） */

const VIDEO_RE = /^\/video\/(\d+)$/;

/** 动态 ID 路由归类（2026-11-11 张老师点名 /user/:id；访问页/落地页/流失聚合共用，
 *  把自增 ID 归并成占位符；称号/军衔名等语义段不动） */
const normalizePath = (p: string): string =>
  p
    .replace(/^\/video\/(\d+)$/, "/video/:id")
    .replace(/^\/video\/download\/(\d+)$/, "/video/download/:id")
    .replace(/^\/user\/(\d+)$/, "/user/:id")
    .replace(/^\/bbs\/(\d+)$/, "/bbs/:id")
    .replace(/^\/bbs\/edit\/(\d+)$/, "/bbs/edit/:id")
    .replace(/^\/vs\/(\d+)\/(\d+)$/, "/vs/:id/:bid")
    .replace(/^\/vs\/(\d+)$/, "/vs/:id");

const DEVICE_NAMES: Record<string, string> = {
  desktop: "桌面端",
  mobile: "手机",
  tablet: "平板",
  bot: "爬虫",
  unknown: "未知",
};

const REFERRER_NAMES: Record<string, string> = {
  direct: "直接访问",
  internal: "站内跳转",
};

const median = (nums: number[]): number | null => {
  if (nums.length === 0) return null;
  const a = [...nums].sort((x, y) => x - y);
  const mid = a.length >> 1;
  return a.length % 2 ? a[mid] : Math.round((a[mid - 1] + a[mid]) / 2);
};

// ---------- 聚合主体 ----------

async function aggregate(): Promise<TrafficOverview> {
  const now = Math.floor(Date.now() / 1000);
  const today0 = dayStart(0);
  const yesterday0 = dayStart(1);
  const lastWeek0 = today0 - 7 * 86400;
  const d7 = dayStart(6);
  const d30 = dayStart(29);
  // 同比窗口右端点：上周此刻（今日已过窗口 [today0, now) 对应上周 [lastWeek0, now-7*86400)）
  const lastWeekEnd = now - 7 * 86400;

  // 管理员自己的浏览剔除，避免污染 UV/PV/来源/入口/流失
  // 2026-10-23 补：爬虫行一并剔除——meta-externalagent 等 AI 爬虫不存 cookie，
  // 每次请求一个新 vid，把 UV 刷爆（当天 2841 行 bot = 2841 个假 UV）；track 端
  // 已同时改为 bot 不落库，此处过滤兜住历史行。设备分布同理不再计入爬虫。
  // 练习计数走 practice_daily 日汇总表（2026-10-22 张老师定：不逐盘落行；
  // 每人每日一行 UPSERT，游客并入 user_id=0），与 page_view 并行
  const [rows, practiceRows] = await Promise.all([
    prisma.pageView.findMany({
      where: { isAdmin: false, uaClass: { not: "bot" }, createTime: { gte: d30 } },
      select: {
        path: true,
        visitorId: true,
        referrer: true,
        isEntry: true,
        sessionId: true,
        uaClass: true,
        userId: true,
        dwellMs: true,
        scrollPct: true,
        clicked: true,
        createTime: true,
      },
    }),
    prisma.$queryRaw<Array<{ day: bigint; user_id: bigint; plays: bigint; wins: bigint; beg: bigint; intg: bigint; exp: bigint }>>`
      SELECT day, user_id, plays, wins, plays_beg AS beg, plays_int AS intg, plays_exp AS exp
      FROM practice_daily
      WHERE day >= ${Math.floor((d30 + 28800) / 86400)}
    `,
  ]);

  // ---- 分日趋势 + 今日/昨日 ----
  const fromIdx = Math.floor((d30 + 28800) / 86400);
  const todayIdx = Math.floor((today0 + 28800) / 86400);
  const trendMap = new Map<number, { pv: number; uv: Set<string> }>();
  for (let i = 0; i < 30; i++) trendMap.set(fromIdx + i, { pv: 0, uv: new Set() });

  const todayUv = new Set<string>();
  const lastWeekUv = new Set<string>();
  const yesterdayFullUv = new Set<string>();
  const d30Uv = new Set<string>();
  // 上周同一日同时段 PV（[lastWeek0, lastWeekEnd) 计数；今日 PV 沿用 trendMap 当日桶=今日至今）
  let lastWeekSamePv = 0;
  const refMap = new Map<string, number>();
  const deviceMap = new Map<string, number>();
  const entryToday = new Map<string, number>();
  const entryD7 = new Map<string, number>();
  const entryD30 = new Map<string, number>();
  const videoPvToday = new Map<string, { pv: number; uv: Set<string> }>();
  const videoPvD7 = new Map<string, { pv: number; uv: Set<string> }>();
  const videoPvD30 = new Map<string, { pv: number; uv: Set<string> }>();
  // 访问页 Top（近 7 天，按去参数裸 URI + /video/:id 归类聚合）
  const pageTopD7 = new Map<string, { pv: number; uv: Set<string> }>();
  // 高粘性页（近 7 天）：按裸 URI 聚合 dwell 总量与有 dwell 样本数（均值口径）
  const stickyD7 = new Map<string, { pv: number; dwell: number; covered: number }>();
  // 活跃玩家（登录态访问用户）：分日去重 + 各档期去重
  const activeMap = new Map<number, Set<string>>();
  const todayActive = new Set<string>();
  const yesterdayActive = new Set<string>();
  const d7Active = new Set<string>();
  const d30Active = new Set<string>();
  // 练习计数（practice_daily 日汇总行）：分日局数 + 分日去重玩家 + 各档期。
  // day 序号与 +08:00 切天一致；user_id=0 为游客聚合行（计入局数、不计「位」）
  const yesterdayIdx = Math.floor((yesterday0 + 28800) / 86400);
  const practiceMap = new Map<number, number>();
  const practiceUserMap = new Map<number, Set<string>>();
  // 上周同一日全天盘数（同比折算基数；行集只覆盖近 30 天，上周同日恒在范围内）
  const practiceLastWeekMap = new Map<number, number>();
  let practiceToday = 0;
  let practiceYesterday = 0;
  // 上周同一日同时段练习局数（同比基数）：上周日全天盘数 × (今日已过秒数/86400) 折算——
  // practice_daily 是日汇总无逐盘时刻，取「同时段占比折算」近似（与 PV/UV 的逐行精确窗口不同）
  let practiceLastWeek = 0;
  // 今日级别局数（2026-10-27 起记；含游客行——与 practiceToday 同分母口径）
  const todayLevels = { beg: 0, int: 0, exp: 0 };
  const todayPracticeUsers = new Set<string>();
  const yesterdayPracticeUsers = new Set<string>();
  const d30PracticeUsers = new Set<string>();
  const lastWeekIdx = Math.floor((lastWeek0 + 28800) / 86400); // 上周同一日的 day 桶
  for (const p of practiceRows) {
    const idx = N(p.day);
    const plays = N(p.plays);
    practiceMap.set(idx, (practiceMap.get(idx) ?? 0) + plays);
    if (idx === lastWeekIdx) practiceLastWeekMap.set(idx, (practiceLastWeekMap.get(idx) ?? 0) + plays);
    const uid = N(p.user_id);
    if (uid > 0) {
      const key = String(uid);
      let set = practiceUserMap.get(idx);
      if (!set) {
        set = new Set();
        practiceUserMap.set(idx, set);
      }
      set.add(key);
      d30PracticeUsers.add(key);
      if (idx === todayIdx) todayPracticeUsers.add(key);
      else if (idx === yesterdayIdx) yesterdayPracticeUsers.add(key);
    }
    if (idx === todayIdx) {
      practiceToday += plays;
      todayLevels.beg += N(p.beg);
      todayLevels.int += N(p.intg);
      todayLevels.exp += N(p.exp);
    }
    else if (idx === yesterdayIdx) practiceYesterday += plays;
  }
  // 同比折算：上周同日全天 × 今日已过时长占比（now 恒 ≥ today0，比例 ∈ (0,1]）
  const lastWeekFull = practiceLastWeekMap.get(lastWeekIdx) ?? 0;
  practiceLastWeek = Math.round(lastWeekFull * ((now - today0) / 86400));
  // 练习预估全天（2026-11-02）：与同比同构——today × 上周同日全天 / 上周同时段折算值；
  // 折算基数为线性，外推也恒为线性（today × 86400/已过秒数），口径与 foot 同比一致
  const practiceTodayEst =
    lastWeekFull > 0 && practiceLastWeek > 0
      ? Math.max(practiceToday, Math.round((practiceToday * lastWeekFull) / practiceLastWeek))
      : null;

  // 按时间序处理（流失统计取会话末页依赖顺序）
  const sorted = [...rows].sort((a, b) => N(a.createTime) - N(b.createTime));

  // ---- 爬虫/伪装流量剔除（2026-11-01 首版 + 2026-11-05 升级，口径见文件头）----
  // 两层口径都按「访客×日」聚合，且只对最近一条 PV 已超出 30min 宽限窗的访客生效：
  // ① 零行为：当日累计 dwell=0 且零点击；② 伪装流量：累计 dwell<10s、零点击、
  // 且当日没有任何站内跳转行（referral 全 direct）。两条都不命中 → 整访客保留。
  const BEHAVIOR_GRACE = 30 * 60;
  const FAKE_DWELL_MS = 10_000;
  const graceCut = now - BEHAVIOR_GRACE;
  const vdAgg = new Map<
    string,
    { dwell: number; clicked: boolean; internal: boolean; latest: number }
  >();
  for (const r of rows) {
    const t = N(r.createTime);
    const key = `${r.visitorId}|${Math.floor((t + 28800) / 86400)}`;
    let a = vdAgg.get(key);
    if (!a) {
      a = { dwell: 0, clicked: false, internal: false, latest: 0 };
      vdAgg.set(key, a);
    }
    a.dwell += r.dwellMs ?? 0;
    if (r.clicked) a.clicked = true;
    if (r.referrer === "internal") a.internal = true;
    if (t > a.latest) a.latest = t;
  }
  const fake = new Set<string>();
  for (const [key, a] of vdAgg) {
    if (a.latest < graceCut && a.dwell < FAKE_DWELL_MS && !a.clicked && !a.internal) {
      fake.add(key);
    }
  }
  const real = sorted.filter((r) => {
    const t = N(r.createTime);
    if (t >= graceCut) return true; // 宽限窗内无法判定，保留
    return !fake.has(`${r.visitorId}|${Math.floor((t + 28800) / 86400)}`);
  });

  for (const r of real) {
    const t = N(r.createTime);
    const idx = Math.floor((t + 28800) / 86400);
    const bucket = trendMap.get(idx);
    if (bucket) {
      bucket.pv += 1;
      bucket.uv.add(r.visitorId);
    }
    d30Uv.add(r.visitorId);
    if (t >= today0) todayUv.add(r.visitorId);
    else if (t >= yesterday0) yesterdayFullUv.add(r.visitorId);
    if (t >= lastWeek0 && t < lastWeekEnd) {
      lastWeekUv.add(r.visitorId);
      lastWeekSamePv += 1;
    }

    if (r.userId) {
      const uid = String(N(r.userId));
      let set = activeMap.get(idx);
      if (!set) {
        set = new Set();
        activeMap.set(idx, set);
      }
      set.add(uid);
      d30Active.add(uid);
      if (t >= d7) d7Active.add(uid);
      if (t >= today0) todayActive.add(uid);
      else if (t >= yesterday0) yesterdayActive.add(uid);
    }

    if (r.referrer && r.referrer !== "internal") {
      refMap.set(r.referrer, (refMap.get(r.referrer) ?? 0) + 1);
    }
    if (r.isEntry && r.referrer && r.referrer !== "internal") {
      const np = normalizePath(r.path);
      entryD30.set(np, (entryD30.get(np) ?? 0) + 1);
      if (t >= d7) entryD7.set(np, (entryD7.get(np) ?? 0) + 1);
      if (t >= today0) entryToday.set(np, (entryToday.get(np) ?? 0) + 1);
    }
    if (r.uaClass) {
      deviceMap.set(r.uaClass, (deviceMap.get(r.uaClass) ?? 0) + 1);
    }

    // 访问页 Top（近 7 天）：path 落库时已剥查询串，此处再 /video/:id 归类
    if (t >= d7) {
      const np = normalizePath(r.path);
      let pg = pageTopD7.get(np);
      if (!pg) {
        pg = { pv: 0, uv: new Set() };
        pageTopD7.set(np, pg);
      }
      pg.pv += 1;
      pg.uv.add(r.visitorId);
      // 高粘性页：同窗口累计 dwell（有回写才算样本，dwellMs=null 是还没离开的行）
      let st = stickyD7.get(np);
      if (!st) {
        st = { pv: 0, dwell: 0, covered: 0 };
        stickyD7.set(np, st);
      }
      st.pv += 1;
      if (r.dwellMs !== null) {
        st.dwell += r.dwellMs;
        st.covered += 1;
      }
    }

    const m = r.path.match(VIDEO_RE);
    if (m) {
      const bump = (map: Map<string, { pv: number; uv: Set<string> }>) => {
        let agg = map.get(m[1]);
        if (!agg) {
          agg = { pv: 0, uv: new Set() };
          map.set(m[1], agg);
        }
        agg.pv += 1;
        agg.uv.add(r.visitorId);
      };
      bump(videoPvD30);
      if (t >= d7) bump(videoPvD7);
      if (t >= today0) bump(videoPvToday);
    }
  }

  const dates: string[] = [];
  const pvSeries: number[] = [];
  const uvSeries: number[] = [];
  const activeSeries: number[] = [];
  const practiceSeries: number[] = [];
  const practiceUserSeries: number[] = [];
  for (let i = 0; i < 30; i++) {
    const b = trendMap.get(fromIdx + i)!;
    dates.push(new Date((fromIdx + i) * 86400000).toISOString().slice(0, 10));
    pvSeries.push(b.pv);
    uvSeries.push(b.uv.size);
    activeSeries.push(activeMap.get(fromIdx + i)?.size ?? 0);
    practiceSeries.push(practiceMap.get(fromIdx + i) ?? 0);
    practiceUserSeries.push(practiceUserMap.get(fromIdx + i)?.size ?? 0);
  }

  const entryTop = (map: Map<string, number>) =>
    [...map.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([path, entries]) => ({ path, entries }));

  // ---- 高流失页：会话内按时间序找末页 ----
  const exitPagesFor = (start: number): ExitPage[] => {
    interface SessionLast {
      lastAt: number;
      lastPath: string;
      dwellMs: number | null;
      scrollPct: number | null;
      clicked: boolean | null;
    }
    const sessionMap = new Map<string, SessionLast>();
    const pathPv = new Map<string, number>();
    for (const r of real) {
      const t = N(r.createTime);
      if (t < start) continue;
      pathPv.set(r.path, (pathPv.get(r.path) ?? 0) + 1);
      if (!r.sessionId) continue;
      const s = sessionMap.get(r.sessionId);
      if (s) {
        if (t >= s.lastAt) {
          s.lastAt = t;
          s.lastPath = r.path;
          s.dwellMs = r.dwellMs;
          s.scrollPct = r.scrollPct;
          s.clicked = r.clicked;
        }
      } else {
        sessionMap.set(r.sessionId, {
          lastAt: t,
          lastPath: r.path,
          dwellMs: r.dwellMs,
          scrollPct: r.scrollPct,
          clicked: r.clicked,
        });
      }
    }
    // 按末页聚合：退出次数 + 末页 dwell 明细
    interface ExitAgg {
      exits: number;
      dwells: number[];
      scrolls: number[];
      noClick: number;
    }
    const aggMap = new Map<string, ExitAgg>();
    for (const s of sessionMap.values()) {
      // 录像详情页看完即走是正常行为（本站核心内容页），不计入流失榜
      if (VIDEO_RE.test(s.lastPath)) continue;
      const np = normalizePath(s.lastPath);
      let agg = aggMap.get(np);
      if (!agg) {
        agg = { exits: 0, dwells: [], scrolls: [], noClick: 0 };
        aggMap.set(np, agg);
      }
      agg.exits += 1;
      if (s.dwellMs !== null) {
        agg.dwells.push(s.dwellMs);
        if (s.scrollPct !== null) agg.scrolls.push(s.scrollPct);
        if (s.clicked === false) agg.noClick += 1;
      }
    }
    return [...aggMap.entries()]
      .map(([path, agg]) => {
        const pv = pathPv.get(path) ?? 0;
        const covered = agg.dwells.length;
        const medianMs = median(agg.dwells);
        const medianScrollPct = median(agg.scrolls);
        // 诊断：覆盖样本 ≥3 且占退出数一半以上才下结论，否则算积累中
        let type: DiagnosisType = "collecting";
        if (covered >= 3 && covered >= agg.exits * 0.5) {
          const bounceHalf = agg.dwells.filter((d) => d < 10_000).length / covered >= 0.5;
          if (bounceHalf) type = "bounce";
          else if (medianScrollPct !== null && medianScrollPct < 40) type = "shallow";
          else if (
            medianMs !== null &&
            medianMs >= 60_000 &&
            medianScrollPct !== null &&
            medianScrollPct >= 70 &&
            agg.noClick / covered >= 0.6
          )
            type = "read_leave";
          else type = "normal";
        }
        return {
          path,
          pv,
          exits: agg.exits,
          exitRate: pv >= 5 ? agg.exits / pv : -1,
          covered,
          medianMs,
          medianScrollPct,
          noClickPct: covered > 0 ? Math.round((agg.noClick / covered) * 100) : null,
          diagnosis: { type, ...DIAGNOSIS[type] },
        };
      })
      .filter((e) => e.exitRate >= 0)
      .sort((a, b) => b.exitRate - a.exitRate)
      .slice(0, 8);
  };

  // ---- 热门录像页：补玩家名 / 级别 ----
  const topN = (map: Map<string, { pv: number; uv: Set<string> }>) =>
    [...map.entries()]
      .sort((a, b) => b[1].pv - a[1].pv)
      .slice(0, 10)
      .map(([id, agg]) => ({ id: Number(id), pv: agg.pv, uv: agg.uv.size }));

  const metaFor = async (hits: { id: number; pv: number; uv: number }[]): Promise<TrafficHit[]> => {
    if (!hits.length) return [];
    const ids = hits.map((h) => BigInt(h.id));
    const videos = await prisma.video.findMany({
      where: { id: { in: ids } },
      select: { id: true, level: true, user: true },
    });
    const userIds = [...new Set(videos.map((v) => v.user))];
    const users = await prisma.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true, chineseName: true },
    });
    const levelMap = new Map(videos.map((v) => [N(v.id), v.level]));
    const nameMap = new Map(users.map((u) => [N(u.id), u.chineseName]));
    // 录像 id → 上传者 id → 玩家名（nameMap 的 key 是 user.id，与录像 id 是两个空间）
    const ownerMap = new Map(videos.map((v) => [N(v.id), N(v.user)]));
    return hits.map((h) => ({
      label: `#${h.id} ${nameMap.get(ownerMap.get(h.id) ?? -1) ?? "未知玩家"}`,
      path: `/video/${h.id}`,
      level: levelMap.get(h.id) ?? "",
      pv: h.pv,
      uv: h.uv,
    }));
  };

  const [topToday, topD7, topD30] = await Promise.all([
    metaFor(topN(videoPvToday)),
    metaFor(topN(videoPvD7)),
    metaFor(topN(videoPvD30)),
  ]);

  // ---- 今日预估全天（2026-11-02 张老师定）：趋势图末点未满一天总显得断崖下跌，
  // 按上周同一日同时段占比外推。上周同日全天取趋势桶（同为剔除爬虫后的口径）。
  const estFor = (today: number, lwFull: number, lwSame: number): number | null => {
    if (lwSame <= 0) return null;
    return Math.max(today, Math.round((today * lwFull) / lwSame));
  };
  const lwBucket = trendMap.get(lastWeekIdx);

  return {
    now,
    today: { pv: trendMap.get(todayIdx)?.pv ?? 0, uv: todayUv.size },
    todayEst: {
      pv: estFor(trendMap.get(todayIdx)?.pv ?? 0, lwBucket?.pv ?? 0, lastWeekSamePv),
      uv: estFor(todayUv.size, lwBucket?.uv.size ?? 0, lastWeekUv.size),
    },
    lastWeek: {
      pv: lastWeekSamePv,
      uv: lastWeekUv.size,
    },
    yesterdayFull: {
      pv: trendMap.get(todayIdx - 1)?.pv ?? 0,
      uv: yesterdayFullUv.size,
    },
    d30: { pv: real.length, uv: d30Uv.size },
    trend: { dates, pv: pvSeries, uv: uvSeries },
    referrers: [...refMap.entries()]
      .map(([source, visits]) => ({ source, visits }))
      .sort((a, b) => b.visits - a.visits)
      .slice(0, 10),
    entryPages: { today: entryTop(entryToday), d7: entryTop(entryD7), d30: entryTop(entryD30) },
    topPages: [...pageTopD7.entries()]
      .map(([path, agg]) => ({ path, pv: agg.pv, uv: agg.uv.size }))
      .sort((a, b) => b.pv - a.pv)
      .slice(0, 10),
    devices: [...deviceMap.entries()]
      .map(([uaClass, pv]) => ({ uaClass, pv }))
      .sort((a, b) => b.pv - a.pv),
    exits: { today: exitPagesFor(today0), d7: exitPagesFor(d7), d30: exitPagesFor(d30) },
    // 高粘性页：平均停留 = dwell 总量 / 有 dwell 样本数；covered<5 的小样本不入榜
    //（一两个人长时间挂机会霸榜，与高流失页 pv≥5 同思路）
    sticky: [...stickyD7.entries()]
      .filter(([, a]) => a.covered >= 5)
      .map(([path, a]) => ({ path, pv: a.pv, avgMs: Math.round(a.dwell / a.covered), covered: a.covered }))
      .sort((a, b) => b.avgMs - a.avgMs)
      .slice(0, 10),
    topVideos: { today: topToday, d7: topD7, d30: topD30 },
    active: {
      today: todayActive.size,
      yesterday: yesterdayActive.size,
      d7: d7Active.size,
      d30: d30Active.size,
      trend: activeSeries,
    },
    practice: {
      today: practiceToday,
      todayUsers: todayPracticeUsers.size,
      yesterday: practiceYesterday,
      yesterdayUsers: yesterdayPracticeUsers.size,
      lastWeek: practiceLastWeek,
      todayEst: practiceTodayEst,
      d30: practiceSeries.reduce((a, b) => a + b, 0),
      d30Users: d30PracticeUsers.size,
      trend: practiceSeries,
      trendUsers: practiceUserSeries,
      todayLevels,
    },
  };
}

/** 缓存版（铁律：热点统计挂 unstable_cache；改聚合逻辑必须升 key 版本号） */
export const getTrafficOverview = unstable_cache(
  aggregate,
  ["admin-traffic", "v18"],
  { revalidate: 300 }
);

// ---------- API 调用量（2026-11-01 张老师定：仪表盘首行加卡；数据源 api_key_usage 分时桶）----------

export interface ApiUsageOverview {
  now: number;
  /** 今日调用（当前未满小时桶按已累计值计） */
  today: number;
  /** 上周同一日同时段（小时桶精确对齐，同比基数） */
  lastWeek: number;
  /** 今日预估全天（2026-11-02）：今日至今 × 上周同日全天 / 上周同日同时段；null = 上周同时段无调用 */
  todayEst: number | null;
  /** 近 30 天合计 */
  d30: number;
  /** 近 30 天分日趋势（与 trend.dates 对齐） */
  trend: number[];
  /** 今日有调用的 key 数 */
  todayKeys: number;
}

async function aggregateApiUsage(): Promise<ApiUsageOverview> {
  const now = Math.floor(Date.now() / 1000);
  const today0 = dayStart(0);
  const d30 = dayStart(29);
  const todayH = Math.floor((today0 + 28800) / 3600);
  const rows = await prisma.apiKeyUsage.findMany({
    where: { hour: { gte: Math.floor((d30 + 28800) / 3600) } },
    select: { hour: true, calls: true, key: true },
  });
  const dayCalls = new Map<number, number>();
  const hourCalls = new Map<number, number>();
  const todayKeys = new Set<bigint>();
  for (const r of rows) {
    const h = N(r.hour);
    const c = N(r.calls);
    hourCalls.set(h, (hourCalls.get(h) ?? 0) + c);
    const d = Math.floor(h / 24);
    dayCalls.set(d, (dayCalls.get(d) ?? 0) + c);
    if (h >= todayH) todayKeys.add(r.key);
  }
  // 上周同日同时段：今日小时窗口 [todayH, nowH] 平移 -168（API 调用无 weekday 差异担忧，
  // 但与其他 KPI 同构更直观）
  const nowH = todayH + Math.floor((now - today0) / 3600);
  let lastWeek = 0;
  for (let h = todayH - 168; h <= nowH - 168; h++) lastWeek += hourCalls.get(h) ?? 0;
  // 今日预估全天（2026-11-02）：小时桶口径与同比一致，外推同构
  let lastWeekFullDay = 0;
  for (let h = todayH - 168; h < todayH - 168 + 24; h++) lastWeekFullDay += hourCalls.get(h) ?? 0;
  const todayIdx = Math.floor((today0 + 28800) / 86400);
  const trend: number[] = [];
  for (let i = 29; i >= 0; i--) trend.push(dayCalls.get(todayIdx - i) ?? 0);
  const today = trend[29];
  const todayEst =
    lastWeek > 0 ? Math.max(today, Math.round((today * lastWeekFullDay) / lastWeek)) : null;
  return {
    now,
    today: trend[29],
    lastWeek,
    todayEst,
    d30: trend.reduce((a, b) => a + b, 0),
    trend,
    todayKeys: todayKeys.size,
  };
}

/** 缓存版（同铁律） */
export const getApiUsage = unstable_cache(aggregateApiUsage, ["admin-api-usage", "v2"], {
  revalidate: 300,
});

export { DEVICE_NAMES, REFERRER_NAMES };
