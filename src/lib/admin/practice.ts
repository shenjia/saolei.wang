// 练习数据聚合（2026-10-27 张老师定：/admin/practice 详情页 + 数据分析页级别分布）
// 数据源 practice_daily（日汇总，10-22 起不逐盘落行）+ practice_hourly（小时桶，本日起）。
// ⚠️ 口径（张老师 16:10 定稿）：级别三列 10-27 15:11 才生效，当日差额混着大量
// 生效前未记盘（「自定义」是污染值）——**级别维度（初/中/高/自）一律自干净起点
// 2026-10-28（day 20754）起算，之前计 0**；总量 plays 任意日期都准。

import { prisma } from "@/lib/db";
import { title } from "@/lib/assess";
import { getThunderKingThreshold } from "@/lib/title-system";

const N = (v: unknown): number => Number(v ?? 0);

/** 练习级别统一配色（2026-10-27 张老师定）：初中高复用前台色（绿 #a6e22e /
 *  橙 #f79646 / 金 #fdc61d，同 admin_tag.lv_* 与前台 hover），自定义紫 #ae81ff，
 *  总盘亮灰 #b1b1a4（仅趋势序列用，不进饼图） */
export const PRACTICE_LEVEL_COLORS: Record<string, string> = {
  beg: "#a6e22e",
  int: "#f79646",
  exp: "#fdc61d",
  cus: "#ae81ff",
  total: "#b1b1a4",
};

/** 级别三列起记日（day 20753 = 2026-10-27，生产 15:11 生效）。三列自此就是真值；
 *  唯一不可用的是 10-27 当天的「自定义」差额（混着生效前的未记盘，无法分离）。
 *  口径（张老师 16:50 定）：初中高自起记日起即统计真值；仅 10-27 当天 cus 计 0；
 *  占比分母 = 已记级别的盘数（beg+int+exp+cus），不掺未记盘。10-28 起全维度干净。 */
export const LEVEL_CLEAN_SINCE_DAY = 20753;
export const LEVEL_CLEAN_SINCE = "2026-10-27";
/** 「自定义」差额可信起点（首个整天） */
export const CUS_TRUST_SINCE_DAY = 20754;
/** 今日「自定义」差额是否可信（10-27 当天不可信，cus 计 0） */
export function practiceCusClean(): boolean {
  return Math.floor((Math.floor(Date.now() / 1000) + 28800) / 86400) >= CUS_TRUST_SINCE_DAY;
}

export interface PracticeTrend {
  dates: string[];
  total: number[];
  beg: number[];
  int: number[];
  exp: number[];
  cus: number[];
}

/** 近 N 天练习趋势（总/初/中/高/自，日粒度） */
export async function getPracticeTrend(days = 30): Promise<PracticeTrend> {
  const now = Math.floor(Date.now() / 1000);
  const todayIdx = Math.floor((now + 28800) / 86400);
  const fromIdx = todayIdx - (days - 1);
  const rows = await prisma.$queryRawUnsafe<
    { day: number; plays: bigint; beg: bigint; intg: bigint; exp: bigint }[]
  >(
    `SELECT day, SUM(plays) plays, SUM(plays_beg) beg, SUM(plays_int) intg, SUM(plays_exp) exp
     FROM practice_daily WHERE day >= ? GROUP BY day`,
    fromIdx
  );
  const map = new Map(rows.map((r) => [N(r.day), r]));
  const dates: string[] = [];
  const total: number[] = [];
  const beg: number[] = [];
  const int: number[] = [];
  const exp: number[] = [];
  const cus: number[] = [];
  for (let i = 0; i < days; i++) {
    const idx = fromIdx + i;
    const r = map.get(idx);
    const p = N(r?.plays);
    // 初中高三列自起记日（10-27 15:11）即真值；仅 10-27 当天 cus 差额不可信计 0
    const since = idx >= LEVEL_CLEAN_SINCE_DAY;
    const b = since ? N(r?.beg) : 0;
    const it = since ? N(r?.intg) : 0;
    const e = since ? N(r?.exp) : 0;
    const cusTrust = idx >= CUS_TRUST_SINCE_DAY;
    dates.push(new Date(idx * 86400000).toISOString().slice(0, 10));
    total.push(p);
    beg.push(b);
    int.push(it);
    exp.push(e);
    cus.push(cusTrust ? Math.max(0, p - b - it - e) : 0);
  }
  return { dates, total, beg, int, exp, cus };
}

/** 模式使用聚合（2026-10-27 张老师定：柱状图「排名/NF/无猜/速旗/连击」使用比例）。
 *  模式五列自 16:33 上线起即真值（即刻可看）；分母=同期总盘数（含未带模式字段的
 *  老客户端局——16:33 前的局占比因此被稀释，明天起分母全干净；模式可叠加可 >100%） */
export async function getPracticeModes(days = 7): Promise<{
  items: { label: string; value: number }[];
  total: number;
}> {
  const now = Math.floor(Date.now() / 1000);
  const todayIdx = Math.floor((now + 28800) / 86400);
  const fromIdx = Math.max(todayIdx - (days - 1), LEVEL_CLEAN_SINCE_DAY);
  const rows = await prisma.$queryRawUnsafe<{
    ranked: bigint; nf: bigint; ng: bigint; sq: bigint; combo: bigint; plays: bigint;
  }[]>(
    `SELECT SUM(mode_ranked) ranked, SUM(mode_nf) nf, SUM(mode_ng) ng, SUM(mode_sq) sq,
            SUM(mode_combo) combo, SUM(plays) plays
     FROM practice_daily WHERE day >= ?`,
    fromIdx
  );
  const r = rows[0];
  return {
    items: [
      { label: "排名", value: N(r?.ranked) },
      { label: "NF", value: N(r?.nf) },
      { label: "无猜", value: N(r?.ng) },
      { label: "速旗", value: N(r?.sq) },
      { label: "连击", value: N(r?.combo) },
    ],
    total: N(r?.plays),
  };
}

/** 设置开关打开比例（2026-11-01 张老师定：后台「开关占比」模块，模式占比下方）。
 *  各列自上线起即真值；分母=同期总盘数（老客户端不带开关字段缺省 0，起记日前的
 *  旧局会稀释占比，明天起分母全干净）；开关各自独立，之和可 >100%。
 *  pixel 像素风格为 2026-11-10 第七列（开关 11-09 上线，之后起记才准）
 *  wall BV收集墙为 2026-11-16 第八列（开关当天上线当天起记）
 *  webfs 网页全屏为 2026-11-24 第九列（开关当天上线当天起记）
 *  spectate 允许旁观为 2026-11-30 第十列（开关 11-27 上线、排行模式专属；起记前
 *  旧局列为 0，7 日窗口一周自然补齐）
 *  旁观状态 sw_wview / 同练状态 sw_wpeer 为 2026-11-30 第十一、十二列（体验面板两个
 *  显示开关，当天上线当天起记——张老师定「也要在开关占比里统计」）
 *  time 显示计时 sw_time 为 2026-12-02 第十三列（开关 12-01 上线隔天接入埋点）
 *  2026-12-02 张老师定：返回值按前台设置浮窗「体验 / 操作」两 tab 分组返回
 *  （体验/操作分组与 OnlinePlay.tsx gs_panel_experience / gs_panel_operation 完全一致，
 *  允许旁观已移出设置浮窗为排行专属钮，归入体验组展示）；
 *  ⚠️ 铁律：练习设置今后新增任何开关，都必须同批接入埋点 payload、track API、
 *  sw_* 落库列与本函数——联动统计不漏项 */
export async function getPracticeSwitches(days = 7): Promise<{
  exp: { label: string; value: number }[];
  ops: { label: string; value: number }[];
  total: number;
}> {
  const now = Math.floor(Date.now() / 1000);
  const todayIdx = Math.floor((now + 28800) / 86400);
  const fromIdx = Math.max(todayIdx - (days - 1), LEVEL_CLEAN_SINCE_DAY);
  const rows = await prisma.$queryRawUnsafe<{
    qmark: bigint; stats: bigint; sndfb: bigint; shot: bigint; qretry: bigint; wheel: bigint; pixel: bigint; wall: bigint; webfs: bigint; spectate: bigint; wview: bigint; wpeer: bigint; time: bigint; plays: bigint;
  }[]>(
    `SELECT SUM(sw_qmark) qmark, SUM(sw_stats) stats, SUM(sw_sndfb) sndfb, SUM(sw_shot) shot,
            SUM(sw_qretry) qretry, SUM(sw_wheel) wheel, SUM(sw_pixel) pixel, SUM(sw_wall) wall,
            SUM(sw_webfs) webfs, SUM(sw_spectate) spectate, SUM(sw_wview) wview, SUM(sw_wpeer) wpeer,
            SUM(sw_time) time, SUM(plays) plays
     FROM practice_daily WHERE day >= ?`,
    fromIdx
  );
  const r = rows[0];
  return {
    // 体验组：与前台设置浮窗「体验设置」tab 同组同序（2026-12-02 张老师定）
    exp: [
      { label: "旁观状态", value: N(r?.wview) },
      { label: "同练状态", value: N(r?.wpeer) },
      { label: "BV收集墙", value: N(r?.wall) },
      { label: "数据统计", value: N(r?.stats) },
      { label: "自动截屏", value: N(r?.shot) },
      { label: "声音反馈", value: N(r?.sndfb) },
      { label: "显示计时", value: N(r?.time) },
      { label: "网页全屏", value: N(r?.webfs) },
      { label: "像素风格", value: N(r?.pixel) },
      { label: "允许旁观", value: N(r?.spectate) }, // 排行专属钮（已移出设置浮窗），归体验组展示
    ],
    // 操作组：与前台设置浮窗「操作设置」tab 同组同序
    ops: [
      { label: "问号标记", value: N(r?.qmark) },
      { label: "快速重开", value: N(r?.qretry) },
      { label: "滚轮缩放", value: N(r?.wheel) },
    ],
    total: N(r?.plays),
  };
}

/** 24 小时分布（近 N 天 practice_hourly 聚合；自起记日起有数据） */export async function getPracticeHourly(days = 7): Promise<{ label: string; value: number }[]> {
  const now = Math.floor(Date.now() / 1000);
  const fromIdx = Math.floor((now + 28800) / 86400) - (days - 1);
  const rows = await prisma.$queryRawUnsafe<{ hour: number; plays: bigint }[]>(
    `SELECT hour, SUM(plays) plays FROM practice_hourly WHERE day >= ? GROUP BY hour ORDER BY hour`,
    fromIdx
  );
  const map = new Map(rows.map((r) => [N(r.hour), N(r.plays)]));
  return Array.from({ length: 24 }, (_, h) => ({ label: `${h}`, value: map.get(h) ?? 0 }));
}

export interface PracticeDayRow {
  date: string;
  plays: number;
  wins: number;
  beg: number;
  int: number;
  exp: number;
  cus: number;
  players: number;
}

/** 近 N 天明细（列表用）：总盘/完成/初中高自/参与人数（user_id>0 去重 + 游客行标记） */
export async function getPracticeDays(days = 7): Promise<PracticeDayRow[]> {
  const now = Math.floor(Date.now() / 1000);
  const todayIdx = Math.floor((now + 28800) / 86400);
  const fromIdx = todayIdx - (days - 1);
  const rows = await prisma.$queryRawUnsafe<
    {
      day: number;
      plays: bigint;
      wins: bigint;
      beg: bigint;
      intg: bigint;
      exp: bigint;
      users: bigint;
      guests: bigint;
    }[]
  >(
    `SELECT day, SUM(plays) plays, SUM(wins) wins, SUM(plays_beg) beg, SUM(plays_int) intg,
            SUM(plays_exp) exp, COUNT(DISTINCT CASE WHEN user_id > 0 THEN user_id END) users,
            SUM(CASE WHEN user_id = 0 THEN plays ELSE 0 END) guests
     FROM practice_daily WHERE day >= ? GROUP BY day ORDER BY day DESC`,
    fromIdx
  );
  return rows.map((r) => {
    const p = N(r.plays);
    const day = N(r.day);
    // 初中高自起记日即真值；仅 10-27 当天 cus 差额不可信计 0
    const since = day >= LEVEL_CLEAN_SINCE_DAY;
    const b = since ? N(r.beg) : 0;
    const it = since ? N(r.intg) : 0;
    const e = since ? N(r.exp) : 0;
    return {
      date: new Date(day * 86400000).toISOString().slice(0, 10),
      plays: p,
      wins: N(r.wins),
      beg: b,
      int: it,
      exp: e,
      cus: day >= CUS_TRUST_SINCE_DAY ? Math.max(0, p - b - it - e) : 0,
      players: N(r.users) + (N(r.guests) > 0 ? 1 : 0), // 游客聚合行算 1「位」
    };
  });
}

/** 全量级别聚合（数据分析页 Donut + 练习页饼图数据基础）：
 *  初中高自起记日（20753）起累计真值；cus 单独口径——起记日当天差额不可信，
 *  只累计 CUS_TRUST_SINCE_DAY（10-28）之后。分母 = 四段之和（已记级别的盘数），
 *  不掺生效前未记盘，占比即刻真实。 */
export async function getPracticeLevelCounts(): Promise<{
  items: { label: string; value: number; color?: string }[];
  total: number;
}> {
  const rows = await prisma.$queryRawUnsafe<
    { beg: bigint; intg: bigint; exp: bigint; plays: bigint; b2: bigint; i2: bigint; e2: bigint }[]
  >(
    `SELECT SUM(plays_beg) beg, SUM(plays_int) intg, SUM(plays_exp) exp,
            SUM(CASE WHEN day >= ${CUS_TRUST_SINCE_DAY} THEN plays ELSE 0 END) plays,
            SUM(CASE WHEN day >= ${CUS_TRUST_SINCE_DAY} THEN plays_beg ELSE 0 END) b2,
            SUM(CASE WHEN day >= ${CUS_TRUST_SINCE_DAY} THEN plays_int ELSE 0 END) i2,
            SUM(CASE WHEN day >= ${CUS_TRUST_SINCE_DAY} THEN plays_exp ELSE 0 END) e2
     FROM practice_daily WHERE day >= ${LEVEL_CLEAN_SINCE_DAY}`
  );
  const r = rows[0];
  const beg = N(r?.beg);
  const int = N(r?.intg);
  const exp = N(r?.exp);
  // 差额只在 cus 可信时段内计算（10-28 起）——该时段内 plays − 三列 = 真自定义，
  // 与 10-27 当天的污染差额完全无关
  const cus = Math.max(0, N(r?.plays) - N(r?.b2) - N(r?.i2) - N(r?.e2));
  return {
    items: [
      { label: "初级", value: beg, color: PRACTICE_LEVEL_COLORS.beg },
      { label: "中级", value: int, color: PRACTICE_LEVEL_COLORS.int },
      { label: "高级", value: exp, color: PRACTICE_LEVEL_COLORS.exp },
      { label: "自定义", value: cus, color: PRACTICE_LEVEL_COLORS.cus },
    ],
    total: beg + int + exp + cus, // 分母=已记级别的盘数（四段之和），占比即刻真实
  };
}

export interface RegionTodayPlayer {
  uid: number;
  /** 展示名：中文名优先，退英文名/#uid */
  name: string;
  /** 1=男 0=女 */
  sex: number;
  /** 军衔（高级时间阈值评定，雷界第一人特判） */
  rank: string;
  plays: number; // 今日该地区练习盘数
  winRate: number; // 胜率 %（1 位小数）
  avgRtt: number | null; // 今日排行局采样平均延迟（无则 null）
  minRtt: number | null;
  maxRtt: number | null;
}

export interface RegionTodayRow {
  area: string;
  plays: number; // 今日练习盘数（尝试，含踩雷）
  players: number; // 今日去重人数
  winRate: number; // 胜率 %（wins/plays，1 位小数）
  avgRtt: number | null; // 平均延迟 ms（排行局采样，无则 null）
  minRtt: number | null;
  maxRtt: number | null;
  /** 行展开玩家明细（2026-11-02 五次张老师：盘数/胜率/平均延迟/延迟范围，盘数多在前） */
  detail: RegionTodayPlayer[];
}

/** 全国各地区今日明细（2026-10-31 张老师需求）：练习盘数/人数/胜率来自
 *  practice_daily 当天按 user.area 聚合（游客 user_id=0 无地区、空 area 不计）；
 *  平均延迟/延迟范围来自 ranked_rtt_log 当天（排行局采样，无数据的省显示 —）。
 *  2026-11-05 张老师定：排行模式是练习里的一个模式，地区级延迟不再按上报 IP 省
 *  （10-28 旧口径）归属——统一 JOIN user 按注册省聚合，与盘数口径一致；
 *  否则注册省≠IP 省的玩家会把延迟落进无练习盘的省，产出「0 人 0 盘却有延迟」的行。
 *  按盘数从高到低排列。 */
export async function getRegionToday(): Promise<RegionTodayRow[]> {
  const now = Math.floor(Date.now() / 1000);
  const day = Math.floor((now + 28800) / 86400);
  const dayStart = day * 86400 - 28800;
  const pRows = await prisma.$queryRawUnsafe<
    { area: string; players: bigint; plays: bigint; wins: bigint }[]
  >(
    `SELECT u.area area, COUNT(DISTINCT pd.user_id) players, SUM(pd.plays) plays, SUM(pd.wins) wins
     FROM practice_daily pd JOIN user u ON u.id = pd.user_id
     WHERE pd.day = ? AND pd.user_id <> 0 AND u.area <> ''
     GROUP BY u.area`,
    day
  );
  const rRows = await prisma.$queryRawUnsafe<
    { area: string; g: bigint; avg: number; mn: number; mx: number }[]
  >(
    // 2026-11-05 张老师定：地区级延迟改按玩家注册省聚合（原 10-28 IP 省口径废止，
    // 与 practice_daily 的 user.area 盘数口径对齐——排行模式是练习的一个模式，
    // 延迟必须落进玩家练习盘所在的省，杜绝 0 人 0 盘却有延迟的行）
    `SELECT u.area area, COUNT(*) g, AVG(rtt) avg, MIN(rtt) mn, MAX(rtt) mx
     FROM ranked_rtt_log r JOIN user u ON u.id = r.user_id
     WHERE r.create_time >= ? AND r.rtt > 0 AND u.area <> ''
     GROUP BY u.area`,
    dayStart
  );
  // 行展开玩家明细（2026-11-02 五次张老师）：同日按 (user_id, area) 聚合，
  // 盘数/胜率来自 practice_daily，延迟三值来自 ranked_rtt_log；姓名/性别/军衔查库
  const pdRows = await prisma.$queryRawUnsafe<
    { user_id: bigint; area: string; plays: bigint; wins: bigint }[]
  >(
    `SELECT pd.user_id, u.area area, SUM(pd.plays) plays, SUM(pd.wins) wins
     FROM practice_daily pd JOIN user u ON u.id = pd.user_id
     WHERE pd.day = ? AND pd.user_id <> 0 AND u.area <> ''
     GROUP BY pd.user_id, u.area`,
    day
  );
  // 延迟三值按 user_id 聚合（2026-11-02 六次张老师：注册地区≠IP 归属省时键错位——
  // 本人 rtt 样本记在 IP 省（如河南）、练习盘数记在注册省（如陕西），此前按
  // uid:area 连接永远对不上，展开列表恒 —。延迟是「这个人的」，挂进他
  // practice_daily 所在省的行展示更合理；省份行级延迟仍按 IP 省口径（rRows）不动）
  const prRows = await prisma.$queryRawUnsafe<
    { user_id: bigint; g: bigint; avg: number; mn: number; mx: number }[]
  >(
    `SELECT user_id, COUNT(*) g, AVG(rtt) avg, MIN(rtt) mn, MAX(rtt) mx
     FROM ranked_rtt_log WHERE create_time >= ? AND rtt > 0 AND area <> ''
     GROUP BY user_id`,
    dayStart
  );
  const rttByUid = new Map(prRows.map((r) => [N(r.user_id), { avg: Math.round(N(r.avg)), mn: N(r.mn), mx: N(r.mx) }]));
  type Merge = { uid: number; area: string; plays: number; wins: number; avg: number | null; mn: number | null; mx: number | null };
  const merge = new Map<string, Merge>();
  for (const r of pdRows) {
    const uid = N(r.user_id);
    merge.set(`${uid}:${r.area}`, { uid, area: r.area, plays: N(r.plays), wins: N(r.wins), avg: null, mn: null, mx: null });
  }
  for (const m of merge.values()) {
    const rt = rttByUid.get(m.uid);
    if (rt) {
      m.avg = rt.avg;
      m.mn = rt.mn;
      m.mx = rt.mx;
    }
  }
  // 批量补姓名/性别/军衔（军衔=高级时间阈值 + 雷界第一人特判，同负载面板口径）
  const detailUids = [...new Set([...merge.values()].map((m) => m.uid))];
  const detailMap = new Map<string, RegionTodayPlayer[]>();
  if (detailUids.length) {
    const [users, scores, kingId] = await Promise.all([
      prisma.user.findMany({
        where: { id: { in: detailUids.map(BigInt) } },
        select: { id: true, chineseName: true, englishName: true, sex: true },
      }),
      prisma.userScores.findMany({
        where: { id: { in: detailUids.map(BigInt) } },
        select: { id: true, expTime: true },
      }),
      getThunderKingThreshold().catch(() => 0),
    ]);
    const uMap = new Map(users.map((u) => [Number(u.id), u]));
    const eMap = new Map(scores.map((s) => [Number(s.id), s.expTime ?? 0]));
    for (const m of merge.values()) {
      const u = uMap.get(m.uid);
      const list = detailMap.get(m.area) ?? [];
      list.push({
        uid: m.uid,
        name: u?.chineseName || u?.englishName || `#${m.uid}`,
        sex: u?.sex ?? 1,
        rank: title(eMap.get(m.uid) ?? 0, kingId),
        plays: m.plays,
        winRate: m.plays ? Math.round((m.wins / m.plays) * 1000) / 10 : 0,
        avgRtt: m.avg,
        minRtt: m.mn,
        maxRtt: m.mx,
      });
      detailMap.set(m.area, list);
    }
    for (const list of detailMap.values()) list.sort((a, b) => b.plays - a.plays || a.uid - b.uid); // 盘数多在前
  }
  const rttMap = new Map(rRows.map((r) => [r.area, r]));
  const rows: RegionTodayRow[] = pRows.map((r) => {
    const rt = rttMap.get(r.area);
    const plays = N(r.plays);
    return {
      area: r.area,
      plays,
      players: N(r.players),
      winRate: plays ? Math.round((N(r.wins) / plays) * 1000) / 10 : 0,
      avgRtt: rt ? Math.round(N(rt.avg)) : null,
      minRtt: rt ? N(rt.mn) : null,
      maxRtt: rt ? N(rt.mx) : null,
      detail: detailMap.get(r.area) ?? [],
    };
  });
  // 延迟已改按注册省聚合（2026-11-05），与盘数同口径：排行局上报与练习计数同在
  // 一个请求里（同一 uid、同一 day），有延迟样本的玩家必然有当日 practice_daily
  // 行，且两侧都过滤空 area——不再存在「只有延迟、无练习盘」的省，无需补行
  return rows.sort((a, b) => b.plays - a.plays || b.players - a.players || a.area.localeCompare(b.area));
}
