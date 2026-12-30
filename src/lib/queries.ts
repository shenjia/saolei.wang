// 数据访问层：移植 2013 版 PHP 的 logic/* 查询语义
// 注意：user / user_info / user_stat / user_scores 共用同一主键（用户 id）
//       video / video_info / video_stat / video_scores_* 共用同一主键（录像 id）

import { Prisma } from "@prisma/client";
import { unstable_cache } from "next/cache";
import { prisma } from "./db";
import { hotGet, hotSet, hotDelPrefix } from "./hotcache";
import { videoDetailCacheGet, videoDetailCacheSet, invalidateVideoDetailCache } from "./videocache";
import { assertIdent, escapeLike } from "./sqlguard";
import { getTitleDistribution, promotedExpTime, recordNewsExpTime, title } from "./assess";
import {
  COMMENT_STATUS,
  COMMENT_TOP_NUMBER,
  FEED_USER_LEVEL_QUOTA,
  HOME_HOT_VIDEO_NUMBER,
  HOME_NEWS_NUMBER,
  HOME_NEWBIE_NUMBER,
  HOME_TOP_NUMBER,
  HOME_VIDEO_NUMBER,
  REVALIDATE_HOME_CACHE,
  LEVEL_MAX_3BV,
  LEVEL_MIN_3BV,
  LEVEL_NAMES,
  MIN_3BV_FOR_3BVS,
  MIN_3BV_FOR_STNB,
  UNREACHABLE_3BV,
  NEWS_FEED_EXCLUDED,
  NEWS_HOME_TYPES,
  NEWS_RECORD_FIRST_MARKS,
  NEWS_TYPE,
  ORDER_DIRECTION,
  AREA_OVERSEAS,
  RANKING_PAGESIZE,
  TITLES,
  USER_ROLE,
  VIDEO_PAGESIZE,
  VIDEO_STATUS,
  VIDEO_LEVELS,
  byLevelOrder,
  RANKING_BYS,
  type AreaOrder,
  type BvRankingBy,
  type Level,
  type Order,
  type RankLevel,
  type RankingBy,
  type VideoLevel,
  type VideoListOrder,
  type VideoListDir,
  VIDEO_LIST_DEFAULT_DIR,
  parseVideoTimeWindow,
  parseVideo3bv,
  assertVideoLevel,
} from "./config";
import { publishNews } from "./news";
import { rebuildUserRanksOnce } from "./userrank";
import { parseScoreConfig, getTourRanking, getTourBestRefreshes, getTourFinishersBulk } from "./tournament";
import type { TourMetricKey } from "./tour-metric";
import { subMilestone } from "./sub-milestone";
import { decodeLegacyEntities, scoreTime, stnbExactOf, videoCommentNotice } from "./format";
import { liftExpiredBans } from "./ban";
import { AVATAR_UPLOAD_PREFIX } from "./avatar";
import { bbvRarity, bbvRareValues } from "./bbv-probability";
import { registerPreheat, kickPreheat } from "./preheat";
import { dualTitles, classicTitle, getThunderKingId, getThunderKingThreshold, type TitlePair } from "./title-system";
import { DIST_BUCKET_ALL, MIN_DIST_SIZE, gradeOf } from "./videoscore";
import { activityInfo } from "./activity";
import { STAGE_EXP, STAGE_KEYS, type FeedStage } from "./stage";

const N = (v: bigint | number | null | undefined): number => Number(v ?? 0);

// ---------- 类型 ----------

export interface UserBrief {
  id: number;
  chineseName: string;
  englishName: string;
  sex: number;
  /** 新版上传头像路径；无上传头像时缺省或空串（排行榜小头像用） */
  avatar?: string;
}

export interface NewsItem {
  id: number;
  type: number;
  /** 发布时是否在榜（快照；自选称号体系判「未加入排行」用） */
  ranked: boolean;
  /** 发布时刻高级时间 running best（毫秒，0=无成绩）——军衔按快照评定（2026-10-17 快照制） */
  expTime: number;
  /** 关联录像 real_time（毫秒；仅成绩类动态带出，0=无关联/未知）——
   *  破纪录动态（含双破的 3bvs 纪录行，details 不带时间）按「本盘之后实际最好成绩」
   *  min(快照, 本盘 real_time) 评定军衔用（recordNewsExpTime 第三参，2026-10-30） */
  videoRealTime: number;
  reference: number;
  details: Record<string, unknown>;
  createTime: number;
  author: UserBrief | null;
  /** 双体系称号对（2026-10-17 Phase 5）：军衔 + 旧版称号，TitleBadge 按观看者体系渲染 */
  authorTitles: TitlePair | null;
  /** 录像评论动态的目标录像楼主（2026-10-22：渲染「评论了录像 楼主的高级xx.xx」用；
   *  仅 kind=video 且 details.vid 有效时带出，其余类型 null。楼主称号按其录像行内
   *  快照评定——发评论时楼主成绩已定格在该录像审核时刻，语义贴合） */
  videoOwner: (UserBrief & { titles: TitlePair | null }) | null;
  /** 关注/取关动态的被关注人（2026-11-18）：渲染「关注了 XX」用，其余类型 null */
  followee: (UserBrief & { title: string; classic: { name: string; color: string } | null }) | null;
  /** 报名/完赛动态的比赛主体（2026-11-19 type=58 / 2026-11-22 type=59）：渲染
   *  「报名参加了 FFFFF」/「已完赛！最终成绩：xxx」可点跳详情页，其余类型 null；
   *  metric/desc 供完赛成绩按比赛计分项格式化 */
  tour: {
    name: string;
    shortName: string;
    /** 英文版全名/简称（2026-12-10；""=未填，渲染层按语言取值回落中文） */
    nameEn: string;
    shortNameEn: string;
    alias: string;
    start: number;
    end: number;
    metric: TourMetricKey;
    desc: boolean;
    /** digit_count（2026-12-18）：成绩=特定数字出现次数（整数原值），渲染端按此分流格式化 */
    digit?: boolean;
  } | null;
  /** 首页同人合并（2026-12-11 张老师定）：同一玩家同级别 24 小时内第 N 次破纪录（含本条；
   *  仅首页口径的破纪录动态带出，其余恒 0）。N≥2 时行尾显示绿色「xN」+ hover 气泡
   *  「24小时内第N次」；被合并掉的更早各条不进首页行集（newsHomeExtraSql）；未过 3BV/s 全站前 500 名闸的
   *  3BV/s 纪录行同样不进首页 */
  recordTimes24h: number;
  /** 首页同人合并行的累计提升幅度（score 域千分制原值：毫秒 / 3BV/s×1000，2026-12-29 张老师定）：
   *  recordTimes24h>1 时带出——xN 行变动幅度取窗口内同项（od 相同）合并各条提升幅度之和，
   *  而非仅最新一条；未合并/非首页口径不带 */
  recordDelta24h?: number;
  /** 头条 BV 极值行（2026-12-12 张老师定）：该行因「级别全站 3BV 最大/最小录像」进头条时
   *  换形态渲染「刷新了 最大高级BV纪录 275」，成绩位显示 BV 数字（无提升值/SUB 标签）；
   *  仅头条板块带出（含 2026-12-13 起 ② 独立 video 路的合成行；getNews 路径恒 undefined） */
  bvExtreme?: "max" | "min";
  /** BV 极值行的 board_3bv 值（配 bvExtreme） */
  bvValue?: number;
}

export interface RankingUser extends UserBrief {
  rank: number;
  score: number;
  videoId: number;
  date: number;
  title: string;
}

export interface VideoListItem {
  id: number;
  level: string;
  status: number;
  createTime: number;
  noflag: boolean;
  board3bv: number;
  realTime: number;
  board: string;
  software: string;
  version: string;
  clicks: number;
  comments: number;
  author: UserBrief | null;
  authorTitle: string;
  /** Phase 5 双体系：旧版称号备选（上传时刻快照评定） */
  authorClassic: { name: string; color: string } | null;
  /** 效率指标 IOE（video_metrics.ioe，无指标行为 null——2026-10-20 列表列显示用） */
  ioe: number | null;
  /** 判雷指标 STNB（video_metrics.stnb，无指标行为 null——2026-10-20 列表列显示用） */
  stnb: number | null;
  /** 吞吐效率 ThrP（video_metrics.thrp，缺行/null——比赛录像区计分项列用，
   *  2026-11-22 张老师需求：计分项非 time/3bv/s/stnb 时以该列替换 3BV/s+STNB） */
  thrp: number | null;
  /** 跨格数 crossings（video_metrics.cp，缺行/null——同上，计分项列显示用） */
  cp: number | null;
  /** 本BV标记（2026-10-28 张老师需求）：首次收集本 BV（3BV 数后小数点角标） */
  firstBv: boolean;
  /** 本BV标记：打破本 BV 个人最好成绩（3BV 数后下标感叹号角标） */
  pbBv: boolean;
  /** 运气盘/不记成绩（2026-11-02 张老师定）：上传时低于级别 3BV 下限（初 2/中 30/高 100），
   *  所有成绩（时间/3BV/s/STNB）划掉展示、不入排行/纪录/聚合；历史录像恒 false */
  noRecord: boolean;
  /** 所属比赛 id（2026-11-22 张老师需求）：video.tournament_id 挂接权威关系；
   *  null=未挂接比赛。列表行「赛」金色下标跳转 /tournaments/:id 用 */
  tournamentId: number | null;
  /** 所属比赛全称（2026-11-22）：「赛」下标 hover 气泡文案；null=未挂接或挂接 id
   *  悬空（理论不存在，挂接入口保证）。与 tournamentId 同真同假 */
  tournamentName: string | null;
  /** 所属比赛英文全称（2026-12-18 i18n）：英文站「赛」下标气泡显示；空=后台未录英文 */
  tournamentNameEn: string | null;
  /** digit_count 单盘合计分（2026-12-25 张老师需求）：比赛录像区「得分」列显示用——
   *  仅 getTourVideosPage 在 digit_count 比赛时回填（SQL 表达式与计分同式），
   *  其余列表恒 undefined（不渲染该列） */
  digitScore?: number;
}

// ---------- 通用 ----------

function toBrief(u: {
  id: bigint;
  chineseName: string;
  englishName: string;
  sex: number;
  avatar: string;
} | null): UserBrief | null {
  if (!u) return null;
  return {
    id: N(u.id),
    chineseName: u.chineseName,
    englishName: u.englishName,
    sex: u.sex,
    avatar: u.avatar,
  };
}

export async function usersByIds(ids: number[]): Promise<Map<number, UserBrief>> {
  if (!ids.length) return new Map();
  const rows = await prisma.user.findMany({ where: { id: { in: ids.map(BigInt) } } });
  return new Map(rows.map((r) => [N(r.id), toBrief(r)!]));
}

/** 当前榜页的真实头像 + 英文名（仅按需查 20 行，避免给 BV/STNB 全量缓存增加字段）。
 *  2026-10-29 气泡需求：同时带回英文名（「姓名（英文名）#ID」hover 气泡用），
 *  更名 rankingUserExtras；返回 Map<uid, {avatar, englishName}>（无头像行 avatar=""）。 */
async function rankingUserExtras(ids: number[]): Promise<Map<number, { avatar: string; englishName: string }>> {
  if (!ids.length) return new Map();
  const rows = await prisma.user.findMany({
    where: { id: { in: ids.map(BigInt) } },
    select: { id: true, avatar: true, englishName: true },
  });
  return new Map(
    rows.map((r) => {
      // 与旧 rankingAvatarsByIds 同口径：只有新版上传 / OAuth 外链 / 旧站 "1" 算真头像
      const real =
        r.avatar.startsWith(AVATAR_UPLOAD_PREFIX) || r.avatar.startsWith("http") || r.avatar === "1";
      return [N(r.id), { avatar: real ? r.avatar : "", englishName: r.englishName }];
    })
  );
}

/** 作者信息 + 军衔（2026-10-13：评论区人名后显示军衔徽章用；BBS 作者同源复用） */
export interface UserBriefWithTitle extends UserBrief {
  /** 19 级军衔（按高级时间绝对阈值评定，distribution 阈值在 assess 内缓存） */
  title: string;
  /** 高级时间（秒，0=无成绩）——需要旧版称号（oldTitle）的场景直接复用，免二次查询 */
  expTime: number;
}

/** usersByIds 之上补军衔（批量：BBS 楼层作者、录像评论作者共用；
 *  2026-11-06 总司令=动态阈值档，按当前成绩评定） */
export async function usersWithTitles(ids: number[]): Promise<Map<number, UserBriefWithTitle>> {
  const [briefs, scores, kingTh] = await Promise.all([
    usersByIds(ids),
    ids.length
      ? prisma.userScores.findMany({
          where: { id: { in: ids.map(BigInt) } },
          select: { id: true, expTime: true },
        })
      : Promise.resolve([]),
    getThunderKingThreshold(),
  ]);
  const expMap = new Map(scores.map((s) => [N(s.id), s.expTime ?? 0]));
  const out = new Map<number, UserBriefWithTitle>();
  for (const [id, b] of briefs) {
    const exp = expMap.get(id) ?? 0;
    out.set(id, { ...b, title: title(exp, kingTh), expTime: exp });
  }
  return out;
}

// ---------- 称号快照（2026-10-17 快照制：写入时取「当时高级成绩 + 是否在榜」） ----------

export interface TitleSnapshot {
  /** 快照时刻高级时间 running best（毫秒，0=无成绩） */
  expTime: number;
  /** 快照时刻是否在榜（user.status=0） */
  ranked: boolean;
}

/**
 * 取用户称号快照（写入 news/comment/bbs/video 时调用）。
 * expTimeOverride：破纪录动态传覆盖前旧值（original.expTime）、入伍/晋升传更新后新值。
 * db 参数可传事务 client（publishNews 事务内免二次开连接）。
 */
export async function userTitleSnapshot(
  userId: number,
  db: Prisma.TransactionClient | typeof prisma = prisma,
  expTimeOverride?: number
): Promise<TitleSnapshot> {
  const [scores, u] = await Promise.all([
    db.userScores.findUnique({
      where: { id: BigInt(userId) },
      select: { expTime: true },
    }),
    db.user.findUnique({ where: { id: BigInt(userId) }, select: { status: true } }),
  ]);
  return {
    expTime: expTimeOverride ?? (scores?.expTime ?? 0),
    ranked: u?.status === 0,
  };
}

/** 录像成绩：time=real_time(ms)，3bvs=board_3bv×1e6/real_time，3BV 过小记负（移植 VideoModel::getScores）
 *  2026-09-24 实现迁至 lib/format（纯模块，供客户端行渲染件共用），此处 re-export 兼容旧引用。 */
export { videoScores } from "./format";

// ---------- 首页 ----------

/**
 * 重缓存 fetcher single-flight（2026-12-11 首页 17s 慢响应巡检，BV 收集判例泛化）：
 * unstable_cache 只缓存结果、不做并发去重——同键 miss/失效窗内 N 个并发请求会
 * 各自执行重 fetcher 互抢 CPU/DB（12-10 实证 8 并发把 2.4s 拉到 26.1s；12-11 首页
 * 头条+合并口径变重后，nginx 日志出现 13~17s 首页 TTFB 挤兑）。此包装在**调用层**
 * 做进程内去重：同参数并发共享同一 Promise，成功/失败都立即删键（不缓存错误，
 * 失败后下一请求可重试）。
 * 2026-12-11 14:35 生产事故修复（首页 500，336651ea 引入）：原实现全部包装层共享
 * 一个 globalThis Map 且键=JSON.stringify(args)——零参 fetcher 全撞 "[]" 键，
 * Promise.all([getHomeBvsGate(), fetchHeadlineGate()]) 并发时头条 gate 拿到
 * bvs gate 的 {beg,int,exp}，gate.time200.beg 即 TypeError（.next-green 实证）。
 * 改为 WeakMap 按被包装 fn 隔离各一份 Map（fn 引用在模块实例内恒定）；
 * 键序列化加 BigInt 安全 replacer（Prisma 整型列漏转 Number 时不再炸序列化）。
 */
type SfMap = Map<string, Promise<unknown>>;
const gSf = globalThis as typeof globalThis & {
  __queriesSingleFlight?: WeakMap<object, SfMap>;
};
const sfMaps = gSf.__queriesSingleFlight ?? (gSf.__queriesSingleFlight = new WeakMap());

/** BigInt 安全序列化（Prisma raw 整型列运行时是 BigInt，直接 stringify 抛 TypeError） */
function sfKey(args: unknown[]): string {
  return JSON.stringify(args, (_k, v) => (typeof v === "bigint" ? Number(v) : v));
}

function singleFlight<A extends unknown[], R>(fn: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  let map = sfMaps.get(fn);
  if (!map) {
    map = new Map();
    sfMaps.set(fn, map);
  }
  return (...args: A): Promise<R> => {
    const key = sfKey(args);
    const hit = map.get(key) as Promise<R> | undefined;
    if (hit) return hit;
    const p = fn(...args).finally(() => map.delete(key));
    map.set(key, p);
    return p;
  };
}


// ---------- 首页重查询结果物化表 home_metric（2026-12-14 张老师「123 一起做」） ----------
//
// 背景：12-13/14 慢日志实证 unstable_cache 重建窗口里 pb 聚合、news count、稀有录像、
// 团队审核量四条 1.5~5.6s 重 SQL 并列，把 Prisma 连接池占满 → 心跳/notify/页面成片
// 排队。unstable_cache 本身已是落盘缓存，病根在「过期/打脏时 fetcher 在请求路径上
// 跑重 SQL」。本层把**结果**按 key 落 DB 表：fetcher 只读表（毫秒），重 SQL 由全局
// 串行的后台刷新器（preheat.ts pump + refreshStaleMetrics）独占承担。
// · 键空间有界（stage 6 档 × 少量组合），注册即固定，不接受请求参数直拼
// · update_time=0 = 标脏（审核收口）；行龄超 ttl 由周期 job 刷新；读端恒返回表值
// · ⚠️ 状态挂 globalThis：同模块被打进多个 server chunk，模块级 Map 各持一份
//   （2026-11-08 生产实证同槽 44~47 份注册表、12-11 singleFlight 同型事故）
type MetricJob = { compute: () => Promise<unknown>; ttlSec: number };
type MetricState = {
  jobs: Map<string, MetricJob>;
  inFlight: Map<string, Promise<unknown>>;
};
const metricG = globalThis as typeof globalThis & { __saoleiHomeMetricV1?: MetricState };
const metricState = (metricG.__saoleiHomeMetricV1 ??= {
  jobs: new Map<string, MetricJob>(),
  inFlight: new Map<string, Promise<unknown>>(),
});
const metricJobs = metricState.jobs;
const metricInFlight = metricState.inFlight;

/** BigInt 保真 JSON（Prisma 整型列运行时是 bigint；{"$b":"123"} 编码，反序列化还原） */
function serializeMetric(v: unknown): string {
  return (
    JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? { $b: x.toString() } : x)) ?? "null"
  );
}
function deserializeMetric<T>(txt: string): T {
  return JSON.parse(txt, (_k, x) =>
    x && typeof x === "object" && typeof (x as { $b?: unknown }).$b === "string"
      ? BigInt((x as { $b: string }).$b)
      : x
  ) as T;
}

/** 注册/刷新一个键（compute 保留原 SQL 作唯一口径源，零漂移）；同键并发去重。 */
async function refreshMetric<T>(key: string, compute: () => Promise<T>): Promise<T> {
  const running = metricInFlight.get(key) as Promise<T> | undefined;
  if (running) return running;
  const p = (async () => {
    const v = await compute();
    const now = Math.floor(Date.now() / 1000);
    await prisma.$executeRaw`
      INSERT INTO home_metric (metric_key, value, update_time)
      VALUES (${key}, ${serializeMetric(v)}, UNIX_TIMESTAMP())
      ON DUPLICATE KEY UPDATE value = VALUES(value), update_time = VALUES(update_time)
    `;
    await hotSet(`hm:${key}`, { v: serializeMetric(v), wm: "", t: now });
    return v;
  })().finally(() => {
    metricInFlight.delete(key);
  });
  metricInFlight.set(key, p as Promise<unknown>);
  return p;
}

/** 读端：恒返回表值（毫秒）。未命中＝首跑自愈同步算一次，后台刷新器会提前填好。
 *  标脏/超龄都交给后台刷新器，读端绝不跑重 SQL（2026-12-14 张老师第①③项口径）。
 *  L1=Redis（2026-12-17 张老师拍板：热路径与 MySQL 连接池彻底隔离，池被重任务
 *  打满时快照读也不再排队）→ miss 落 L2 表并回填 L1。 */
async function readMetric<T>(key: string, compute: () => Promise<T>, ttlSec: number): Promise<T> {
  if (!metricJobs.has(key)) {
    metricJobs.set(key, { compute: compute as () => Promise<unknown>, ttlSec });
  }
  const hot = await hotGet(`hm:${key}`);
  if (hot) return deserializeMetric<T>(hot.v);
  const rows = await prisma.$queryRaw<{ value: string; update_time: bigint }[]>`
    SELECT value, update_time FROM home_metric WHERE metric_key = ${key}
  `;
  const row = rows[0];
  if (row) {
    // L2 命中回填 L1（t 取 L2 真值；回填失败静默）
    void hotSet(`hm:${key}`, { v: row.value, wm: "", t: Number(row.update_time) });
    return deserializeMetric<T>(row.value);
  }
  return refreshMetric(key, compute);
}

/** 后台刷新：按前缀（或全部）刷标脏 / 超龄 / 缺行的键，逐个 await 天然串行
 *  （再叠 preheat.ts 全局单飞，任何时刻 DB 上最多一条重 SQL）。返回刷新键数便于观察。 */
export async function refreshStaleMetrics(prefix = ""): Promise<number> {
  let n = 0;
  const nowSec = Math.floor(Date.now() / 1000);
  for (const [key, job] of metricJobs) {
    if (prefix && !key.startsWith(prefix)) continue;
    const rows = await prisma.$queryRaw<{ update_time: bigint }[]>`
      SELECT update_time FROM home_metric WHERE metric_key = ${key}
    `;
    const t = Number(rows[0]?.update_time ?? 0);
    if (t !== 0 && nowSec - t < job.ttlSec) continue;
    await refreshMetric(key, job.compute);
    n += 1;
  }
  return n;
}

/** 审核收口标脏：保留旧 value 只置 update_time=0，由 kick 对应 job 的后台 run 重算
 *  （fire-and-forget，不拖审核主流程）；表空时 no-op（首跑自愈填充）。
 *  同步清 L1 对应前缀：L2 的 t=0 是权威标记，删键强制读端回落 L2 看到标脏态。 */
export async function markHomeMetricsStale(): Promise<void> {
  await prisma.$executeRaw`UPDATE home_metric SET update_time = 0 WHERE update_time <> 0`;
  await hotDelPrefix("hm:");
}

// 周期兜底：10min 一轮刷全部超龄/标脏键，与上面各 kick 的即时刷新互补
registerPreheat("home-metrics", 600, () => refreshStaleMetrics());


// ---------- 首页重板块快照表 home_board（2026-12-17 张老师「根治首页卡几秒」） ----------
//
// 背景：登录态实时盐（feedsalt）换键后新键 miss，撞上的首个登录访客要在请求内阻塞
// 重建重 SQL（新闻全部档合并口径 ~2s、头条多路聚合 2~4s）——2026-12-17「先算后换」
// 上线后仅存的阻塞路径（部署冷启动由 preheat.sh 预热兜底，TTL 到期由串行泵兜底）。
// 本层把板块行集结果落 DB 表（value+watermark）：读端恒表值毫秒级；盐（内容水位）
// 变化 → 旧值立即返回 + 后台串行重算换行，任何访客零阻塞。语义＝张老师拍板
// 「始终留一份旧缓存不废弃，新值没算好就返回旧值」。与 home_metric 同模式
// （读端绝不跑重 SQL、重算由全局串行泵独占承担），差异：
// · value 为行集 JSON（MEDIUMTEXT），序列化复用 serializeMetric（BigInt 保真）
// · watermark 列存「本值算出时的登录盐」：盐只随真实内容变化（feedsalt 探测），
//   盐=""（访客/探测失败）＝通配不做水位比对（访客键新鲜度由 keep-alive TTL 与
//   审核收口标脏兜底），键空间有界（stage 六档 × 版本，无法被请求参数伪造）
// · 行龄超 TTL 后台重算（窗口滑动/排名衰减类非水位变化），由 preheat 周期触发
//   （converted 板块的 registerPreheat run=读表 → 超龄即入泵）
// · 改口径必须升 board_key 版本号（旧行成孤儿残留，无副作用）
// · ⚠️ 状态挂 globalThis：同模块被打进多个 server chunk，模块级 Map 各持一份
//   （2026-11-08 生产实证同槽 44~47 份注册表判例）
type BoardJob = { compute: () => Promise<unknown>; ttlSec: number };
type BoardState = {
  jobs: Map<string, BoardJob>;
  /** 已排队/在跑的重算键 → 完成 promise（同键并发去重 + 收口链可 await） */
  pending: Map<string, Promise<void>>;
  /** 全局串行泵队尾：任何时刻 DB 上最多一条板块重算 SQL（与 preheat 单飞同约定） */
  chain: Promise<void>;
};
const boardG = globalThis as typeof globalThis & { __saoleiHomeBoardV1?: BoardState };
const boardState = (boardG.__saoleiHomeBoardV1 ??= {
  jobs: new Map<string, BoardJob>(),
  pending: new Map<string, Promise<void>>(),
  chain: Promise.resolve(),
});

/** 写行：value + watermark + update_time=now（幂等 upsert），同步写 L1（泵换新
 *  与首跑自愈的唯一定期写入口，保证 Redis 永不比 L2 旧）。 */
async function writeBoard(key: string, watermark: string, v: unknown): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  await prisma.$executeRaw`
    INSERT INTO home_board (board_key, value, watermark, update_time)
    VALUES (${key}, ${serializeMetric(v)}, ${watermark}, UNIX_TIMESTAMP())
    ON DUPLICATE KEY UPDATE
      value = VALUES(value), watermark = VALUES(watermark), update_time = VALUES(update_time)
  `;
  await hotSet(`hb:${key}`, { v: serializeMetric(v), wm: watermark, t: now });
}

/** 重算一个板块键（入全局串行泵）：compute → 写行。
 *  salt 语义：传值＝登录访客水位比对触发的重算（写回该盐，= 当前内容水位）；
 *  省略＝keep-alive/收口标脏路径（保留行上现有水位，防访客上下文把水位抹成 ""）。
 *  返回 promise 在本键写行完成后 resolve（收口链可 await，读端 fire-and-forget）。 */
function scheduleBoardRefresh(key: string, salt?: string): Promise<void> {
  const existing = boardState.pending.get(key);
  if (existing) return existing;
  const p = (async () => {
    await boardState.chain.catch(() => {}); // 排队：前序任务异常不阻断本键
    const job = boardState.jobs.get(key);
    if (!job) return;
    try {
      let wm = salt ?? "";
      if (salt === undefined) {
        const rows = await prisma.$queryRaw<{ watermark: string }[]>`
          SELECT watermark FROM home_board WHERE board_key = ${key}`;
        wm = rows[0]?.watermark ?? "";
      }
      const v = await job.compute();
      await writeBoard(key, wm, v);
    } catch (e) {
      console.error(
        `[home-board] 板块重算失败（${key}）:`,
        e instanceof Error ? e.message : e
      );
    }
  })().finally(() => {
    boardState.pending.delete(key);
  });
  boardState.pending.set(key, p);
  boardState.chain = p;
  return p;
}

/** 板块读端：恒返回表值（毫秒级）。无行＝首跑自愈同步算一次写行（之后恒毫秒）。
 *  水位变化/标脏/超龄 → 旧值立即返回 + 后台串行重算（张老师拍板语义，零阻塞）。
 *  表不存在等 DB 异常 → 降级直算（部署序差安全：SQL 迁移先于/后于代码都可用）。
 *  L1=Redis 信封（2026-12-17）：读端热路径不碰 MySQL 连接池；信封镜像 L2 行，
 *  水位比对/标脏/超龄判定在两层语义一致。 */
async function readBoard<T>(
  key: string,
  compute: () => Promise<T>,
  salt: string,
  ttlSec: number
): Promise<T> {
  if (!boardState.jobs.has(key)) {
    boardState.jobs.set(key, { compute: compute as () => Promise<unknown>, ttlSec });
  }
  type Row = { value: string; watermark: string; update_time: bigint };
  const hot = await hotGet(`hb:${key}`);
  let row: Row | undefined;
  if (hot) {
    // L1 命中：bigint 列运行时形态对齐（update_time 一律走 Number 判定）
    row = { value: hot.v, watermark: hot.wm, update_time: BigInt(hot.t) };
  } else {
    try {
      const rows = await prisma.$queryRaw<Row[]>`SELECT value, watermark, update_time FROM home_board WHERE board_key = ${key}`;
      row = rows[0];
    } catch {
      return compute();
    }
    if (row) {
      void hotSet(`hb:${key}`, { v: row.value, wm: row.watermark, t: Number(row.update_time) });
    }
  }
  if (!row) {
    const v = await compute();
    await writeBoard(key, salt, v).catch(() => {});
    return v;
  }
  const t = Number(row.update_time);
  const nowSec = Math.floor(Date.now() / 1000);
  const staleWm = salt !== "" && row.watermark !== salt;
  const dirty = t === 0; // 审核收口 markHomeBoardsStale 标脏（保留旧值语义）
  const aged = t !== 0 && nowSec - t > ttlSec;
  if (staleWm || dirty || aged) {
    void scheduleBoardRefresh(key, staleWm ? salt : undefined);
  }
  return deserializeMetric<T>(row.value);
}

/** 审核收口标脏：保留旧 value/watermark 只置 update_time=0，读端下次访问触发重算。
 *  收口链在标脏后 refreshStaleBoards 主动换新（保证客户端水位轮询完成即全板块新值）。
 *  同步清 L1：L2 的 t=0 是权威标记，删键强制读端回落 L2 看到标脏态。 */
export async function markHomeBoardsStale(): Promise<void> {
  await prisma.$executeRaw`UPDATE home_board SET update_time = 0 WHERE update_time <> 0`;
  await hotDelPrefix("hb:");
}

/** 刷新标脏/超龄的板块键（prefix 过滤），逐键 await 天然串行（再叠串行泵双保险）。
 *  读端：审核收口链 await 调用（水位轮询语义）；keep-alive：preheat 周期触发。
 *  返回刷新键数便于观察。 */
export async function refreshStaleBoards(prefix = ""): Promise<number> {
  const nowSec = Math.floor(Date.now() / 1000);
  let n = 0;
  for (const [key, job] of boardState.jobs) {
    if (prefix && !key.startsWith(prefix)) continue;
    const rows = await prisma.$queryRaw<{ update_time: bigint }[]>`
      SELECT update_time FROM home_board WHERE board_key = ${key}`;
    const t = Number(rows[0]?.update_time ?? 0);
    if (t !== 0 && nowSec - t < job.ttlSec) continue;
    await scheduleBoardRefresh(key);
    n += 1;
  }
  return n;
}

/** 一级页第一页快照入口（2026-12-17 张老师扩展）：排行（全国/BV/STNB/IOE/进步/活跃/
 *  地区/世界）、比赛、录像列表第一页统一走 home_board 快照（复用读端+串行泵+Redis L1）。
 *  salt=""＝通配（无水位语义），行龄超 TTL 后台串行重算（首访触发 + preheat-cron
 *  keep-alive，零阻塞）；键须有界（枚举维度组合，禁请求参数直拼）。 */
export function boardSnapshot<T>(
  key: string,
  compute: () => Promise<T>,
  ttlSec = RANKING_SNAPSHOT_TTL
): Promise<T> {
  return readBoard(key, compute, "", ttlSec);
}

/** 一级页快照重算窗口：排行榜/列表可容忍的旧值时长（10 分钟，张老师「保证加载速度」） */
const RANKING_SNAPSHOT_TTL = 600;


// 2026-11-03 首页缓存永续化（张老师报告「点首页经常卡几秒」）：这两条此前裸查，
// 每次首页请求都直打 DB；挂 5 分钟缓存后配合生产 cron 常态预热
// （scripts/preheat-cron.sh，每分钟对活跃槽跑 slim 清单），缓存条目永不过期，
// 重建成本全部由预热请求承担、访客永远命中热缓存。改查询逻辑须升版本号。
// 2026-11-06 张老师需求：管理员批量审核完录像后首页动态要立刻可见——挂 "home-news"
// tag，审核管线经 refreshHomeNewsCache() 主动失效+即时重建，不等 5 分钟 TTL。
// 2026-11-09 张老师需求：登录态首页动态流实时化。访客路径零变化（salt=""，键与原
// 条目等价，预热体系照常保温）；登录态带水位盐（feedsalt 探测，page.tsx 传入）。
// 盐作普通字符串参数（非函数内自取）：queries.ts 会被客户端 bundle 引到（BbsFeed 链），
// 静态 import feedsalt→auth→next/headers 会炸 Client 编译（E394 同源陷阱）。
// 2026-12-17 根治首页卡顿（张老师拍板「始终留一份旧缓存不废弃」）：改读 home_board
// 快照表——读端恒表值毫秒级；盐变化/标脏/超龄 → 旧值立即返回 + 后台串行重算换行，
// 任何访客零阻塞（换键 miss 阻塞重建 ~2s 的路径就此消失）。
// 演进史（口径变更升键）：v3=11-22 home 口径排除完赛纯保底动态（floorOnly）；
// v4=12-11 首页同人合并；v5=12-12 白名单撤 STAR(54)/NEWBIE(10)；
// v7=12-15 窗口改「过滤口径产出+渐进翻倍」；v8=12-15 四修窗口 7 天放宽到 30 天；
// v10=12-23 首页白名单扩入 STNB 纪录新闻（type=60，张老师需求）——行集变必须升键。
// v11=12-25 NF 纪录动态入流 + 同人合并 NF 同键隔离（NF 行不与 flag 行互并）——行集变必须升键。
// v12=12-29 行载荷变：STNB 3 位小数精确值 crx/orx + xN 合并行提升幅度和 recordDelta24h（张老师定）。
export async function getHomeNews(salt = "", limit = HOME_NEWS_NUMBER): Promise<NewsItem[]> {
  if (limit !== HOME_NEWS_NUMBER) return getNews({ limit, home: true }); // 非默认 limit 无既有调用方，防御性直查
  return readBoard(
    "home-news-live-v12",
    () => getNews({ limit, home: true }),
    salt,
    REVALIDATE_HOME_CACHE
  );
}

export async function getNewbies(salt = "", limit = HOME_NEWBIE_NUMBER): Promise<NewsItem[]> {
  return fetchNewbiesCached(salt, limit);
}

// 首页新闻流**阶段档**行查询（2026-12-11 张老师需求「筛选记忆」二轮：筛选档落 cookie
// 后 SSR 直出记忆档数据）。键空间 = stage 六档，有界（盐不入键——快照表水位列承载
// 登录态实时语义，见 home_board 段注释）；「全部」档走 getHomeNews（同人合并口径）。
// 演进史：v2=12-15 新闻流窗口化；v4=12-15 四修窗口 7 天放宽到 30 天；
// v6=12-23 白名单扩入 STNB 纪录新闻（type=60）——阶段档行集同变，必须升键。
// v7=12-25 NF 纪录动态入流 + 同人合并 NF 同键隔离——阶段档行集同变，必须升键。
// v8=12-29 行载荷变：STNB 3 位小数精确值 + xN 提升幅度和（张老师定）。
export async function getHomeNewsFeed(
  salt: string,
  stage: FeedStage,
  limit = HOME_NEWS_NUMBER
): Promise<NewsItem[]> {
  if (!stage) return getHomeNews(salt, limit);
  if (limit !== HOME_NEWS_NUMBER || !(STAGE_KEYS as string[]).includes(stage)) {
    // 非默认 limit / 键空间外档位（防御）：直查，不落快照表
    return getNews({ limit, home: true, stage });
  }
  return readBoard(
    `home-news-stage-v8:${stage}`,
    () => getNews({ limit, home: true, stage }),
    salt,
    REVALIDATE_HOME_CACHE
  );
}

// 入伍新兵随动态流水位同步刷新（2026-10-13 定：不单独走实时，复用 news 盐零探测成本）
const fetchNewbiesCached = singleFlight(
  unstable_cache(
    async (salt: string, limit: number) => getNews({ type: NEWS_TYPE.NEWBIE, limit }),
    ["home-newbies-live-v1"],
    { revalidate: REVALIDATE_HOME_CACHE, tags: ["home-news"] }
  )
);

// 预热注册传空盐＝访客键（2026-11-09 登录态实时化后：预热体系服务访客路径，
// 登录态热键由登录访问自然保温；访客站多数，热键命中结构不变）
registerPreheat("home-news", REVALIDATE_HOME_CACHE, () => getHomeNews());
registerPreheat("home-newbies", REVALIDATE_HOME_CACHE, () => getNewbies());

/**
 * 动态级别筛选的 where 片段（展开到 where 顶层）。
 * 老站（MSSQL 原样搬入的 4.1 万条 type=20）写的是带空格 JSON `{"lv": "beg", ...}`，
 * 新站写紧凑 JSON `{"lv":"beg"}`——必须两种形态都匹配，否则筛选级别后
 * 3bvs 纪录动态（老站形态）全部漏掉（2026-10-16 张老师报告）。
 */
function newsLevelFilter(level: string) {
  return {
    OR: [
      { detailsData: { contains: `"lv":"${level}"` } },
      { detailsData: { contains: `"lv": "${level}"` } },
    ],
  };
}

/** 级别筛选只在「成绩类动态」里匹配（2026-11-27 张老师定）。
 *  背景：录像评论动态（type=52）的 details.lv 记的是**被评论录像**的级别，级别筛选只按
 *  details_data 的 lv 串匹配、不限类型，于是用户主页「初级」tab 里冒出
 *  「评论了录像 岳慎哲 的 初级 1.74NF」（张老师 2026-10-27 报告）。
 *  级别 tab 的语义＝该用户在该级别的正式成绩纪录（time/3bvs），
 *  评论一律不在其内（要看去「全部」或「论坛」）。地区/全国纪录同为成绩类，一并保留口径。
 *  2026-11-27 张老师定：BV 收集动态（57）撤出级别筛选（仍可在「全部」tab 查看）；
 *  2026-12-16 张老师定（翻案）：新BV（kind=first）与破PB（kind=pb）动态重新纳入
 *  级别筛选——BV 收集动态的 details.lv 即录像级别（review.ts 写入点），按 lv 串
 *  正常匹配，两种 kind 都随级别 tab 显示。 */
const NEWS_LEVEL_TYPES: number[] = [
  NEWS_TYPE.PERSON_RECORD,
  NEWS_TYPE.AREA_RECORD,
  NEWS_TYPE.NATION_RECORD,
  NEWS_TYPE.BV_RECORD,
  // STNB 纪录新闻（2026-12-23 type=60）：details.lv 即录像级别（stnbnews.ts 写入点），
  // 属成绩类纪录动态，随级别 tab 正常显示
  NEWS_TYPE.STNB_RECORD,
];

/**
 * 纪录动态行的有效评定高级时间 SQL（2026-10-31，与 assess.recordNewsExpTime 严格同语义）：
 * 纪录类动态（type 20/21/22 + STNB 纪录新闻 60，2026-12-23 起）且 details lv=exp
 * （LIKE 双形态匹配，同 newsLevelFilter 口径）时
 * eff = min(非零快照 exp_time, 关联录像 real_time)；其余行一律维持快照原值。
 * 背景（张老师 2026-10-31 报告）：张子豪 69.89 破高级时间纪录动态（news 1228072，
 * 快照 exp_time=73924 → 士兵档），徽章按本盘 real_time=69889 评少尉——阶段筛选若只看
 * 裸快照就会出现「徽章少尉、档在士兵」错位。阶段筛选必须与徽章同口径（recordNewsExpTime
 * = 快照与 rt 取优），故档位条件必须进 SQL（Prisma 无跨表标量比较）。
 * COALESCE/NULLIF 串联处理零值：任一方为 0 视为缺席取另一方，双方皆 0 → 0（预备役→士兵）。
 * ⚠️ 仅在已 LEFT JOIN video_info vi（ON vi.id = n.reference）的查询里可用。
 * od=time 行 cr 恒等于本盘 real_time，rt 缺席的孤儿动态（脏数据）按快照评定，微差可接受。
 */
const NEWS_RECORD_TYPE_SQL = `${NEWS_TYPE.PERSON_RECORD},${NEWS_TYPE.AREA_RECORD},${NEWS_TYPE.NATION_RECORD},${NEWS_TYPE.STNB_RECORD}`;
/** 别名参数化（2026-12-11 首页同人合并）：相关子查询里合并同伴要以 n2/vi2 评同一套档 */
function newsPromotedExpSql(n = "n", vi = "vi"): string {
  return (
    `CASE WHEN ${n}.type IN (${NEWS_RECORD_TYPE_SQL}) ` +
    `AND (${n}.details_data LIKE '%"lv":"exp"%' OR ${n}.details_data LIKE '%"lv": "exp"%') ` +
    `THEN COALESCE(LEAST(NULLIF(${n}.exp_time, 0), NULLIF(${vi}.real_time, 0)), NULLIF(${n}.exp_time, 0), NULLIF(${vi}.real_time, 0), 0) ` +
    `ELSE ${n}.exp_time END`
  );
}

/**
 * 首页动态阶段筛选 SQL 条件（2026-10-29 张老师定，2026-10-31 改按有效评定时间分档）。
 * 档界与 videoStageCond 同（见 lib/stage.ts）：
 *   将帅 0<t<50s / 校尉 50~70s / 士兵 t≥70s ∪ t=0（预备役归士兵）/
 *   神界 ranked=1 且 0<t<60s（雷帝~雷仙）/ 人界=其余。
 * STAR（54）任何档一律排除（2026-10-29 定「只进全部 tab」；2026-12-12 推翻——
 * 连「全部」tab 也不进，只进关注流+个人主页，由 NEWS_HOME_TYPES 白名单收窄实现，
 * 本排除保留为档位条件自洽兜底）。入伍（10）sol 档由外层 home 分支 OR 放行（2026-12-12）。
 */
function newsStageSqlCond(stage: FeedStage, n = "n", vi = "vi"): string {
  const t = newsPromotedExpSql(n, vi);
  switch (stage) {
    case "gen":
      return `${n}.type <> ${NEWS_TYPE.STAR} AND ${t} > 0 AND ${t} < ${STAGE_EXP.GENERAL_MAX}`;
    case "col":
      return `${n}.type <> ${NEWS_TYPE.STAR} AND ${t} >= ${STAGE_EXP.GENERAL_MAX} AND ${t} < ${STAGE_EXP.FIELD_MAX}`;
    case "sol":
      return `${n}.type <> ${NEWS_TYPE.STAR} AND (${t} = 0 OR ${t} >= ${STAGE_EXP.FIELD_MAX})`;
    case "god":
      return `${n}.type <> ${NEWS_TYPE.STAR} AND n.ranked = 1 AND ${t} > 0 AND ${t} < ${STAGE_EXP.GOD_MAX}`;
    case "man":
      return `${n}.type <> ${NEWS_TYPE.STAR} AND NOT (n.ranked = 1 AND ${t} > 0 AND ${t} < ${STAGE_EXP.GOD_MAX})`;
    default:
      return "";
  }
}

// ---------- 首页新闻流新口径（2026-12-11 张老师定）：3BV/s 闸 + 同人合并 ----------
//
// 【3BV/s 闸】3BV/s 破纪录动态（details.od=3bvs）只有成绩在该级别 3BV/s 全站排行前 500 名以内
// （新成绩 ≥ 第 500 名的成绩）才进首页新闻流；时间纪录不受限。阈值口径同评级标准页
// /page/rating 的阈值来源（scripts/reset-distribution.mjs getDistributionScore：user_scores 该级别
// 3bvs>0 按降序第 N 名；评级页档位是前 450 / 前 550 名，500 不在档上，故按同人群同算法现取第 500 名）。
// 动因：上首页的破纪录动态约 46% 是 3BV/s 纪录，其中大量是远在 500 名外的低含金量行。
//
// 【同人合并】同一玩家同级别 24 小时内的多条破纪录动态，首页只留最新一条（其余被「合并掉」
// 不进行集、不计数），最新一条行尾显示绿色「xN」+ hover 气泡「24小时内第N次」（N=窗口内含本条的条数）。
// 动因：53% 是同人同级别 12 小时内重复破纪录（最多一晚 7 行），把别人的成绩顶出第一页。
// 合并键＝同玩家 + 同级别（details.lv）——时间纪录与 3BV/s 纪录互并（同为「破纪录」），三个级别各自独立；
// 「更晚」按动态流排序键 (create_time, id) 判定；合并同伴必须是**当前 tab 下首页可见**的破纪录行
// （同 home 口径 + 3BV/s 闸 + 阶段档条件），否则阶段档 tab 会出现「两条都不显示」的空洞。
//
// 共同口径：
// · 只对新站时期的动态生效（create_time ≥ NEWS_HOME_RULES_SINCE）：老站同步存量不参与——
//   存量 13 万行逐行跑相关子查询会让首页总数统计从 0.25s 涨到 1.8s（本地实测），新站段仅两千余行；
// · 仅首页口径（home）生效：个人主页 / 关注流 / 纪录链重放（syncRecordNewsChain，
//   「一行一个链点」）分毫不动——**绝不能改写 news 行**，闸与合并在查询层做；
// · 值一律走 ? 参数（阈值三连按 beg/int/exp 顺序），SQL 文本只拼常量与白名单别名；
// · 改口径必须同批升 home-news-live / news-count 缓存键版本。
/** 新口径起始时刻（unix 秒）＝2026-09-24 00:00:00 +08:00 新站起点，之前的动态不参与闸与合并 */
const NEWS_HOME_RULES_SINCE = 1790179200;
/** 合并窗口（秒） */
const NEWS_MERGE_WINDOW = 86400;
/** 3BV/s 闸名次：新成绩须在该级别 3BV/s 全站排行前 500 名以内 */
const HOME_BVS_GATE_RANK = 500;

interface HomeBvsGate {
  /** 各级别 3BV/s 第 500 名的成绩（score 域值＝board_3bv×1e6/real_time，整数） */
  beg: number;
  int: number;
  exp: number;
}

async function homeBvsGateImpl(): Promise<HomeBvsGate> {
  const skip = HOME_BVS_GATE_RANK - 1;
  const [b, i, e] = await Promise.all([
    prisma.userScores.findFirst({ where: { beg3bvs: { gt: 0 } }, orderBy: { beg3bvs: "desc" }, skip, select: { beg3bvs: true } }),
    prisma.userScores.findFirst({ where: { int3bvs: { gt: 0 } }, orderBy: { int3bvs: "desc" }, skip, select: { int3bvs: true } }),
    prisma.userScores.findFirst({ where: { exp3bvs: { gt: 0 } }, orderBy: { exp3bvs: "desc" }, skip, select: { exp3bvs: true } }),
  ]);
  // 该级别不足 500 人时取不到行 → 阈值 0（人人过闸）
  return { beg: b?.beg3bvs ?? 0, int: i?.int3bvs ?? 0, exp: e?.exp3bvs ?? 0 };
}

/** 5 分钟缓存：排行每天都在变，自动跟随（索引 user_scores_*_3bvs_idx，单查 ~40ms） */
const fetchHomeBvsGate = singleFlight(
  unstable_cache(homeBvsGateImpl, ["home-bvs-gate-v1"], {
    revalidate: REVALIDATE_HOME_CACHE,
  })
);

async function getHomeBvsGate(): Promise<HomeBvsGate> {
  return fetchHomeBvsGate();
}

/** details_data 字段归一取值：取最后一个 "<key>": 之后到首个逗号的片段并去空格——
 *  老站形态 `"lv": "beg"` 与新站形态 `"lv":"beg"` 归一到同一串（值仍带引号），供两行等值比较 */
function newsFieldSql(a: string, key: string): string {
  return `REPLACE(SUBSTRING_INDEX(SUBSTRING_INDEX(${a}.details_data, '"${key}":', -1), ',', 1), ' ', '')`;
}

/** details.cr（新成绩，score 域整数）。
 *  ⚠️ 必须先 REPLACE 掉双引号再 CAST：MySQL `CAST('"3500"' AS SIGNED)` 得 0 而非 3500（2026-12-11 实测）——
 *  老站同步写的字符串形态 `"cr":"3500"`（新站段 09-24～10-20 共 171 行，含中级 6.041）不去引号会被闸一律误杀 */
function newsCrSql(a: string): string {
  const raw = `SUBSTRING_INDEX(SUBSTRING_INDEX(SUBSTRING(${a}.details_data, LOCATE('"cr":', ${a}.details_data) + 5), ',', 1), '}', 1)`;
  return `CAST(REPLACE(${raw}, '"', '') AS SIGNED)`;
}

/** details.top（STNB 纪录新闻 type=60 写入时刻全站名次快照，整数）：形态同 newsCrSql。
 *  无 "top" 键的行（type 20/21/22 等）IF 守卫返回 0，防 SUBSTRING 位移误切出数字 */
function newsTopSql(a: string): string {
  const raw = `SUBSTRING_INDEX(SUBSTRING_INDEX(SUBSTRING(${a}.details_data, LOCATE('"top":', ${a}.details_data) + 6), ',', 1), '}', 1)`;
  return `IF(LOCATE('"top":', ${a}.details_data) > 0, CAST(REPLACE(${raw}, '"', '') AS SIGNED), 0)`;
}

/** 3BV/s 闸：本行**通过**闸的条件＝不是 3BV/s 纪录行，或是且新成绩 ≥ 该级别第 500 名成绩。
 *  带 3 个 ? （阈值 beg / int / exp 顺序，见 gateParams） */
function newsBvsGateSql(a: string): string {
  const od = newsFieldSql(a, "od");
  const lv = newsFieldSql(a, "lv");
  const cr = newsCrSql(a);
  return (
    `NOT (${od} = '"3bvs"' AND NOT ((${lv} = '"beg"' AND ${cr} >= ?) OR (${lv} = '"int"' AND ${cr} >= ?)` +
    ` OR (${lv} = '"exp"' AND ${cr} >= ?)))`
  );
}

function gateParams(g: HomeBvsGate): number[] {
  return [g.beg, g.int, g.exp];
}

/** 合并同伴（同玩家同级别的破纪录行，别名 a / 其录像别名 j）在首页可见的 SQL 条件：
 *  类型 + 首页破纪录闸（exp_time/ranked≠0、首创行 or=0 双形态排除，同 home 口径）+ 3BV/s 闸 + 阶段档
 *  + NF 同键隔离（2026-12-25：NF 纪录行与 flag 纪录行是两类纪录，互不合并——
 *  同键比较用 LOCATE('"nf":1') 判 NF，老行无 nf 键/落 nf:0 两侧同判 false）。
 *  返回 sql 与其 ? 参数（调用方按 SQL 文本里的出现顺序拼接参数；外层行别名恒为 n） */
function newsMergePeerSql(stage: FeedStage, a: string, j: string, gate: HomeBvsGate): { sql: string; params: number[] } {
  const marks = NEWS_RECORD_FIRST_MARKS.map((m) => `${a}.details_data NOT LIKE '%${m}%'`).join(" AND ");
  return {
    sql:
      `${a}.type = ${NEWS_TYPE.PERSON_RECORD} AND ${a}.exp_time <> 0 AND ${a}.ranked <> 0 AND ${marks}` +
      (stage ? ` AND ${newsStageSqlCond(stage, a, j)}` : "") +
      ` AND ${newsBvsGateSql(a)}` +
      ` AND (LOCATE('"nf":1', ${a}.details_data) > 0) = (LOCATE('"nf":1', n.details_data) > 0)`,
    params: gateParams(gate),
  };
}

/** 行内「24 小时内第 N 次」计数的标量子查询（首页 raw 路径 SELECT 列，仅破纪录行计算）：
 *  窗口 [本条-24h, 本条] 内排序键不晚于本条的同人同级首页可见破纪录行数（含本条）。
 *  ⚠️ 进 SELECT 列表——它的 ? 参数必须排在 WHERE 参数之前 */
function newsRecordTimesSql(stage: FeedStage, gate: HomeBvsGate): { sql: string; params: number[] } {
  const join = stage ? " LEFT JOIN video_info vi3 ON vi3.id = n3.reference" : "";
  const peer = newsMergePeerSql(stage, "n3", "vi3", gate);
  return {
    sql:
      `CASE WHEN n.type = ${NEWS_TYPE.PERSON_RECORD} AND n.create_time >= ${NEWS_HOME_RULES_SINCE} THEN (` +
      `SELECT COUNT(*) FROM news n3${join} WHERE n3.user = n.user AND ${peer.sql}` +
      ` AND n3.create_time >= n.create_time - ${NEWS_MERGE_WINDOW} AND n3.create_time <= n.create_time` +
      ` AND (n3.create_time < n.create_time OR (n3.create_time = n.create_time AND n3.id <= n.id))` +
      ` AND ${newsFieldSql("n3", "lv")} = ${newsFieldSql("n", "lv")}) ELSE 0 END`,
    params: peer.params,
  };
}

/** home 口径追加到 WHERE 的两条（2026-12-11）：① 3BV/s 闸（外层行）② 被更晚的同人同级破纪录合并掉。
 *  两条共用「老站存量豁免」前缀；参数顺序＝①的 3 个阈值 → ②里同伴子查询的 3 个阈值 */
function newsHomeExtraSql(stage: FeedStage, gate: HomeBvsGate): { conds: string[]; params: number[] } {
  const join = stage ? " LEFT JOIN video_info vi2 ON vi2.id = n2.reference" : "";
  const peer = newsMergePeerSql(stage, "n2", "vi2", gate);
  return {
    conds: [
      `(n.type <> ${NEWS_TYPE.PERSON_RECORD} OR n.create_time < ${NEWS_HOME_RULES_SINCE} OR ${newsBvsGateSql("n")})`,
      `(n.type <> ${NEWS_TYPE.PERSON_RECORD} OR n.create_time < ${NEWS_HOME_RULES_SINCE} OR NOT EXISTS (` +
        `SELECT 1 FROM news n2${join} WHERE n2.user = n.user AND ${peer.sql}` +
        ` AND (n2.create_time > n.create_time OR (n2.create_time = n.create_time AND n2.id > n.id))` +
        ` AND n2.create_time <= n.create_time + ${NEWS_MERGE_WINDOW}` +
        ` AND ${newsFieldSql("n2", "lv")} = ${newsFieldSql("n", "lv")}))`,
    ],
    params: [...gateParams(gate), ...peer.params],
  };
}

/** 行 → 「24 小时内第 N 次」：raw 路径行自带 times 列（Prisma 行没有该列，故按可选属性取）；
 *  页码模式 ids 路径的行由 id 预查映射补；其余 0 */
function newsRowTimes(r: { id: bigint }, times24h?: Map<number, number>): number {
  const t = (r as { times?: bigint | null }).times;
  return t !== undefined && t !== null ? N(t) : (times24h?.get(N(r.id)) ?? 0);
}

/** 页码模式 id 预查结果 → id→N 映射（仅带 times 列的行入表） */
function newsTimesMap(rows: { id: bigint; times?: bigint | null }[]): Map<number, number> {
  return new Map(
    rows
      .filter((r) => r.times !== undefined && r.times !== null)
      .map((r) => [N(r.id), N(r.times as bigint)] as [number, number])
  );
}

/** 合并行提升幅度之和批量查询（2026-12-29 张老师定：xN 行变动幅度＝多项之和而非最后一次）。
 *  只对当前页 recordTimes24h>1 的破纪录行补查一次（外层 n.id IN 主键点查）；
 *  同伴窗口/可见性条件与 newsRecordTimesSql 完全同款（复用 newsMergePeerSql），
 *  另限 details.od 与本行相同——同项（time 或 3bvs）才累加，跨单位不混加。
 *  单条提升取 ABS(cr-or)（与渲染层 formatDelta 绝对量同口径），返回 score 域千分制原值之和。 */
async function fetchMergedDeltaSum(
  ids: number[],
  stage: FeedStage | "",
  gate: HomeBvsGate
): Promise<Map<number, number>> {
  const map = new Map<number, number>();
  if (!ids.length) return map;
  const join = stage ? " LEFT JOIN video_info vi3 ON vi3.id = n3.reference" : "";
  const peer = newsMergePeerSql(stage, "n3", "vi3", gate);
  const cr3 = newsCrSql("n3");
  const or3 = newsOrNumSql("n3");
  const sub =
    `(SELECT COALESCE(SUM(ABS(${cr3} - ${or3})), 0) FROM news n3${join}` +
    ` WHERE n3.user = n.user AND ${peer.sql}` +
    ` AND n3.create_time >= n.create_time - ${NEWS_MERGE_WINDOW} AND n3.create_time <= n.create_time` +
    ` AND (n3.create_time < n.create_time OR (n3.create_time = n.create_time AND n3.id <= n.id))` +
    ` AND ${newsFieldSql("n3", "lv")} = ${newsFieldSql("n", "lv")}` +
    ` AND ${newsFieldSql("n3", "od")} = ${newsFieldSql("n", "od")})`;
  const inMarks = ids.map(() => "?").join(",");
  const rows = await prisma.$queryRawUnsafe<{ id: bigint; dsum: unknown }[]>(
    `SELECT n.id AS id, ${sub} AS dsum FROM news n WHERE n.id IN (${inMarks})`,
    ...peer.params,
    ...ids.map((id) => BigInt(id))
  );
  for (const r of rows) {
    const v = Number(r.dsum ?? 0);
    if (v > 0) map.set(N(r.id), v);
  }
  return map;
}

// ---------- 首页头条板块（2026-12-12 四类新口径 + 全部/纪录/比赛筛选器；
//            12-11 张老师定「TOP 成绩先下掉，想清楚了再加」，
//            原①TOP20 成绩 video 路整体移除——完整实现在 d4a7d6ab 历史，加回时从那里取） ----------
//
// 新闻流之上的固定 9 席精选（不翻页），候选两路汇聚后统一动态排序（张老师定：
// 不做固定席位混排，所有符合头条标准的候选一起按动态排序竞争 9 席；前端筛选器
// 全部/纪录档是对这 9 席按类别显隐，见 HeadlinesTabs）：
// news 路（①④，候选集＝当前首页新闻口径可见行的子集，newsFeedSqlParts({home:true}) 全套：
//   类型白名单 + 首创行/exp_time/ranked 闸 + 3BV/s 500 名闸 + 同人合并隐藏）：
//   ① 各级别时间 / 3BV/s / STNB 进入全站 TOP200 的新纪录（cr 与第 200 名阈值比）；
//   ④ 刷出整数 SUB 标签（限 100 以内）的高级时间纪录（subMilestone 同口径跨档：or ≥ g 且 cr < g）；
// bv 路（②，独立 video 路，2026-12-13 张老师定「保留 24 为真·全站最小中级 BV」；
//        2026-12-18 张老师定「只允许严格更优」——平极值不再上头条）：
//   ② 各级别全站 3BV 最大/最小界限的**突破者**录像——headline_bv_extreme 的
//      min/max_holder_id 在上传扩边时仅于「严格突破现行极值」时写入（平极值不动），
//      由此 id 直查录像合成 BV 极值动态行「刷新了 最小初级BV纪录 1」，不依赖 news 行。
//      平极值（如全网已有四个 1BV 再打 1BV）不生成头条行；保持者录像被屏蔽则该行
//      随 JOIN status<>0 自然消失（极值不回缩，等下次严格突破换新 holder）。
// comp 路（③⑤⑥，getHeadlineCompRows）：
//   ③ 各比赛的最佳比赛记录刷新（排名快照口径第 1 名，getTourRanking 同源现算）；
//   ⑤ 比赛启动报名（未结束比赛的报名中/进行中行）；
//   ⑥ 比赛结束（已结束比赛 + 第 1 名是谁）。
// 排序＝TOP 质量系数（1.4 − 0.2·lg(TOP排名)，限 0.7~1.4）÷ 动态天数^1.2 重力衰减。
// 比赛档（12-12 张老师二轮定，共享池实测指正）：比赛行按动态时刻衰减、比赛结束后不再有
// 新动态，必然掉出前 9 → 比赛档恒空。故比赛档改独立列表：③⑤⑥行按动态时刻倒序前 9
// 直出（getHomeHeadlines 的 compRows），不与新闻路抢席位；「全部」档仍为统一动态排序。
// TOP 排名取法（张老师定）：时间/3BV/s/STNB 按玩家榜（user_scores / user_stnb_best）严格更优数+1；
//   ②BV 界限与③⑤⑥比赛三类行顶格 1.4；④SUB 标签按 SUB 档秒值当排名。同一条行多维度命中取系数最大者；
//   同人同级别只留综合分最高的一条（③行无级别按同人留一条；⑤⑥行主体是比赛，每赛一条）。
// 阈值/排名底表走 gate 5min 缓存 + JS 二分（替代逐行相关子查询）；改口径必须升 home-headlines 缓存键版本。
/** 头条收录名次阈值（张老师 2026-12-12 四类口径）：TOP200 新纪录 */
const HEADLINE_RANK_NEW = 200;
/** STNB 纪录新闻（type=60）进头条的名次阈值（张老师 2026-12-23 定：Time/3BV/s 是 TOP200，STNB 是 TOP50） */
const HEADLINE_STNB_NEWS_RANK = 50;
/** SUB 大关档位（subMilestone 同款：60 以下每 5s、以上每 10s），降序排列 */
const HEADLINE_SUB_GATES = [100, 90, 80, 70, 60, 55, 50, 45, 40, 35, 30];

/** details.or（旧成绩）数值 SQL：老站字符串形态带引号，必须 REPLACE 掉再 CAST
 *  （同 newsCrSql 的 CAST('"3500"')=0 坑） */
function newsOrNumSql(a: string): string {
  return `CAST(REPLACE(SUBSTRING_INDEX(SUBSTRING_INDEX(${a}.details_data, '"or":', -1), ',', 1), '"', '') AS SIGNED)`;
}

interface HeadlineGate {
  /** 各级别时间第 200 名（毫秒）——TOP200 新纪录闸（news 路） */
  time200: { beg: number; int: number; exp: number };
  /** 各级别 3BV/s 第 200 名（score 域 ×1000，降序；新成绩 ≥ 阈值入选） */
  bvs200: { beg: number; int: number; exp: number };
  /** 各级别 STNB 第 200 名（user_stnb_best 降序；录像 stnb ≥ 阈值入选） */
  stnb200: { beg: number; int: number; exp: number };
  /** 各级别 STNB 第 50 名——STNB 纪录新闻（type=60，2026-12-23 张老师定）进头条闸：
   *  Time/3BV/s 是 TOP200，STNB 是 TOP50（规则文案口径） */
  stnb50: { beg: number; int: number; exp: number };
  /** 各级别 NF 时间第 50 名（毫秒，user_scores_nf 升序）——NF 纪录动态（details.nf=1，
   *  2026-12-25 张老师需求）进头条闸：NF 的 Time/3BV/s 是 NF 榜 TOP50 */
  nfTime50: { beg: number; int: number; exp: number };
  /** 各级别 NF 3BV/s 第 50 名（user_scores_nf score 域降序；新成绩 ≥ 阈值入选） */
  nfBvs50: { beg: number; int: number; exp: number };
}

type GateTri = { beg: number; int: number; exp: number };

/** 玩家榜第 N 名（user_scores 单列 skip 取值）；N 超过在榜行数时 findFirst 返回 null → 0 */
function gateTriPick(beg: number | null | undefined, int: number | null | undefined, exp: number | null | undefined): GateTri {
  return { beg: beg ?? 0, int: int ?? 0, exp: exp ?? 0 };
}

async function headlineGateImpl(): Promise<HeadlineGate> {
  const s200 = HEADLINE_RANK_NEW - 1;
  const s50 = HEADLINE_STNB_NEWS_RANK - 1;
  const [t2B, t2I, t2E, b2B, b2I, b2E, s2B, s2I, s2E, s5B, s5I, s5E, nt5B, nt5I, nt5E, nb5B, nb5I, nb5E] = await Promise.all([
    prisma.userScores.findFirst({ where: { begTime: { gt: 0 } }, orderBy: { begTime: "asc" }, skip: s200, select: { begTime: true } }),
    prisma.userScores.findFirst({ where: { intTime: { gt: 0 } }, orderBy: { intTime: "asc" }, skip: s200, select: { intTime: true } }),
    prisma.userScores.findFirst({ where: { expTime: { gt: 0 } }, orderBy: { expTime: "asc" }, skip: s200, select: { expTime: true } }),
    prisma.userScores.findFirst({ where: { beg3bvs: { gt: 0 } }, orderBy: { beg3bvs: "desc" }, skip: s200, select: { beg3bvs: true } }),
    prisma.userScores.findFirst({ where: { int3bvs: { gt: 0 } }, orderBy: { int3bvs: "desc" }, skip: s200, select: { int3bvs: true } }),
    prisma.userScores.findFirst({ where: { exp3bvs: { gt: 0 } }, orderBy: { exp3bvs: "desc" }, skip: s200, select: { exp3bvs: true } }),
    prisma.userStnbBest.findFirst({ where: { level: "beg", stnb: { gt: 0 } }, orderBy: { stnb: "desc" }, skip: s200, select: { stnb: true } }),
    prisma.userStnbBest.findFirst({ where: { level: "int", stnb: { gt: 0 } }, orderBy: { stnb: "desc" }, skip: s200, select: { stnb: true } }),
    prisma.userStnbBest.findFirst({ where: { level: "exp", stnb: { gt: 0 } }, orderBy: { stnb: "desc" }, skip: s200, select: { stnb: true } }),
    prisma.userStnbBest.findFirst({ where: { level: "beg", stnb: { gt: 0 } }, orderBy: { stnb: "desc" }, skip: s50, select: { stnb: true } }),
    prisma.userStnbBest.findFirst({ where: { level: "int", stnb: { gt: 0 } }, orderBy: { stnb: "desc" }, skip: s50, select: { stnb: true } }),
    prisma.userStnbBest.findFirst({ where: { level: "exp", stnb: { gt: 0 } }, orderBy: { stnb: "desc" }, skip: s50, select: { stnb: true } }),
    // NF 纪录动态（2026-12-25 张老师需求）：NF 榜（user_scores_nf）第 50 名阈值
    prisma.userScoresNf.findFirst({ where: { begTime: { gt: 0 } }, orderBy: { begTime: "asc" }, skip: s50, select: { begTime: true } }),
    prisma.userScoresNf.findFirst({ where: { intTime: { gt: 0 } }, orderBy: { intTime: "asc" }, skip: s50, select: { intTime: true } }),
    prisma.userScoresNf.findFirst({ where: { expTime: { gt: 0 } }, orderBy: { expTime: "asc" }, skip: s50, select: { expTime: true } }),
    prisma.userScoresNf.findFirst({ where: { beg3bvs: { gt: 0 } }, orderBy: { beg3bvs: "desc" }, skip: s50, select: { beg3bvs: true } }),
    prisma.userScoresNf.findFirst({ where: { int3bvs: { gt: 0 } }, orderBy: { int3bvs: "desc" }, skip: s50, select: { int3bvs: true } }),
    prisma.userScoresNf.findFirst({ where: { exp3bvs: { gt: 0 } }, orderBy: { exp3bvs: "desc" }, skip: s50, select: { exp3bvs: true } }),
  ]);
  return {
    time200: gateTriPick(t2B?.begTime, t2I?.intTime, t2E?.expTime),
    bvs200: gateTriPick(b2B?.beg3bvs, b2I?.int3bvs, b2E?.exp3bvs),
    stnb200: gateTriPick(s2B?.stnb, s2I?.stnb, s2E?.stnb),
    stnb50: gateTriPick(s5B?.stnb, s5I?.stnb, s5E?.stnb),
    nfTime50: gateTriPick(nt5B?.begTime, nt5I?.intTime, nt5E?.expTime),
    nfBvs50: gateTriPick(nb5B?.beg3bvs, nb5I?.int3bvs, nb5E?.exp3bvs),
  };
}

/** 5 分钟缓存（排行阈值随录像库自动跟随）
 *  v4（2026-12-11）：下线①TOP20 成绩——gate 结构去掉全部 20 名档与 IOE 阈值，必须换键
 *  v5（2026-12-18）：②BV 界限改保持者直出（headline_bv_extreme.holder_id），gate 撤
 *      bvMax/bvMin（含 getHeadlineBvExtremes 空表自愈播种——极值行改由上传 UPSERT 按级别
 *      惰性创建），结构变必须换键
 *  v6（2026-12-23）：STNB 纪录新闻（type=60）进头条闸 TOP50——gate 增 stnb50 档，必须换键
 *  v7（2026-12-25）：NF 纪录动态（details.nf=1）进头条闸 NF 榜 TOP50——gate 增 nfTime50/nfBvs50 档，必须换键 */
const fetchHeadlineGate = singleFlight(
  unstable_cache(headlineGateImpl, ["home-headlines-gate-v7"], {
    revalidate: REVALIDATE_HOME_CACHE,
  })
);

const HOME_HEADLINE_NUMBER = 9;

/** 头条 news 路候选条件（①④，一条大 OR）+ 参数：
 *  阈值序 time200(beg/int/exp) → bvs200 → stnb50 → nfTime50 → nfBvs50（各 beg/int/exp）；
 *  ② 走独立 video 路 */
function headlineCondSql(g: HeadlineGate): { cond: string; params: number[] } {
  const od = newsFieldSql("n", "od");
  const lv = newsFieldSql("n", "lv");
  const cr = newsCrSql("n");
  const orv = newsOrNumSql("n");
  const t20 = `n.type = ${NEWS_TYPE.PERSON_RECORD}`;
  // NF 纪录动态行（details.nf=1，2026-12-25 张老师需求）识别：nf 只落 0/1，
  // LOCATE('"nf":1') 对老行（无 nf 键 / "nf":0）恒 false，不误伤
  const isNf = `LOCATE('"nf":1', n.details_data) > 0`;
  // STNB 纪录新闻（type=60，2026-12-23 张老师需求）：进头条闸 TOP50（Time/3BV/s 是
  // TOP200，STNB 是 TOP50——规则文案口径）。⚠️ 必须用 vm.stnb 比阈值：details 的
  // or/cr 是浮点原值，newsCrSql 的 CAST SIGNED 会截断小数
  const t60 = `n.type = ${NEWS_TYPE.STNB_RECORD}`;
  const perLvCr = (cmp: ">=" | "<=", vals: GateTri) =>
    `( (${lv} = '"beg"' AND ${cr} ${cmp} ?) OR (${lv} = '"int"' AND ${cr} ${cmp} ?) OR (${lv} = '"exp"' AND ${cr} ${cmp} ?) )`;
  const perLv = (expr: () => string) =>
    `( (v.level = 'beg' AND ${expr()}) OR (v.level = 'int' AND ${expr()}) OR (v.level = 'exp' AND ${expr()}) )`;
  // ④ SUB 大关（2026-12-11 修正）：or/cr 在 details 里是毫秒，必须 ×1000 再与秒档比
  // （首版漏乘 1000，`cr(毫秒) < 100(秒)` 恒假，条件从未命中过任何行）。
  // 语义=subMilestone 同口径「跨过至少一道大关」：存在 g 使 or ≥ g×1000 且 cr < g×1000，
  // 只要有一档命中即入选（限 100 以内=档位表本身就是 30~100）。
  const subCrossed = HEADLINE_SUB_GATES.map((gt) => `(${cr} < ${gt * 1000} AND ${orv} >= ${gt * 1000})`).join(" OR ");
  const cond =
    // ① 各级别时间 / 3BV/s 进全站 TOP200 的新纪录（初级时间纪录不上头条，2026-12-23 张老师定——
    //   初级时间含金量低，规则气泡已同步注明；3BV/s/STNB 初级不受影响）
    //   + STNB 纪录新闻（type=60）进全站 TOP50
    //   （12-23 改：原「任意纪录行 vm.stnb >= stnb200」泛化分支撤下——STNB 类别自此由
    //    type=60 行代表，阈值 TOP50；type=60 行不在本条 OR 之外重复计数）
    //   + NF 纪录动态（details.nf=1，2026-12-25 张老师需求）进 NF 榜 TOP50——
    //   NF 的 Time/3BV/s 含金量按 NF 榜（user_scores_nf）算，初级 NF 时间同样不上头条
    `(${t20} AND ${od} = '"time"' AND ${lv} <> '"beg"' AND ${perLvCr("<=", g.time200)}` +
    ` OR ${t20} AND ${od} = '"3bvs"' AND ${perLvCr(">=", g.bvs200)}` +
    ` OR ${t60} AND ${perLv(() => "vm.stnb >= ?")}` +
    ` OR ${t20} AND ${isNf} AND ${od} = '"time"' AND ${lv} <> '"beg"' AND ${perLvCr("<=", g.nfTime50)}` +
    ` OR ${t20} AND ${isNf} AND ${od} = '"3bvs"' AND ${perLvCr(">=", g.nfBvs50)}` +
    // ② BV 界限改独立 video 路（见 getHomeHeadlinesImpl 的 bvHolders），news 路不再挑
    //   board_3bv 极值行——运气盘无 news 行时该档恒空（/video/488191 判例）
    // ④ 整数 SUB 标签的高级时间纪录（限 100 以内）
    ` OR (${t20} AND ${od} = '"time"' AND ${lv} = '"exp"' AND (${subCrossed})))`;
  return {
    cond,
    params: [
      g.time200.beg, g.time200.int, g.time200.exp,
      g.bvs200.beg, g.bvs200.int, g.bvs200.exp,
      g.stnb50.beg, g.stnb50.int, g.stnb50.exp,
      g.nfTime50.beg, g.nfTime50.int, g.nfTime50.exp,
      g.nfBvs50.beg, g.nfBvs50.int, g.nfBvs50.exp,
    ],
  };
}

// ---------------- 排名底表（JS 二分算精确排名，替代逐行相关子查询） ----------------

/** TOP 排名底表：玩家榜（user_scores / user_stnb_best）行集，各维度降序数组。
 *  排名语义=严格更优计数+1（该成绩能插进榜单的名次） */
interface RankTables {
  time: Record<"beg" | "int" | "exp", number[]>; // 毫秒，升序（时间越小越好，排名=rankInAsc）
  bvs: Record<"beg" | "int" | "exp", number[]>; // score 域 ×1000，降序
  stnb: Record<"beg" | "int" | "exp", number[]>; // 原值，降序
  /** NF 榜池（user_scores_nf，2026-12-25 张老师需求：NF 盘金标按 NF 榜算名次）：
   *  NF 盘也进混合榜（review.ts 无条件 upsert），混合名次普遍劣于 NF 名次，
   *  NF TOP10 金标必须用 NF 池才算得对。NF 盘的金标文案带 NF 前缀（NewsCellView） */
  nfTime: Record<"beg" | "int" | "exp", number[]>; // 毫秒，升序
  nfBvs: Record<"beg" | "int" | "exp", number[]>; // score 域 ×1000，降序
}

/** 降序数组中「严格大于 v 的个数」+1 = 排名（并列者排名=前面人数+1） */
function rankInDesc(arr: number[], v: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] > v) lo = mid + 1;
    else hi = mid;
  }
  return lo + 1;
}

/** 升序数组中「严格小于 v 的个数」+1 = 排名——时间类（越小越好）专用。
 *  ⚠️ 2026-12-23 判例：time 池曾错用降序+rankInDesc（数比自己慢的个数），
 *  高级 31.490 全站第 5 被算成第 7931（/video/龚浩然 判例），金标永不出现。 */
function rankInAsc(arr: number[], v: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] < v) lo = mid + 1;
    else hi = mid;
  }
  return lo + 1;
}

const HEADLINE_LEVEL_KEYS = ["beg", "int", "exp"] as const;
type HeadlineLvKey = (typeof HEADLINE_LEVEL_KEYS)[number];

async function loadRankTables(): Promise<RankTables> {
  const [us, usb, usn] = await Promise.all([
    prisma.userScores.findMany({
      where: {
        OR: [
          { begTime: { gt: 0 } }, { intTime: { gt: 0 } }, { expTime: { gt: 0 } },
          { beg3bvs: { gt: 0 } }, { int3bvs: { gt: 0 } }, { exp3bvs: { gt: 0 } },
        ],
      },
      select: { begTime: true, intTime: true, expTime: true, beg3bvs: true, int3bvs: true, exp3bvs: true },
    }),
    prisma.userStnbBest.findMany({ where: { stnb: { gt: 0 } }, select: { level: true, stnb: true } }),
    // NF 榜池（2026-12-25 张老师需求）：结构与 user_scores 完全一致
    prisma.userScoresNf.findMany({
      where: {
        OR: [
          { begTime: { gt: 0 } }, { intTime: { gt: 0 } }, { expTime: { gt: 0 } },
          { beg3bvs: { gt: 0 } }, { int3bvs: { gt: 0 } }, { exp3bvs: { gt: 0 } },
        ],
      },
      select: { begTime: true, intTime: true, expTime: true, beg3bvs: true, int3bvs: true, exp3bvs: true },
    }),
  ]);
  const t: RankTables = {
    time: { beg: [], int: [], exp: [] },
    bvs: { beg: [], int: [], exp: [] },
    stnb: { beg: [], int: [], exp: [] },
    nfTime: { beg: [], int: [], exp: [] },
    nfBvs: { beg: [], int: [], exp: [] },
  };
  for (const r of us) {
    if ((r.begTime ?? 0) > 0) t.time.beg.push(r.begTime as number);
    if ((r.intTime ?? 0) > 0) t.time.int.push(r.intTime as number);
    if ((r.expTime ?? 0) > 0) t.time.exp.push(r.expTime as number);
    if ((r.beg3bvs ?? 0) > 0) t.bvs.beg.push(r.beg3bvs as number);
    if ((r.int3bvs ?? 0) > 0) t.bvs.int.push(r.int3bvs as number);
    if ((r.exp3bvs ?? 0) > 0) t.bvs.exp.push(r.exp3bvs as number);
  }
  for (const r of usn) {
    if ((r.begTime ?? 0) > 0) t.nfTime.beg.push(r.begTime as number);
    if ((r.intTime ?? 0) > 0) t.nfTime.int.push(r.intTime as number);
    if ((r.expTime ?? 0) > 0) t.nfTime.exp.push(r.expTime as number);
    if ((r.beg3bvs ?? 0) > 0) t.nfBvs.beg.push(r.beg3bvs as number);
    if ((r.int3bvs ?? 0) > 0) t.nfBvs.int.push(r.int3bvs as number);
    if ((r.exp3bvs ?? 0) > 0) t.nfBvs.exp.push(r.exp3bvs as number);
  }
  for (const r of usb) {
    const k = r.level as HeadlineLvKey;
    if (k === "beg" || k === "int" || k === "exp") t.stnb[k].push(r.stnb);
  }
  for (const key of ["time", "bvs", "stnb", "nfTime", "nfBvs"] as const) {
    for (const lv of HEADLINE_LEVEL_KEYS) {
      // time 升序（越小越好，配 rankInAsc）；bvs/stnb 降序（越大越好，配 rankInDesc）
      if (key === "time" || key === "nfTime") t[key][lv].sort((a, b) => a - b);
      else t[key][lv].sort((a, b) => b - a);
    }
  }
  return t;
}

// ---------------- 行类型与打分 ----------------

/** 头条比赛行共用的比赛简介（③⑤⑥ 三路同构） */
export interface HeadlineCompInfo {
  id: number;
  alias: string;
  name: string;
  nameEn: string;
  shortName: string;
  shortNameEn: string;
}

/** 头条③行（比赛记录刷新）渲染数据 */
export interface HeadlineTourRow {
  comp: HeadlineCompInfo;
  player: { uid: number; name: string; englishName: string; sex: number; title: string; classic: { name: string; color: string } | null };
  /** 刷新时刻的第一名总分（getTourBestRefreshes 口径，score 域：time=毫秒，其余 ×1000；
   *  digit_count=数字次数原值整数） */
  score: number;
  metric: TourMetricKey;
  /** 2026-12-31 张老师定：true=追平赛事纪录（文案「追平了」），false=刷新赛事纪录 */
  tied: boolean;
  /** digit_count（2026-12-18）：成绩=数字次数，渲染端按此分流格式化 */
  digit?: boolean;
  /** 排序时刻＝本次刷新所用录像的上传时刻（总分出现时刻口径），钳 ≤ 比赛结束时刻 */
  createTime: number;
}

/** 头条⑤行（2026-12-15 张老师口径）渲染数据：未结束比赛。
 *  未开赛（signup）＝「{全称} 将于x天后开始（x人已报名）」，比赛当日未到开赛时刻
 *  显示「将于今天H:i开始」；已开赛未结束（ongoing）＝「{全称} 开始了！（x人已完赛）」。
 *  人数为 0 时括号整段不显示（同比赛列表 TourBlock 口径）；比赛结束后本行不再产出。 */
export interface HeadlineTourStartRow {
  comp: HeadlineCompInfo;
  /** signup=未开赛（倒计时）；ongoing=已开赛未结束 */
  phase: "signup" | "ongoing";
  /** 开赛时刻 Unix 秒 */
  startTime: number;
  /** 距开赛日的日历天数（signup 用；0=比赛当日） */
  days: number;
  /** 报名人数（tournament_entry 去重 user；0=括号不显示） */
  registrations: number;
  /** 完赛人数（getTourFinishersBulk 口径，同详情页/列表「x人已完赛」；0=括号不显示） */
  finishers: number;
  /** 行时刻：未开赛=比赛日当天 00:00；已开赛=开赛时刻 */
  createTime: number;
}

/** 头条⑥行（比赛结束，2026-12-12 张老师比赛分类口径）渲染数据：已结束比赛，行内说明冠军 */
export interface HeadlineTourEndRow {
  comp: HeadlineCompInfo;
  /** 第 1 名（排名快照口径，与③同源）；无参赛成绩的比赛不出⑥行 */
  player: { uid: number; name: string; englishName: string; sex: number; title: string; classic: { name: string; color: string } | null };
  /** 排序时刻=比赛结束时刻 */
  createTime: number;
}

/** 头条 ②行（BV 界限独立 video 路，2026-12-13 张老师定「保留 24 为真·全站最小中级 BV」；
 *  2026-12-18 张老师定「只允许严格更优」——holder 仅严格突破时写入，平极值不上头条）：
 *  由 headline_bv_extreme 保持者 id 直查录像合成的头条行，不是 news 表行；
 *  渲染复用 NewsCellView 的 BV 极值形态（news 为合成 NewsItem，getNews 回填只处理 kind="news"）。 */
export interface HeadlineBvRow {
  level: HeadlineLvKey;
  /** 极值方向：max=全站最大 / min=全站最小 */
  extreme: "max" | "min";
  /** board_3bv 值 */
  bv: number;
  /** 保持者录像 id（= news.reference） */
  videoId: number;
  /** 行时刻＝录像上传时刻（动态衰减与 RelTime 同源） */
  createTime: number;
  /** 合成动态行（BV 极值形态） */
  news: NewsItem;
}

export type HeadlineRow =
  | { kind: "news"; score: number; news: NewsItem; top?: HeadlineTopTag }
  | { kind: "bv"; score: number; bv: HeadlineBvRow }
  | { kind: "tour"; score: number; tour: HeadlineTourRow }
  | { kind: "tourStart"; score: number; tour: HeadlineTourStartRow }
  | { kind: "tourEnd"; score: number; tour: HeadlineTourEndRow };

/** 单项 TOP10 金标（2026-12-23 张老师需求）：Time/3BV/s/STNB 单项进全站前 10 的头条 news 行
 *  加金色「TOPN」徽标（hover 气泡「全站X级XXXX第N位」）；rank=rankInDesc 全站排名，
 *  metric=取得该排名的单项（多单项命中取排名最小者，同综合分口径）。
 *  2026-12-25 张老师需求：NF 盘（video_info.noflag=1）金标按 NF 榜（user_scores_nf 池）
 *  算名次，nf=true 时 hover 文案带 NF 前缀（「全站NF高级3BV/s第N位」，NewsCellView 渲染） */
type HeadlineTopTag = { rank: number; metric: "time" | "3bvs" | "stnb"; nf?: boolean };

/** TOP 质量系数（张老师 2026-12-12 定）：1.4 − 0.2·lg(TOP排名)，限 0.7~1.4 */
function headlineCoef(rank: number): number {
  return Math.min(1.4, Math.max(0.7, 1.4 - 0.2 * Math.log10(Math.max(1, rank))));
}

/** 金标行综合分加成（张老师 2026-12-23 定「带 TOP 标签的加些权重，排名越高留得越久」）：
 *  ×(1 + 1/名次)——TOP1 ×2.0、TOP2 ×1.5、TOP5 ×1.2、TOP10 ×1.1，名次越深越趋近 ×1 */
function headlineBadgeBonus(badgeRank: number): number {
  return badgeRank > 0 ? 1 + 1 / badgeRank : 1;
}

function headlineScore(rank: number, createTimeSec: number, now: number, badgeRank = 0): number {
  // 年龄钳制 ≥0：行时刻在未来（测试数据/钟差）时底数为负，Math.pow(负数,1.2)=NaN 会把行挤出排序
  const age = Math.max(0, (now - createTimeSec) / 86400);
  return (headlineCoef(rank) / Math.pow(age + 1, HOT_VIDEO_GRAVITY)) * headlineBadgeBonus(badgeRank);
}

/** headline_bv_extreme 行取保持者 id（2026-12-18 张老师定「只允许严格更优」口径）：
 *  holder 仅在上传扩边严格突破现行极值时写入；无该级别行 / 旧行未记保持者（0）原样返回，
 *  查询端 WHERE v.id=0 恒空即不生成 ② 行 */
function holderIdOf(
  rows: { level: string; minHolderId: bigint; maxHolderId: bigint }[],
  lv: string,
  dir: "min" | "max"
): number {
  const r = rows.find((x) => x.level === lv);
  if (!r) return 0;
  return N(dir === "min" ? r.minHolderId : r.maxHolderId);
}

/** ③⑤⑥ 路候选（张老师 2026-12-12 头条比赛分类口径）：
 *  ③各比赛的最佳比赛记录刷新（12-12 六轮定：每赛最近三条 = 第一名成绩被刷新的
 *    最近三段「在位期」（getTourBestRefreshes 全局最优演进后，同一人连刷合并为
 *    一条取段末，除非中间被别人刷新过第一名），末条必为冠军的最终总分，
 *    不是「最后提交成绩的三个玩家」——后者实测出「最后完赛的三个人，根本不是
 *    前三名」；成绩=段末刷新时刻的第一名总分，行时刻=段末刷新所用录像的上传时刻）
 *  ⑤比赛启动报名（未结束比赛；12-15 张老师口径：未开赛=倒计时「将于x天后开始（x人已报名）」
 *    行时刻=比赛日当天 00:00，已开赛=「开始了！（x人已完赛）」行时刻=开赛时刻）
 *  ⑥比赛结束（已结束比赛 + 冠军是谁；12-12 四轮定完赛人数不上头条）。
 *  候选不设时间窗口（张老师 12-12 三轮定「有 20 场比赛比赛档就该有 9 条」——
 *  90 天窗口在独立列表下成了人为限制，历史金羊杯 17 届全被裁掉），take 50 兜底。
 *  ③行时刻钳 ≤ 比赛结束时刻（金羊杯 10-21 补插批次判例）。 */
async function getHeadlineCompRows(
  now: number
): Promise<{
  tour: { row: HeadlineTourRow }[];
  start: { row: HeadlineTourStartRow }[];
  end: { row: HeadlineTourEndRow }[];
}> {
  // 公开闸（2026-12-25 张老师需求）：不公开（草稿态）比赛不进首页头条三类候选
  const comps = await prisma.tournament.findMany({
    where: { isPublic: true },
    orderBy: { endTime: "desc" }, // 未结束的排前，再接已结束的
    take: 50,
    select: { id: true, alias: true, name: true, nameEn: true, shortName: true, shortNameEn: true, startTime: true, endTime: true, createTime: true, scoreMode: true, scoreConfig: true },
  });
  if (!comps.length) return { tour: [], start: [], end: [] };
  const out: {
    tour: { row: HeadlineTourRow }[];
    start: { row: HeadlineTourStartRow }[];
    end: { row: HeadlineTourEndRow }[];
  } = { tour: [], start: [], end: [] };
  // ⑤行人数（2026-12-15 张老师头条口径）：报名人数=tournament_entry 一次聚合（唯一索引
  // (competition_id,user_id) 保证行数=去重人数）；完赛人数=getTourFinishersBulk（与详情页/
  // 列表「x人已完赛」同口径，60s 缓存），仅已开赛未结束的比赛需要
  const regCounts = await prisma.tournamentEntry.groupBy({
    by: ["tournamentId"],
    where: { tournamentId: { in: comps.map((c) => c.id) } },
    _count: { tournamentId: true },
  });
  const regMap = new Map<number, number>(regCounts.map((r) => [N(r.tournamentId), N(r._count.tournamentId)]));
  const ongoingIds = comps
    .filter((c) => N(c.endTime) > now && now >= N(c.startTime))
    .map((c) => Number(c.id));
  const finisherMap = ongoingIds.length ? await getTourFinishersBulk(ongoingIds) : new Map<number, number[]>();
  await Promise.all(
    comps.map(async (c) => {
      const cid = Number(c.id);
      const comp: HeadlineCompInfo = {
        id: cid,
        alias: c.alias ?? "",
        name: c.name,
        nameEn: c.nameEn ?? "",
        shortName: c.shortName,
        shortNameEn: c.shortNameEn ?? "",
      };
      const ended = N(c.endTime) <= now;
      try {
        // limit=null 不截断（计算成本与 limit 无关，重活在 loadTourScoreInput/computePlayerScores）：
        // ⑥路取冠军；byUid 只为取玩家展示元信息（姓名/称号），③路分数走刷新时间线
        const ranking = await getTourRanking(cid, null);
        if (ranking.length) {
          const conf = parseScoreConfig(c.scoreMode, c.scoreConfig);
          const metric = conf?.metric ?? "time";
          const byUid = new Map(ranking.map((r) => [r.uid, r]));
          // ③ 记录刷新行（张老师 12-12 六轮定）：同一人连刷合并成一条（中间没有被
          // 别人刷新过第一名就视为一段连刷），取该段最后一次（最终总分+时刻）；
          // 合并后再取最近三条。刷新玩家理论上必在排名里（有有效盘才有刷新），
          // 快照里查不到的极端态丢弃
          const raw = await getTourBestRefreshes(cid);
          const reigns: { uid: number; score: number; t: number; tied: boolean }[] = [];
          for (const rf of raw) {
            const last = reigns[reigns.length - 1];
            if (last && last.uid === rf.uid) {
              // 同人连续事件合并取段末（2026-12-31：tied 也随段末事件更新——
              // 先追平后又突破时终态是刷新，不把旧追平标记留到最后）
              last.score = rf.score;
              last.t = rf.t;
              last.tied = rf.tied;
            } else {
              reigns.push({ ...rf });
            }
          }
          const updates = reigns.slice(-3).reverse();
          for (const rf of updates) {
            const rr = byUid.get(rf.uid);
            if (!rr) continue;
            out.tour.push({
              row: {
                comp,
                player: { uid: rr.uid, name: rr.name, englishName: rr.englishName, sex: rr.sex, title: rr.title, classic: rr.classic },
                score: rf.score,
                metric,
                tied: rf.tied,
                digit: c.scoreMode === "digit_count",
                createTime: Math.min(rf.t, N(c.endTime)), // 钳 ≤ 结束时刻（金羊杯 10-21 补插批次判例）
              },
            });
          }
          // ⑥ 比赛结束行（要说明冠军是谁——无参赛成绩的比赛不出）
          const top = ranking[0];
          if (ended) {
            out.end.push({
              row: {
                comp,
                player: { uid: top.uid, name: top.name, englishName: top.englishName, sex: top.sex, title: top.title, classic: top.classic },
                createTime: N(c.endTime),
              },
            });
          }
        }
        // ⑤行（2026-12-15 张老师头条口径）：未开赛=「将于x天后开始（x人已报名）」，
        // 行时刻=比赛日当天 00:00（days=距开赛日历天数，0=比赛当日）；已开赛未结束=
        // 「开始了！（x人已完赛）」，行时刻=开赛时刻；比赛结束后本行不再产出（⑥结束行接管）
        if (!ended) {
          const st = N(c.startTime);
          const ongoing = now >= st;
          if (ongoing) {
            out.start.push({
              row: {
                comp,
                phase: "ongoing",
                startTime: st,
                days: 0,
                registrations: regMap.get(cid) ?? 0,
                finishers: finisherMap.get(cid)?.length ?? 0,
                createTime: st,
              },
            });
          } else {
            const day0 = (ts: number) => {
              const d = new Date(ts * 1000);
              d.setHours(0, 0, 0, 0);
              return Math.floor(d.getTime() / 1000);
            };
            out.start.push({
              row: {
                comp,
                phase: "signup",
                startTime: st,
                days: Math.round((day0(st) - day0(now)) / 86400),
                registrations: regMap.get(cid) ?? 0,
                finishers: 0,
                createTime: day0(st),
              },
            });
          }
        }
      } catch (e) {
        console.warn("[headlines] comp row 失败", String(cid), e);
      }
    })
  );
  return out;
}

/** 两路候选 → 统一 TOP 质量系数打分 → 同人同级别去重（③行无级别按同人去重）→ 综合分序前 9。
 *  另产出两份独立档列表（2026-12-12 张老师定）：
 *  compRows=比赛档：③⑤⑥行按动态时刻倒序取前 9，不与新闻路抢席位——共享池实测比赛行
 *  按衰减必然掉出前 9，比赛档恒空（12-11 张老师指正）；
 *  subRows=晋升档（12-12 五轮定「晋升档重新拉取 9 条、同一算法排序」）：带 SUB 大关标签的
 *  news 候选独立成池（同人同级别同规则去重），按同一综合分降序取前 9、独立编号——
 *  不是全部档 9 席的子集过滤（SUB 行综合分低于全档第 9 时也能进晋升档） */
async function getHomeHeadlinesImpl(): Promise<{ rows: HeadlineRow[]; subRows: HeadlineRow[]; compRows: HeadlineRow[] }> {
  const [gate500, gate] = await Promise.all([getHomeBvsGate(), fetchHeadlineGate()]);
  const base = newsFeedSqlParts({ home: true }, gate500);
  const hc = headlineCondSql(gate);
  const now = Math.floor(Date.now() / 1000);
  // news 路（①②④）：SQL 带出 od/cr/or（details JSON 提取，同渲染层口径）+ lv/bv/sn，
  // 去重挪到 JS 统一做（新系数 SQL 内算不了）
  const od = newsFieldSql("n", "od");
  const cr = newsCrSql("n");
  const orv = newsOrNumSql("n");
  const newsSql =
    `SELECT n.id AS id, n.\`user\` AS uid, n.create_time AS ct, v.level AS lv,` +
    ` vm.stnb AS sn, vi.board_3bv AS b3bv, vi.noflag AS nf, ${od} AS od, ${cr} AS cr, ${orv} AS orv, ${newsTopSql("n")} AS tp` +
    ` FROM news n LEFT JOIN video v ON v.id = n.reference` +
    ` LEFT JOIN video_metrics vm ON vm.id = n.reference` +
    ` LEFT JOIN video_info vi ON vi.id = n.reference` +
    ` WHERE (${base.conds.join(" AND ")}) AND ${hc.cond}` +
    ` ORDER BY n.create_time DESC, n.id DESC LIMIT 400`;
  // ② BV 界限独立 video 路（2026-12-13 张老师定；2026-12-18 改「只允许严格更优」）：
  // 6 档（3 级别 × 最大/最小）各由 headline_bv_extreme 的 holder_id 直查一盘——holder 仅在
  // 上传扩边「严格突破现行极值」时写入（见 upload route），平极值不动 holder＝不再合成
  // 「刷新了」头条。holder=0（该级别尚无行/旧行未记保持者）时 WHERE v.id=0 恒空即可，
  // 无需分支。status<>0 即 VIDEO_STATUS.BANNED（屏蔽的保持者行自然消失，极值不回缩）；
  // 常量写死保持 SQL 静态（check-raw-sql v2 只盯插值/动态调用点），阈值一律 ? 传参。
  // holder 表 3 行小表先读（重算只在后台泵路径执行，不占请求时延）
  const bvRows = await prisma.headlineBvExtreme.findMany();
  const [newsRows, ranks, bvHolders] = await Promise.all([
    prisma.$queryRawUnsafe<{
      id: bigint; uid: bigint; ct: bigint; lv: string | null;
      sn: number | null; b3bv: number | null; nf: number | null; od: string | null; cr: number | null; orv: number | null; tp: number | null;
    }[]>(newsSql, ...base.params, ...hc.params),
    loadRankTables(),
    prisma.$queryRawUnsafe<{
      lv: string; dir: string; id: bigint; uid: bigint; ct: bigint;
      et: bigint; rk: bigint; bv: bigint; rt: bigint;
    }[]>(
      `(SELECT 'beg' AS lv, 'max' AS dir, v.id, v.\`user\` AS uid, v.create_time AS ct, v.exp_time AS et, v.ranked AS rk, vi.board_3bv AS bv, vi.real_time AS rt FROM video v JOIN video_info vi ON vi.id = v.id WHERE v.id = ? AND v.status <> 0)`
      + " UNION ALL "
      + `(SELECT 'beg' AS lv, 'min' AS dir, v.id, v.\`user\` AS uid, v.create_time AS ct, v.exp_time AS et, v.ranked AS rk, vi.board_3bv AS bv, vi.real_time AS rt FROM video v JOIN video_info vi ON vi.id = v.id WHERE v.id = ? AND v.status <> 0)`
      + " UNION ALL "
      + `(SELECT 'int' AS lv, 'max' AS dir, v.id, v.\`user\` AS uid, v.create_time AS ct, v.exp_time AS et, v.ranked AS rk, vi.board_3bv AS bv, vi.real_time AS rt FROM video v JOIN video_info vi ON vi.id = v.id WHERE v.id = ? AND v.status <> 0)`
      + " UNION ALL "
      + `(SELECT 'int' AS lv, 'min' AS dir, v.id, v.\`user\` AS uid, v.create_time AS ct, v.exp_time AS et, v.ranked AS rk, vi.board_3bv AS bv, vi.real_time AS rt FROM video v JOIN video_info vi ON vi.id = v.id WHERE v.id = ? AND v.status <> 0)`
      + " UNION ALL "
      + `(SELECT 'exp' AS lv, 'max' AS dir, v.id, v.\`user\` AS uid, v.create_time AS ct, v.exp_time AS et, v.ranked AS rk, vi.board_3bv AS bv, vi.real_time AS rt FROM video v JOIN video_info vi ON vi.id = v.id WHERE v.id = ? AND v.status <> 0)`
      + " UNION ALL "
      + `(SELECT 'exp' AS lv, 'min' AS dir, v.id, v.\`user\` AS uid, v.create_time AS ct, v.exp_time AS et, v.ranked AS rk, vi.board_3bv AS bv, vi.real_time AS rt FROM video v JOIN video_info vi ON vi.id = v.id WHERE v.id = ? AND v.status <> 0)`,
      holderIdOf(bvRows, "beg", "max"), holderIdOf(bvRows, "beg", "min"),
      holderIdOf(bvRows, "int", "max"), holderIdOf(bvRows, "int", "min"),
      holderIdOf(bvRows, "exp", "max"), holderIdOf(bvRows, "exp", "min"),
    ),
  ]);
  const { tour: tourRows, start: startRows, end: endRows } = await getHeadlineCompRows(now);

  // 统一打分 + 去重池：key=uid:level（③行 level 缺失→uid:tour，同人多比赛留综合分最高一条）
  type PoolEntry = { score: number; row: HeadlineRow };
  const pool = new Map<string, PoolEntry>();
  // 晋升档独立候选池（12-12 五轮张老师定）：仅收带 SUB 大关标签的 news 行，同人同级别
  // 同规则去重（key 与全部档一致），按同一综合分竞争——晋升档=本池综合分降序前 9
  const subPool = new Map<string, PoolEntry>();
  const pushTo = (map: Map<string, PoolEntry>, key: string, rank: number, ct: number, row: HeadlineRow, prefer = false, badgeRank = 0) => {
    const score = headlineScore(rank, ct, now, badgeRank);
    const prev = map.get(key);
    // prefer：同人同级别同刻同分时 bv 形态顶掉 news 形态（BV 界限顶格 1.4 的既有口径）
    if (!prev || score > prev.score || (prefer && score === prev.score)) map.set(key, { score, row });
  };
  const push = (key: string, rank: number, ct: number, row: HeadlineRow, badgeRank = 0) =>
    pushTo(pool, key, rank, ct, row, false, badgeRank);

  for (const r of newsRows) {
    const lvKey = (r.lv ?? null) as HeadlineLvKey | null;
    const validLv = lvKey === "beg" || lvKey === "int" || lvKey === "exp" ? lvKey : null;
    // raw SQL 的 CAST(... AS SIGNED) 运行时是 bigint（$queryRawUnsafe 整型默认 BigInt），必须 Number() 归一
    const crV = r.cr == null ? 0 : Number(r.cr);
    const orvV = r.orv == null ? 0 : Number(r.orv);
    const odV = (r.od ?? "").replace(/"/g, "");
    // 多条件命中取 TOP 排名最小者（rank=综合分口径）；BV 界限刷新顶格 1.4（rank=1）
    let rank = Number.POSITIVE_INFINITY;
    // 单项 TOP10 金标（2026-12-23 张老师需求；同日二轮指正）：金标只认**本行 od** 对应
    // 单项的名次——一盘破多项纪录时 Time 行挂 Time 排名、3BV/s 行挂 3BV/s 排名，
    // STNB 排名归 type=60 行自己的 details.top 快照标签；跨单项的 STNB 排名只参与综合分。
    // 2026-12-25 张老师需求：NF 盘（vi.noflag=1，details 的 nf 恒 0 不可信）金标按 NF 榜
    // 池（nfTime/nfBvs）单独算名次——NF 盘也进混合榜，混合名次普遍劣于 NF 名次
    // （/video/497059 判例：混合第 36 上头条无标，NF 榜第 6）；
    // 综合分 rank 仍按混合池口径不变（只有金标名次与文案切 NF 池）
    const isNf = Number(r.nf ?? 0) === 1;
    let topMetric: "time" | "3bvs" | null = null;
    let topRank = Number.POSITIVE_INFINITY;
    let topNf = false;
    if (odV === "time" && validLv) {
      // 时间越小越好：升序池 + rankInAsc（2026-12-23 判例：原 rankInDesc 方向反了）
      const rk = rankInAsc(ranks.time[validLv], crV);
      if (rk < rank) rank = rk;
      topMetric = "time";
      topRank = isNf ? rankInAsc(ranks.nfTime[validLv], crV) : rk;
      topNf = isNf;
    }
    if (odV === "3bvs" && validLv) {
      const rk = rankInDesc(ranks.bvs[validLv], crV);
      if (rk < rank) rank = rk;
      topMetric = "3bvs";
      topRank = isNf ? rankInDesc(ranks.nfBvs[validLv], crV) : rk;
      topNf = isNf;
    }
    const snV = r.sn ?? 0;
    // STNB 维度只参与综合分（rank），不进 topMetric/topRank（张老师 2026-12-23 指正）。
    // 且须先过 STNB 参与资格：3BV<10 的图 STNB 不算（张老师同日定）——ranks.stnb
    // 来自 user_stnb_best 池（已按 MIN_3BV_FOR_STNB 过滤），本盘若不入池资格
    // （如 3BV=2 的 0.335s 初级盘）在池数组里算出的名次是「虚名次」，
    // 既不给金标也不能让它抬综合分。
    const b3v = r.b3bv == null ? 0 : Number(r.b3bv);
    if (
      snV > 0 && validLv && gate.stnb200[validLv] > 0 && snV >= gate.stnb200[validLv] &&
      b3v >= MIN_3BV_FOR_STNB
    ) {
      rank = Math.min(rank, rankInDesc(ranks.stnb[validLv], snV));
    }
    const subG = subMilestone(odV, r.lv ?? undefined, orvV, crV);
    if (subG) rank = Math.min(rank, subG); // ④SUB 档秒值当排名（张老师定）
    if (!Number.isFinite(rank)) continue;
    // 金标名次（挂标与加成同口径）：time/3bvs 行=本行单项名次（≤10 挂标）；
    // type=60 STNB 行=写入快照 details.top——快照是收录闸名次（TOP200 口径，
    // TOP35 也会写），金标同样只认 ≤10（2026-12-23 张老师指正），>10 不挂标不加成。
    // 2026-12-24 张老师定「新闻流不出现任何 TOP 标签，头条保留」：快照名次并入
    // row.top 统一由 topTag prop 渲染（NewsCellView 快照自渲染已删，新闻流不传不显示）
    const topSnapshot = r.tp == null ? 0 : Number(r.tp);
    const top =
      topMetric && topRank <= 10
        ? { rank: topRank, metric: topMetric, nf: topNf || undefined }
        : odV === "stnb" && topSnapshot >= 1 && topSnapshot <= 10
          ? { rank: topSnapshot, metric: "stnb" as const }
          : undefined;
    const badgeRank = top ? top.rank : 0;
    const key = `${N(r.uid)}:${validLv ?? "none"}`;
    push(
      key,
      rank,
      N(r.ct),
      {
        kind: "news",
        score: 0,
        news: { id: N(r.id) } as unknown as NewsItem, // 占位，getNews 后回填
        top,
      },
      badgeRank
    );
    // ④SUB 档行同步进晋升档独立池（12-12 五轮张老师定：晋升档从候选池重排 9 条，
    // 非全部档 9 席的子集过滤——SUB 行综合分低于全档第 9 时也能进晋升档）
    if (subG) {
      pushTo(
        subPool,
        key,
        rank,
        N(r.ct),
        {
          kind: "news",
          score: 0,
          news: { id: N(r.id) } as unknown as NewsItem,
          top,
        },
        false,
        badgeRank
      );
    }
  }
  // ② BV 界限独立 video 路：合成 NewsItem 复用 NewsCellView 的 BV 极值形态
  // （「刷新了 最小中级BV纪录 24」+ 概率气泡 + 英文版），军衔双体系与新闻流同口径
  // （expTime 按 recordNewsExpTime(快照, details, 本盘 real_time) 取有效评定时间）。
  if (bvHolders.length) {
    const briefs = await usersByIds([...new Set(bvHolders.map((h) => N(h.uid)))]);
    const pairs = await dualTitles(bvHolders.map((h) => ({
      userId: N(h.uid),
      expTime: recordNewsExpTime(N(h.et), { lv: h.lv, od: "time", cr: N(h.rt) }, N(h.rt)),
      ranked: h.rk === BigInt(1),
      sex: briefs.get(N(h.uid))?.sex ?? 1,
    })));
    for (let i = 0; i < bvHolders.length; i++) {
      const h = bvHolders[i];
      const bv = N(h.bv);
      if (bv <= 0) continue; // 极值表该级别未播种（阈值 0）时的脏数据防御
      const uid = N(h.uid);
      const ct = N(h.ct);
      const rt = N(h.rt);
      const lvKey = h.lv as HeadlineLvKey;
      const extreme: "max" | "min" = h.dir === "max" ? "max" : "min";
      // or:1 只为让渲染层走「刷新了」分支（BV 极值形态不显示提升值/SUB 标签；
      // 1 远小于任何 SUB 大关毫秒档，subMilestone 恒返回 null）
      const item: NewsItem = {
        id: 0, // 合成行无 news id；渲染 key 用 bv 路独立键，getNews 回填只处理 kind="news"
        type: NEWS_TYPE.PERSON_RECORD,
        ranked: h.rk === BigInt(1),
        expTime: N(h.et),
        videoRealTime: rt,
        reference: N(h.id),
        details: { lv: lvKey, od: "time", or: 1, cr: rt },
        createTime: ct,
        recordTimes24h: 0,
        author: briefs.get(uid) ?? null,
        authorTitles: pairs[i] ?? null,
        videoOwner: null,
        followee: null,
        tour: null,
        bvExtreme: extreme,
        bvValue: bv,
      };
      pushTo(pool, `${uid}:${lvKey}`, 1, ct, {
        kind: "bv",
        score: 0,
        bv: { level: lvKey, extreme, bv, videoId: N(h.id), createTime: ct, news: item },
      }, true);
    }
  }
  // ③ 同人多比赛留综合分最高一条（行主体=玩家）；⑤⑥ 每赛一条（行主体=比赛，key=赛 id）
  for (const t of tourRows) {
    push(`${t.row.player.uid}:tour`, 1, t.row.createTime, { kind: "tour", score: 0, tour: t.row });
  }
  for (const s of startRows) {
    push(`tstart:${s.row.comp.id}`, 1, s.row.createTime, { kind: "tourStart", score: 0, tour: s.row });
  }
  for (const e of endRows) {
    push(`tend:${e.row.comp.id}`, 1, e.row.createTime, { kind: "tourEnd", score: 0, tour: e.row });
  }

  // 排序：综合分降序；同分时⑥结束行压过③刷新行（张老师 12-12 定「比赛结束头条应比
  // 该比赛所有最好记录头条更靠上」——③行钳 ≤ endTime 后与⑥行同刻常见，tie-break 定序）
  const sorted = [...pool.values()].sort(
    (a, b) => b.score - a.score || (a.row.kind === "tourEnd" ? -1 : 0) - (b.row.kind === "tourEnd" ? -1 : 0)
  ).slice(0, HOME_HEADLINE_NUMBER);
  // 晋升档独立列表（12-12 五轮张老师定）：SUB 候选按同一综合分降序独立取前 9、独立编号；
  // 仅 news 行，无 ⑥ 行 tie-break 诉求，纯分数降序即可
  const subSorted = [...subPool.values()].sort((a, b) => b.score - a.score).slice(0, HOME_HEADLINE_NUMBER);
  // news 行回填完整 NewsItem（作者/详情/称号）；② bv 行是合成行，不参与回填
  // 全部档与晋升档共用一次 getNews（两档 news 行可能重叠，同一 id 只查一次）
  const newsIds = [...sorted, ...subSorted]
    .filter((s) => s.row.kind === "news")
    .map((s) => BigInt((s.row as { news: { id: number } }).news.id));
  if (newsIds.length) {
    const items = await getNews({ limit: newsIds.length, ids: newsIds });
    const byId = new Map(items.map((it) => [N(it.id), it]));
    for (const s of [...sorted, ...subSorted]) {
      if (s.row.kind !== "news") continue;
      const nid = s.row.news.id;
      const it = byId.get(nid);
      if (!it) continue;
      s.row = { kind: "news", score: s.score, news: it, top: s.row.top }; // top 随回填保留（重建行对象，漏了会丢金标）
    }
  }
  // getNews 空回填防御（脏 id）：没拿到完整 NewsItem 的 news 行丢弃
  const rows = sorted
    .filter((s) => s.row.kind !== "news" || !!(s.row as { news: NewsItem }).news.author)
    .map((s) => {
      s.row.score = s.score;
      return s.row;
    });
  // 晋升档行集（12-12 五轮张老师定）：同防御规则（subPool 仅 news 行，author 缺失同样丢弃）
  const subRows = subSorted
    .filter((s) => !!(s.row as { news: NewsItem }).news.author)
    .map((s) => {
      s.row.score = s.score;
      return s.row;
    });
  // 比赛档独立列表（张老师 2026-12-12 二轮定）：三类行按动态时刻倒序取前 9，
  // 同一比赛三类行并存（报名/结束/刷新是不同事件，内容互不重复）
  const compCands: { ct: number; row: HeadlineRow }[] = [];
  for (const t of tourRows) compCands.push({ ct: t.row.createTime, row: { kind: "tour", score: 0, tour: t.row } });
  for (const s of startRows) compCands.push({ ct: s.row.createTime, row: { kind: "tourStart", score: 0, tour: s.row } });
  for (const e of endRows) compCands.push({ ct: e.row.createTime, row: { kind: "tourEnd", score: 0, tour: e.row } });
  compCands.sort(
    (a, b) => b.ct - a.ct || (a.row.kind === "tourEnd" ? -1 : 0) - (b.row.kind === "tourEnd" ? -1 : 0)
  );
  const compRows = compCands.slice(0, HOME_HEADLINE_NUMBER).map((x) => x.row);
  return { rows, subRows, compRows };
}

/** 头条缓存：盐进键（同 getHomeNews 模式，参数即键成分），tag "home-news" 随审核收口一并失效
 *  （v2：2026-12-11 修 SUB 大关条件毫秒/秒单位 bug；v3：2026-12-12 行集带出 lv/bv 供 BV 极值形态渲染；
 *    v4：2026-12-12 TOP30 增加 IOE，收录范围变了必须升键版本；
 *    v5：2026-12-12 pagesize 8→10；v6：2026-12-12 pagesize 10→9，行集变了必须升键版本；
 *    v7：2026-12-12 候选池白名单撤 STAR(54)/NEWBIE(10)（头条四类实际不受影响，保险升键）；
 *    v8：2026-12-12 五类新口径（①TOP20 成绩 video 路 ②TOP200 新纪录 ③BV 界限 ④比赛第 1 名
 *        ⑤SUB 大关 + TOP 质量系数），行集/结构全变必须升键；
 *    v9：2026-12-11 张老师定「TOP 成绩先下掉」——①video 路整体移除（四类），行集/结构变升键；
 *    v10：2026-12-12 头条筛选器（全部/纪录/比赛）——比赛路扩为三类行（③刷新 ⑤启动报名
 *        ⑥结束+第 1 名），行集/结构变必须升键；
 *    v11：2026-12-12 张老师二轮（比赛档恒空指正）——返回结构变 { rows, compRows }，比赛档
 *        改独立列表（③⑤⑥按动态时刻倒序前 9），结构变必须升键；
 *    v12：2026-12-12 张老师三轮（毛盾判例/9 条指正）——③行时刻改冠军本人最后一次成绩动态
 *        （钳 ≤ endTime）、比赛候选去 90 天窗口、⑥行带完赛人数、同刻⑥压③ tie-break，
 *        行集/结构变必须升键；
 *    v13：2026-12-12 张老师四轮——③行改每赛最近三条（type4 按玩家去重）、⑥行去完赛人数
 *        （文案「已结束！冠军：」），行集/结构变必须升键；
 *    v16：2026-12-12 张老师五轮——晋升档改查询层独立 subRows（SUB 候选同算法重排前 9，
 *        非全部档子集过滤），返回结构变必须升键；
 *    v17：2026-12-13 张老师选 B（/video/488191 判例）——②BV 界限改独立 video 路，
 *        news 路撤掉 board_3bv 极值分支、行集/结构变必须升键；
 *    v18：2026-12-15 张老师口径——⑤行改「将于x天后开始（x人已报名）/开始了！（x人已完赛）」，
 *        HeadlineTourStartRow 结构变（+startTime/days/registrations/finishers，行时刻改
 *        比赛日 00:00/开赛时刻），必须升键 */
// 2026-12-17 根治首页卡顿：改读 home_board 快照表（home-headlines-v19）——多路聚合
// （miss 窗内单条 2~4s）只在快照表重算（后台串行泵）执行，读端恒毫秒级，换键/标脏/
// 超龄一律旧值即返零阻塞。内部 gate（bvs/headline）自带 unstable_cache 预热体系不动。
// 演进史（口径变更升键）：v13/v16/v17/v18 见上（12-12~12-15 各轮张老师定稿）；
//    v20：2026-12-18 张老师定「②BV 界限头条只允许严格更优」——holder 改扩边时落库直出、
//        平极值不再生成头条行（撤销「达极值最新一盘」反查口径），行集变必须升键。
//    v21：2026-12-23 张老师需求「单项 TOP10 金标」——news 行带 top={rank,metric}，
//        行结构变升键。
//    v22：2026-12-23 张老师需求「TOP50 的 STNB 纪录也上头条」——①STNB 类别改 type=60
//        行 TOP50 闸（撤 PERSON_RECORD 泛化 stnb200 分支），行集变升键。
//    v23：2026-12-23 张老师定「带金标行加权，排名越高留得越久」——综合分 ×(1+1/名次)，
//        且金标只认本行 od 单项名次（type=60 行用 details.top 快照），分值变升键。
//    v24：2026-12-23 张老师定「3BV<10 的图 STNB 不算」——跨项 STNB 名次加池资格判断
//        （不入池盘不再虚抬综合分，/video/495979 判例），分值变升键。
//    v25：2026-12-23 张老师指正「龚浩然 31.490 全站第 5 无金标」——time 排名方向反了
//        （降序池+rankInDesc 数了比自己慢的个数，高级 31.490 第 5 被算成第 7931）：
//        time 池改升序 + 新增 rankInAsc，time 行金标/综合分双双修复，分值变升键。
//    v27：2026-12-24 张老师定「新闻流不出现任何 TOP 标签，头条保留」——type=60 STNB 行
//        快照名次并入 row.top（≤10 挂标，由 topTag prop 统一渲染；NewsCellView 快照
//        自渲染删除），行结构变升键。
//    v28：2026-12-25 张老师需求「NF TOP10 也有金标」——news 行带 nf（vi.noflag）、
//        row.top 加 nf 位，NF 盘金标名次/文案切 NF 榜池（user_scores_nf），行结构变升键。
//    v30：2026-12-29 张老师定 STNB 成绩 3 位小数——news 回填携带精确 STNB（crx），行载荷变升键。
//    v31：2026-12-31 张老师定「比赛追平赛事纪录也应该有头条，后来者文案为追平了赛事纪录」——
//        ③路纳入追平事件且 HeadlineTourRow 新增 tied 字段，行集/结构变升键。
/** 首页头条板块（2026-12-12 四类口径）：rows=全部档统一动态排序前 9；
 *  subRows=晋升档独立列表（SUB 候选同算法重排前 9，12-12 五轮定）；
 *  compRows=比赛档独立列表（③⑤⑥按动态时刻倒序前 9，不与新闻抢席位） */
export async function getHomeHeadlines(salt = ""): Promise<{ rows: HeadlineRow[]; subRows: HeadlineRow[]; compRows: HeadlineRow[] }> {
  return readBoard("home-headlines-v31", () => getHomeHeadlinesImpl(), salt, REVALIDATE_HOME_CACHE);
}
registerPreheat("home-headlines", REVALIDATE_HOME_CACHE, () => getHomeHeadlines());

/** newsFeedSqlParts 的筛选维度（与 getNews/getNewsPage/getNewsCount 的 opts 对齐） */
interface NewsFeedSqlOpts {
  type?: number;
  types?: number[];
  userId?: number;
  level?: string;
  home?: boolean;
  stage?: FeedStage;
  cursorTime?: bigint;
  cursor?: number;
}

/**
 * 阶段筛选路径（stage≠""）的动态查询 SQL 条件组装（getNews / getNewsPage / getNewsCount 三处共用）：
 * 类型/用户/级别/游标各条件与 Prisma 路径的 feedTypeFilter / newsLevelFilter 严格同义，
 * 行集与计数一致性由三处共用本函数保证。FROM 一律
 * `news n LEFT JOIN video_info vi ON vi.id = n.reference`（阶段档要按 rt 求有效评定时间）。
 * home 口径含首创行（or=0 双标记）与 exp_time/ranked=0 排除，同 homeNewsTypeFilter。
 */
/** gate：首页 3BV/s 闸阈值（opts.home 时必传，调用方 await getHomeBvsGate() 取得；非 home 路径不传） */
function newsFeedSqlParts(
  opts: NewsFeedSqlOpts,
  gate?: HomeBvsGate
): { conds: string[]; params: unknown[]; winConds: string[] } {
  const conds: string[] = [];
  const params: unknown[] = [];
  // 可下推进窗口子查询的静态条件（2026-12-15 窗口治理）：全部字面量、无 ? 参数。
  // news 最新原始行里 ~75% 是不进首页的动态（BV 收集 57 等），窗口若按原始行取，
  // 过滤完产出率仅 ~6%；把 type 类条件下推后窗口即「过滤口径的最近 7 天」，
  // 且 winConds 与时间条件同走 news_type_create_time_idx (type, create_time) 复合索引，
  // 窗口扫描恒毫秒级。下推条件与 conds 中同款条件幂等并存（外层保留不删）。
  const winConds: string[] = [];
  // 类型口径（与 feedTypeFilter 同义：显式 type/types 各自成口径，home 白名单，级别只认成绩类）
  if (opts.type !== undefined) {
    conds.push("n.type = ?");
    params.push(opts.type);
    winConds.push(`n.type = ${Number(opts.type)}`);
  } else if (opts.types) {
    conds.push(`n.type IN (${opts.types.map((t) => Number(t)).join(",")})`);
    winConds.push(`n.type IN (${opts.types.map((t) => Number(t)).join(",")})`);
  } else if (opts.home) {
    const marks = NEWS_RECORD_FIRST_MARKS.map((m) => `n.details_data LIKE '%${m}%'`).join(" OR ");
    // 完赛纯保底排除（2026-11-22 张老师定，与 homeNewsTypeFilter 同口径）：
    // type=59 且 details 带 floorOnly:true（双形态 LIKE）不上首页
    const floorMarks = NEWS_FINISH_FLOOR_MARKS.map((m) => `n.details_data LIKE '%${m}%'`).join(" OR ");
    // 入伍动态（type=10）只进「士兵」档（2026-12-12 张老师定）：白名单已不含 10，
    // sol 档 OR 回；AND 优先级高于 OR——OR 组必须自带括号，不能破坏后面两组 NOT
    const newbieOr = opts.stage === "sol" ? ` OR n.type = ${NEWS_TYPE.NEWBIE}` : "";
    const homeCond =
      `(n.type IN (${NEWS_HOME_TYPES.map(Number).join(",")})${newbieOr})` +
      ` AND NOT (n.type = ${NEWS_TYPE.PERSON_RECORD} AND (${marks} OR n.exp_time = 0 OR n.ranked = 0))` +
      ` AND NOT (n.type = ${NEWS_TYPE.TOUR_FINISH} AND (${floorMarks}))`;
    conds.push(homeCond);
    winConds.push(homeCond);
    // 3BV/s 闸 + 同人合并（2026-12-11）：它们的 ? 参数紧跟在此，先于 userId / 游标参数
    if (!gate) throw new Error("newsFeedSqlParts: home 口径必须传 3BV/s 闸阈值");
    const extra = newsHomeExtraSql(opts.stage ?? "", gate);
    conds.push(...extra.conds);
    params.push(...extra.params);
  } else if (opts.level) {
    conds.push(`n.type IN (${NEWS_LEVEL_TYPES.join(",")})`);
    winConds.push(`n.type IN (${NEWS_LEVEL_TYPES.join(",")})`);
  } else {
    conds.push(`n.type NOT IN (${NEWS_FEED_EXCLUDED.map(Number).join(",")})`);
    winConds.push(`n.type NOT IN (${NEWS_FEED_EXCLUDED.map(Number).join(",")})`);
  }
  if (opts.userId) {
    conds.push("n.`user` = ?");
    params.push(BigInt(opts.userId));
  }
  // 阶段档（含 STAR 排除，见 newsStageSqlCond）
  if (opts.stage) conds.push(newsStageSqlCond(opts.stage));
  // 级别筛选（details JSON lv 字段，双形态 LIKE 匹配；assertVideoLevel 白名单防注入）
  if (opts.level) {
    const lv = assertVideoLevel(opts.level);
    conds.push(`(n.details_data LIKE '%"lv":"${lv}"%' OR n.details_data LIKE '%"lv": "${lv}"%')`);
  }
  // keyset 游标（同刻按 id 分先后，与 Prisma 路径同款）
  if (opts.cursorTime !== undefined && opts.cursor) {
    conds.push("(n.create_time < ? OR (n.create_time = ? AND n.id < ?))");
    params.push(opts.cursorTime, opts.cursorTime, BigInt(opts.cursor));
  }
  return { conds, params, winConds };
}

/** 阶段筛选路径的公共 FROM（vi 别名供 newsPromotedExpSql 使用） */
// 首页新闻流窗口（2026-12-15 四修·张老师定）：**时间过滤，只显示最近 30 天**——
// 7 天口径上线后「新闻太少了」（晚 21:28 反馈），放宽到 30 天。仍不用固定条数
// （条数窗口的两个缺陷：①原始行 ~75% 是不进首页的类型，1000 行原始
// 窗口过滤完只剩 60 条＝「新闻流只有 3 页」根因；②按产出条数语义需要渐进翻倍扫行，
// 复杂度高）。时间窗口天然有界：news 26 万行、30 天窗口走 create_time 索引 +
// winConds（type 白名单等静态条件下推，见 newsFeedSqlParts）走 news_type_create_time_idx
// 复合索引，扫描恒毫秒级；产出多少显示多少，翻过 30 天边界即空流（到底语义）。
// home / stage 的 getNews / getNewsPage / getNewsCount 三处共用 newsFeedFrom，单点生效。
const NEWS_WINDOW_SECONDS = 30 * 86400;

/** 新闻流窗口 FROM：winConds（字面量静态条件）+ 7 天时间条件下推进窗口子查询内部。 */
function newsFeedFrom(stage?: FeedStage, winConds: string[] = []): string {
  const conds = [`n.create_time >= UNIX_TIMESTAMP() - ${NEWS_WINDOW_SECONDS}`, ...winConds];
  const winSub = `(SELECT n.* FROM news n WHERE ${conds.join(" AND ")} ORDER BY n.create_time DESC, n.id DESC) n`;
  return stage ? `${winSub} LEFT JOIN video_info vi ON vi.id = n.reference` : winSub;
}

/** getNews 行装配所需的最小字段：Prisma 行与 stage 路径 raw 行的公共形状
 *  （raw SELECT 用 AS 别名对齐 camelCase；BIGINT 列 $queryRawUnsafe 回 bigint） */
interface NewsFeedRow {
  id: bigint;
  type: number;
  user: bigint;
  reference: bigint;
  expTime: bigint;
  ranked: bigint;
  detailsData: string;
  createTime: bigint;
  /** 首页同人合并：24 小时内第 N 次（仅首页 raw 路径 SELECT 带出，见 newsRecordTimesSql） */
  times?: bigint | null;
}

/**
 * 动态流类型口径（getNews / getNewsPage / getNewsCount 三处必须共用，保证行集与计数一致）：
 * ① 显式 type / types（后台、论坛 tab）各自成口径，不叠加；
 * ② home 口径见 homeNewsTypeFilter（已排除评论等非首页类型）；
 * ③ 级别筛选 + 无显式类型 → 只取成绩类动态（NEWS_LEVEL_TYPES），档掉录像评论的 lv 误命中；
 * ④ 其余 → 排除 NEWS_FEED_EXCLUDED（上传录像 / 晋升）。
 */
function feedTypeFilter(opts: {
  type?: number;
  types?: number[];
  home?: boolean;
  level?: string;
}): Prisma.NewsWhereInput {
  if (opts.type !== undefined) return { type: opts.type };
  if (opts.types) return { type: { in: opts.types } };
  if (opts.home) return homeNewsTypeFilter();
  if (opts.level) return { type: { in: [...NEWS_LEVEL_TYPES] } };
  return { type: { notIn: NEWS_FEED_EXCLUDED } };
}

/** BV 收集动态（type=57）不进首页（2026-11-19 张老师修正：原「破PB进/首收不进」
 *  口径推翻——只进个人主页动态流和关注流）。NEWS_HOME_TYPES 白名单已去掉 57，
 *  此处 NEWS_BV_FIRST_MARKS 常量保留仅作类型文档存档，无消费查询 */
export const NEWS_BV_FIRST_MARKS: string[] = ['"kind":"first"', '"kind": "first"'];

/** 首页新闻流类型过滤（2026-10-25 张老师定，2026-10-26 扩口径）：NEWS_HOME_TYPES 白名单内，
 *  再排除破纪录动态（type=20）中的两类：
 *  ① 首创行 or=0 渲染「创造了」——成绩不值得放首页（10-25 原口径）；
 *  ② 快照 ranked=0（未入榜/封禁）或 exp_time=0（无高级成绩）的破纪录动态
 *    一律不进首页，**含「刷新了」or>0**（2026-10-26 张老师定）。
 *    注：2026-10-28 起军衔制预备役只看 exp_time（ranked 不再参与军衔评定），
 *    本过滤是首页内容闸不是军衔口径，ranked=0 排除口径保留不变。
 *  or=0 落库两种形态（新行数字 "or":0 / 同步存量行字符串 "or":"0"，渲染层 "0">0 同判 false），
 *  details_data 是 VarChar 无法做 JSON 路径过滤，用 contains 双标记匹配（形态普查 2026-10-25 全覆盖）。
 *  getNews / getNewsPage / getNewsCount 三处 home 分支共用，保证行集与计数严格一致。
 *  2026-11-22 张老师定：完赛动态（type=59）纯保底成绩（floorOnly=true，总分全是
 *  保底凑的、实盘 0 局）不进首页——同破纪录「创造了」逻辑，没含金量的战报不上首页；
 *  个人主页/关注流照常显示。floorOnly 由写入点落 details（backfill 脚本回填存量）。
 *  2026-12-12 张老师定：白名单已不含 STAR(54)/NEWBIE(10)。本函数当前仅作口径文档
 *  （home 行集恒走 newsFeedSqlParts raw 路径，sol 档 OR 回 10 在那里实现）。 */
const NEWS_FINISH_FLOOR_MARKS: string[] = ['"floorOnly":true', '"floorOnly": true'];

function homeNewsTypeFilter() {
  return {
    type: { in: NEWS_HOME_TYPES },
    NOT: {
      OR: [
        {
          type: NEWS_TYPE.PERSON_RECORD,
          OR: [
            ...NEWS_RECORD_FIRST_MARKS.map((mark) => ({ detailsData: { contains: mark } })),
            // 未入榜/无高级成绩快照（news 表 exp_time/ranked 列，写入时定值；首页内容闸，非军衔口径）
            { expTime: BigInt(0) },
            { ranked: BigInt(0) },
          ],
        },
        // 完赛纯保底动态（type=59 floorOnly=true 双形态 LIKE；杨鼎判例「已完赛但
        // 无任何成绩」的空 details 行已由写入点停止产生，存量由回填脚本删除）
        ...NEWS_FINISH_FLOOR_MARKS.map((mark) => ({ detailsData: { contains: mark } })),
      ],
    },
  };
}

export async function getNews(opts: {
  type?: number;
  /** 多类型筛选（用户主页「发表」= ARTICLE /「评论」= COMMENT tab，2026-10-27 拆分） */
  types?: number[];
  userId?: number;
  /** 等级筛选（beg/int/exp）：按 details JSON 的 lv 字段匹配（details_data 全为 {"lv":...} 格式） */
  level?: string;
  /** 首页阶段筛选（gen/col/sol/god/man）：按有效评定时间分档（快照与关联录像 real_time
   *  取优，与徽章 recordNewsExpTime 同口径），走 raw SQL 路径，见 newsStageSqlCond（2026-10-31） */
  stage?: FeedStage;
  /** 「关注」筛选（2026-11-18）：只取 userId 关注目标们的全部动态（时间线聚合，不去重）。
   *  与 home/stage 互斥（tab 层面互斥，API 层关注优先）；userId 必传（未登录无关注语义） */
  followeeOf?: number;
  /** keyset 游标：上一批末行的 id，服务端据此查 (create_time,id) 序更早的动态。
   *  2026-10-20 起动态流按 (create_time, id) 倒序（破纪录动态时间=录像上传时间，
   *  id 序不再等于时间序），cursor 单传 id 不再够用——实现上改为先查 cursor 行的
   *  create_time 再做 OR(create_time<ct / 同刻 id<id) keyset，保证翻页无缝。 */
  cursor?: number;
  /** 首页新闻流口径：仅 NEWS_HOME_TYPES（注册/头像/发帖/评论动态不进首页，2026-09-24） */
  home?: boolean;
  limit: number;
  /** 内部：直接指定 id 列表（getNewsPage 页码模式用；与 cursor 互斥） */
  ids?: bigint[];
  /** 内部：getNewsPage 页码模式 id 预查带出的 id→「24 小时内第 N 次」映射（首页口径） */
  times24h?: Map<number, number>;
}): Promise<NewsItem[]> {
  // 2026-10-20 张老师定：动态流按 (create_time, id) 倒序——破纪录动态时间取录像上传时间，
  // 补审积压时动态 id 追表尾而时间是旧的，id 序≠时间序（10-19 方案 B 改审核时间被否，
  // 一批补审动态时间全挤在过审时刻不可接受）。排序不再依赖「id 序=create_time 序」铁律。
  // cursor 为 keyset 语义：先取 cursor 行的 create_time，再 (ct,id) 双条件取更早行。
  let cursorTime: bigint | undefined;
  if (opts.cursor && !opts.ids) {
    const anchor = await prisma.news.findUnique({
      where: { id: BigInt(opts.cursor) },
      select: { createTime: true },
    });
    cursorTime = anchor?.createTime;
  }
  // 「关注」筛选（2026-11-18）：目标 id 集合预查（关注 0 人→空行集），where 改 user IN (...)。
  // 口径=关注目标的**全部动态**（时间线聚合，不做类型过滤、不去重）
  const followeeIds = opts.followeeOf
    ? (
        await prisma.userFollow.findMany({
          where: { follower: BigInt(opts.followeeOf) },
          select: { followee: true },
        })
      ).map((r) => N(r.followee))
    : undefined;
  const where = {
    // 类型口径统一由 feedTypeFilter 决定（含级别筛选只认成绩类，2026-10-27）
    // （stage≠"" 时本 where 整体不参与——阶段档走下方 raw SQL 路径）
    ...(followeeIds !== undefined
      ? followeeIds.length
        ? { user: { in: followeeIds.map(BigInt) } }
        : { id: { in: [] as bigint[] } } // 关注 0 人：恒空集
      : feedTypeFilter(opts)),
    ...(!followeeIds && opts.userId ? { user: BigInt(opts.userId) } : {}),
    // keyset 游标与级别筛选都是 OR 组，必须并列进 AND——曾因两者都写成顶层 OR
    // 而在「cursor + level」组合下后者覆盖前者（级别筛选静默失效）
    ...(() => {
      const and: Prisma.NewsWhereInput[] = [];
      if (!followeeIds && opts.level) and.push(newsLevelFilter(opts.level));
      // 查 (create_time,id) 序比 cursor 行更早的动态（同刻按 id 分先后）
      if (cursorTime !== undefined) {
        and.push({ OR: [{ createTime: { lt: cursorTime } }, { createTime: cursorTime, id: { lt: BigInt(opts.cursor!) } }] });
      }
      return and.length ? { AND: and } : {};
    })(),
  };
  // 阶段筛选（stage≠""）走 raw SQL：档位条件要按关联录像 real_time 求有效评定时间
  // （NEWS_PROMOTED_EXP_SQL，与徽章 recordNewsExpTime 同口径），Prisma where 表达不了。
  // SELECT 别名对齐 Prisma 行形状，下方装配逻辑两路共用。
  // 2026-12-11 首页同人合并：「全部」档（home 无 stage）也走 raw——合并条件是相关子查询，
  // Prisma where 表达不了；同行 SELECT 带出「24 小时内第 N 次」计数（newsRecordTimesSql）
  let rows = (opts.stage || opts.home) && !opts.ids
    ? await (async () => {
        const gate = opts.home ? await getHomeBvsGate() : undefined;
        const { conds, params, winConds } = newsFeedSqlParts({ ...opts, cursorTime, cursor: opts.cursor }, gate);
        const times = opts.home && gate ? newsRecordTimesSql(opts.stage ?? "", gate) : null;
        return prisma.$queryRawUnsafe<NewsFeedRow[]>(
          `SELECT n.id, n.type, n.\`user\` AS user, n.reference,` +
            ` n.exp_time AS expTime, n.ranked, n.details_data AS detailsData, n.create_time AS createTime` +
            (times ? `, ${times.sql} AS times` : "") +
            ` FROM ${newsFeedFrom(opts.stage, winConds)} WHERE ${conds.join(" AND ")}` +
            ` ORDER BY n.create_time DESC, n.id DESC LIMIT ?`,
          ...(times ? times.params : []),
          ...params,
          opts.limit
        );
      })()
    : await prisma.news.findMany({
        where: opts.ids ? { id: { in: opts.ids } } : where,
        orderBy: [{ createTime: "desc" }, { id: "desc" }],
        ...(opts.ids ? {} : { take: opts.limit }),
      });
  // 成绩类动态带出关联录像 real_time（2026-10-30）：双破录像的 3bvs 纪录行动态
  // details 不带时间成绩，军衔评定需按录像 real_time 判「本盘之后实际最好成绩」
  const recordVideoRt = new Map<number, number>();
  const recordVideoB3 = new Map<number, number>();
  {
    const recordTypes: number[] = [NEWS_TYPE.PERSON_RECORD, NEWS_TYPE.AREA_RECORD, NEWS_TYPE.NATION_RECORD, NEWS_TYPE.STNB_RECORD];
    const recordRefs: number[] = [
      ...new Set(
        rows
          .filter((r) => recordTypes.includes(r.type))
          .map((r) => N(r.reference))
          .filter((id) => id > 0)
      ),
    ];
    if (recordRefs.length) {
      const vids = await prisma.videoInfo.findMany({
        where: { id: { in: recordRefs.map(BigInt) } },
        select: { id: true, realTime: true, board3bv: true },
      });
      for (const v of vids) {
        recordVideoRt.set(N(v.id), v.realTime);
        recordVideoB3.set(N(v.id), v.board3bv);
      }
    }
  }
  // 首页合并行提升幅度之和（xN 行用）：仅首页口径且本页真有合并行时才补查一次
  const mergedRecordIds: number[] = [];
  if (opts.home) {
    for (const r of rows) {
      if (r.type === NEWS_TYPE.PERSON_RECORD && newsRowTimes(r, opts.times24h) > 1) {
        mergedRecordIds.push(N(r.id));
      }
    }
  }
  const mergedDeltaMap = mergedRecordIds.length
    ? await fetchMergedDeltaSum(mergedRecordIds, opts.stage ?? "", await getHomeBvsGate())
    : new Map<number, number>();
  // 存量 STNB 纪录新闻（2026-12-29 前写入，details 无 orx）旧成绩精确值补算：
  // 按 m.stnb 一位小数原值 ±0.05 走 video_metrics_stnb_idx 极窄区间（EXPLAIN 实测 ~20 索引行、
  // v/vi 主键 eq_ref），取该区间的最大值录像（即原 MAX(stnb) 那盘）现算 stnbExactOf。
  // 新写入点 stnbnews.ts 已直接落 orx，存量翻篇后本查询自然归零调用。
  const legacyOrxMap = new Map<number, number>();
  {
    const legacyRows = rows
      .filter((r) => {
        if (r.type !== NEWS_TYPE.STNB_RECORD) return false;
        const d = safeJson(r.detailsData);
        return Number(d.or ?? 0) > 0 && !(typeof d.orx === "number" && (d.orx as number) > 0);
      })
      .slice(0, 30);
    if (legacyRows.length) {
      const found = await Promise.all(
        legacyRows.map(async (r) => {
          const d = safeJson(r.detailsData);
          const or1 = Number(d.or ?? 0);
          const lv = typeof d.lv === "string" ? d.lv : "";
          const cand = await prisma.$queryRaw<{ b3: number | null; rt: number | null }[]>`
            SELECT vi.board_3bv AS b3, vi.real_time AS rt
            FROM video_metrics m
            JOIN video v ON v.id = m.id
            JOIN video_info vi ON vi.id = m.id
            WHERE m.stnb >= ${or1 - 0.05} AND m.stnb <= ${or1 + 0.05}
              AND v.\`user\` = ${r.user} AND v.level = ${lv} AND m.id <> ${r.reference}
              AND v.status = ${VIDEO_STATUS.REVIEWED} AND vi.board_3bv >= ${MIN_3BV_FOR_STNB} AND vi.no_record = 0
            ORDER BY m.stnb DESC, m.id ASC
            LIMIT 1
          `;
          const c = cand[0];
          const ex = c?.b3 && c.rt ? stnbExactOf(lv, c.b3, c.rt) : 0;
          return ex > 0 ? ([N(r.id), ex] as const) : null;
        })
      );
      for (const item of found) if (item) legacyOrxMap.set(item[0], item[1]);
    }
  }
  const authors = await usersByIds([...new Set(rows.map((r) => N(r.user)))]);
  // 2026-10-17 称号快照制：军衔按行内 exp_time/ranked 快照评定（写入时定值），
  // 不再按 video_scores_exp 流水重放——入伍/晋升「含同刻」、破纪录「严格早于」的口径
  // 已固化在写入点（review.ts publishNews expTimeOverride），历史行为一次性回填迁移。
  // Phase 5 双体系：批量补算旧版称号（TitlePair），TitleBadge 按观看者体系渲染
  // 2026-10-27 dualTitles 改行序数组（旧 Map 同用户多行塌缩）：按下标配对
  // 2026-11-10 张老师报告（吴宜放 SUB60 动态人神界显示旧称号）：双体系称号都必须按
  // 「破纪录后」口径评定——纪录类动态（type 20/21/22）的行内快照是破纪录前旧值
  // （写入点 expTimeOverride=original.expTime），与军衔侧渲染点 recordNewsExpTime
  // （min(快照,本盘 real_time)，2026-10-30 泛化）严格同口径在此处取有效评定时间，
  // 军衔/人神界两体系自同一 TitlePair 评定，杜绝「军衔已按新档、旧版称号还是旧档」错位
  const pairList = await dualTitles(
    rows.map((r) => ({
      userId: N(r.user),
      expTime: recordNewsExpTime(N(r.expTime), safeJson(r.detailsData), recordVideoRt.get(N(r.reference)) ?? 0),
      ranked: r.ranked === BigInt(1),
      sex: authors.get(N(r.user))?.sex ?? 1,
    }))
  );
  // 录像评论动态的楼主身份批量补全（2026-10-22 张老师要求：渲染「评论了录像 楼主的高级xx.xx」，
  // 楼主要带姓名/性别/称号并可点进主页，与动态作者同款）——按 details.vid 聚合查询；
  // 楼主称号按其录像行内 exp_time/ranked 快照评定（video 表有这两列，见 getVideoDetail）
  const ownerIds = [
    ...new Set(
      rows
        .filter((r) => r.type === NEWS_TYPE.COMMENT && safeJson(r.detailsData).kind === "video")
        .map((r) => {
          const v = safeJson(r.detailsData).vid;
          return typeof v === "number" ? v : 0;
        })
        .filter((v) => v > 0)
    ),
  ];
  let ownerMap = new Map<number, UserBrief & { titles: TitlePair | null }>();
  if (ownerIds.length) {
    // 仅 kind=video 行的 reference 是录像 id（bbs 帖 id 与录像 id 同数值空间，混入会查到别人）
    const videoRefs = [
      ...new Set(
        rows
          .filter((r) => r.type === NEWS_TYPE.COMMENT && safeJson(r.detailsData).kind === "video")
          .map((r) => r.reference)
          .filter(Boolean)
      ),
    ];
    const [ownerBriefs, videoSnaps] = await Promise.all([
      usersByIds(ownerIds),
      prisma.video.findMany({
        where: { id: { in: videoRefs.map(BigInt) } },
        select: { id: true, user: true, expTime: true, ranked: true },
      }),
    ]);
    // vid → 该楼主的录像行快照（同一楼主多部录像取任一行，快照同值）
    const snapByOwner = new Map<number, { expTime: bigint; ranked: bigint }>();
    for (const v of videoSnaps) {
      const ou = N(v.user);
      if (!snapByOwner.has(ou)) snapByOwner.set(ou, { expTime: v.expTime, ranked: v.ranked });
    }
    const ownerPairs = await dualTitles(
      ownerIds.map((id) => ({
        userId: id,
        expTime: N(snapByOwner.get(id)?.expTime ?? 0),
        ranked: (snapByOwner.get(id)?.ranked ?? BigInt(0)) === BigInt(1),
        sex: ownerBriefs.get(id)?.sex ?? 1,
      }))
    );
    // dualTitles 行序数组（2026-10-27）：ownerIds 下标与 ownerPairs 一一对应
    ownerMap = new Map(
      ownerIds.flatMap((id, i) => {
        const b = ownerBriefs.get(id);
        return b ? [[b.id, { ...b, titles: ownerPairs[i] ?? null }] as const] : [];
      })
    );
  }
  // 关注/取关动态（2026-11-18）：被关注人（reference）批量带出——渲染「关注了 XX」用；
  // 称号按被关注人当前成绩评定（关注动态无快照语义，实时值即可）
  const followeeMap = new Map<
    number,
    UserBrief & { title: string; classic: { name: string; color: string } | null }
  >();
  {
    const folRefs = [
      ...new Set(
        rows
          .filter((r) => r.type === NEWS_TYPE.FOLLOW || r.type === NEWS_TYPE.UNFOLLOW)
          .map((r) => N(r.reference))
          .filter((v) => v > 0)
      ),
    ];
    if (folRefs.length) {
      const briefs = await usersByIds(folRefs);
      const scores = await prisma.userScores.findMany({
        where: { id: { in: folRefs.map(BigInt) } },
        select: { id: true, expTime: true },
      });
      const statusRows = await prisma.user.findMany({
        where: { id: { in: folRefs.map(BigInt) } },
        select: { id: true, status: true },
      });
      const expMap = new Map(scores.map((s) => [N(s.id), s.expTime ?? 0]));
      const rankedMap = new Map(statusRows.map((u) => [N(u.id), u.status === 0]));
      const pairs = await dualTitles(
        folRefs.map((id) => ({
          userId: id,
          expTime: expMap.get(id) ?? 0,
          ranked: rankedMap.get(id) ?? false,
          sex: briefs.get(id)?.sex ?? 1,
        }))
      );
      folRefs.forEach((id, i) => {
        const b = briefs.get(id);
        if (b) followeeMap.set(id, { ...b, title: pairs[i]?.m ?? "", classic: pairs[i]?.c ?? null });
      });
    }
  }
  // 报名/完赛动态（type=58/59）：reference=比赛 id，批量带出比赛主体
  // （全称/简称/起止时刻 + 计分口径——type=59「已完赛！最终成绩」按比赛 metric 格式化）
  const tourMap = new Map<
    number,
    { name: string; shortName: string; nameEn: string; shortNameEn: string; alias: string; start: number; end: number; metric: TourMetricKey; desc: boolean; digit?: boolean }
  >();
  {
    const tourRefs = [
      ...new Set(
        rows
          .filter((r) => r.type === NEWS_TYPE.TOUR_JOIN || r.type === NEWS_TYPE.TOUR_FINISH)
          .map((r) => N(r.reference))
          .filter((v) => v > 0)
      ),
    ];
    if (tourRefs.length) {
      const tours = await prisma.tournament.findMany({
        where: { id: { in: tourRefs.map(BigInt) } },
        select: { id: true, name: true, shortName: true, nameEn: true, shortNameEn: true, alias: true, startTime: true, endTime: true, scoreMode: true, scoreConfig: true, isPublic: true },
      });
      // 公开闸（2026-12-25 张老师需求）：不公开（草稿态）比赛的报名/完赛动态整行不出现
      // ——动态文本本身含比赛名，光摘主体（tour=null）不够。存量场景=「公开期报名、
      // 后转不公开」的比赛；新报名动态已由 join/start 闸拦住不会产生。所有 getNews
      // 调用方（首页新闻流/动态页/关注流/个人主页）统一生效
      const hiddenTourIds = new Set<number>();
      for (const t of tours) {
        if (!t.isPublic) {
          hiddenTourIds.add(N(t.id));
          continue;
        }
        const conf = parseScoreConfig(t.scoreMode, t.scoreConfig);
        tourMap.set(N(t.id), {
          name: t.name,
          shortName: t.shortName,
          nameEn: t.nameEn ?? "",
          shortNameEn: t.shortNameEn ?? "",
          alias: t.alias ?? "",
          start: Number(t.startTime),
          end: Number(t.endTime),
          metric: conf?.metric ?? "time",
          desc: conf?.desc ?? false,
          digit: t.scoreMode === "digit_count",
        });
      }
      if (hiddenTourIds.size) {
        rows = rows.filter((r) => {
          if (r.type !== NEWS_TYPE.TOUR_JOIN && r.type !== NEWS_TYPE.TOUR_FINISH) return true;
          const ref = N(r.reference);
          return ref <= 0 || !hiddenTourIds.has(ref);
        });
      }
    }
  }
  return rows.map((r, i) => {
    const d = safeJson(r.detailsData);
    const vid = typeof d.vid === "number" ? d.vid : 0;
    const owner =
      r.type === NEWS_TYPE.COMMENT && d.kind === "video" && vid > 0
        ? ownerMap.get(vid) ?? null
        : null;
    const followee =
      (r.type === NEWS_TYPE.FOLLOW || r.type === NEWS_TYPE.UNFOLLOW) && N(r.reference) > 0
        ? followeeMap.get(N(r.reference)) ?? null
        : null;
    // STNB 纪录新闻 3 位小数精确值注入 details（不改动 or/cr 原字段，兼容军衔/后台/标题闸）：
    // crx 恒由本盘 video_info.board_3bv + real_time 现算 stnbExactOf（免对落库 1 位值补零尾）；
    // orx 优先新行自带值，缺省用上方存量补算值。
    let outDetails = d;
    if (r.type === NEWS_TYPE.STNB_RECORD) {
      const lv = typeof d.lv === "string" ? d.lv : "";
      const b3 = recordVideoB3.get(N(r.reference)) ?? 0;
      const rt = recordVideoRt.get(N(r.reference)) ?? 0;
      const exCr = b3 > 0 && rt > 0 ? stnbExactOf(lv, b3, rt) : 0;
      const exOr =
        legacyOrxMap.get(N(r.id)) ??
        (typeof d.orx === "number" && (d.orx as number) > 0 ? (d.orx as number) : 0);
      outDetails = {
        ...d,
        ...(exCr > 0 ? { crx: exCr } : {}),
        ...(exOr > 0 ? { orx: exOr } : {}),
      };
    }
    return {
      id: N(r.id),
      type: r.type,
      ranked: r.ranked === BigInt(1),
      expTime: N(r.expTime),
      videoRealTime: recordVideoRt.get(N(r.reference)) ?? 0,
      reference: N(r.reference),
      details: outDetails,
      createTime: N(r.createTime),
      recordTimes24h: newsRowTimes(r, opts.times24h),
      recordDelta24h: mergedDeltaMap.get(N(r.id)),
      author: authors.get(N(r.user)) ?? null,
      authorTitles: pairList[i] ?? null,
      videoOwner: owner,
      followee,
      tour:
        (r.type === NEWS_TYPE.TOUR_JOIN || r.type === NEWS_TYPE.TOUR_FINISH) && N(r.reference) > 0
          ? tourMap.get(N(r.reference)) ?? null
          : null,
    };
  });
}

/** 动态页码模式（2026-10-14 用户主页动态翻页条）：(create_time,id) 倒序第 page 页起 limit 条。
 *  页锚点按 base（=调用方传入的页大小）计；skip 恒按 base 锚点，take 才是本批行数
 *  （与列表类 more 接口同语义）。两段查询：先 id 列表（带筛选条件）再复用 getNews 组装军衔。
 *  2026-10-20 排序随 getNews 从 id 倒序改为 (create_time,id) 倒序（上传时间口径，见 getNews 注释）。 */
export async function getNewsPage(opts: {
  types?: number[];
  userId?: number;
  level?: string;
  /** 首页新闻流口径（NEWS_HOME_TYPES），透传 feedTypeFilter / getNews */
  home?: boolean;
  /** 首页阶段筛选（2026-10-29），透传 getNews */
  stage?: FeedStage;
  /** 「关注」筛选（2026-11-18），透传 getNews */
  followeeOf?: number;
  page: number;
  base: number;
  limit: number;
}): Promise<NewsItem[]> {
  // 阶段筛选（2026-10-29）：id 预查走 raw SQL（档位条件需按关联录像 real_time 求有效
  // 评定时间，见 newsFeedSqlParts）；行装配复用 getNews 的 ids 路径（ids 已按档滤过，
  // 不再向 getNews 传 stage，避免重复条件）
  // 2026-12-11 首页同人合并：「全部」档（home 无 stage）也走 raw（同 getNews），并顺带
  // 带出各行「24 小时内第 N 次」计数传给 getNews 的 ids 路径
  let idRows: { id: bigint; times?: bigint | null }[];
  if (opts.stage || opts.home) {
    const gate = opts.home ? await getHomeBvsGate() : undefined;
    const { conds, params, winConds } = newsFeedSqlParts(opts, gate);
    const times = opts.home && gate ? newsRecordTimesSql(opts.stage ?? "", gate) : null;
    idRows = await prisma.$queryRawUnsafe<{ id: bigint; times?: bigint | null }[]>(
      `SELECT n.id${times ? `, ${times.sql} AS times` : ""}` +
        ` FROM ${newsFeedFrom(opts.stage, winConds)} WHERE ${conds.join(" AND ")}` +
        ` ORDER BY n.create_time DESC, n.id DESC LIMIT ? OFFSET ?`,
      ...(times ? times.params : []),
      ...params,
      opts.limit,
      (opts.page - 1) * opts.base
    );
  } else {
    // 「关注」筛选（2026-11-18）：user IN (关注目标) 的 id 预查（与 getNews 同口径）
    const followeeIds = opts.followeeOf
      ? (
          await prisma.userFollow.findMany({
            where: { follower: BigInt(opts.followeeOf) },
            select: { followee: true },
          })
        ).map((r) => N(r.followee))
      : undefined;
    const where = {
      // 与 getNews 同一口径（含级别筛选只认成绩类，2026-10-27）
      ...(followeeIds !== undefined
        ? followeeIds.length
          ? { user: { in: followeeIds.map(BigInt) } }
          : { id: { in: [] as bigint[] } }
        : feedTypeFilter(opts)),
      ...(!followeeIds && opts.userId ? { user: BigInt(opts.userId) } : {}),
      ...(!followeeIds && opts.level ? { AND: [newsLevelFilter(opts.level)] } : {}),
    };
    idRows = await prisma.news.findMany({
      where,
      select: { id: true },
      orderBy: [{ createTime: "desc" }, { id: "desc" }],
      skip: (opts.page - 1) * opts.base,
      take: opts.limit,
    });
  }
  if (!idRows.length) return [];
  return getNews({
    types: opts.types,
    userId: opts.userId,
    level: opts.level,
    home: opts.home,
    followeeOf: opts.followeeOf,
    limit: opts.limit,
    ids: idRows.map((r) => r.id),
    ...(opts.home ? { times24h: newsTimesMap(idRows) } : {}),
  });
}

// （2026-10-17 称号快照制：原「expTimeAtBatch 流水重放」已整体移除——
//  渲染改读行内快照 exp_time/ranked，入伍/晋升/破纪录口径固化在写入点与
//  一次性回填脚本 scripts/backfill-title-snapshot.py 中）

function safeJson(s: string): Record<string, unknown> {
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(s) as Record<string, unknown>;
  } catch {
    // 兜底：历史数据可能带多余转义层（如 2019 转储的 {\"lv\":...}），去一层再试
    try {
      obj = JSON.parse(s.replace(/\\"/g, '"')) as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  // 论坛动态的标题快照（t 字段）带老 ASP 转义实体，出口统一解码（2026-10-15，同 bbs 标题口径）
  if (typeof obj.t === "string") {
    obj = { ...obj, t: decodeLegacyEntities(obj.t) };
  }
  return obj;
}

/**
 * 动态总数（「加载更多」括号内显示剩余条数用）
 * 过滤条件与 getNews 严格一致，否则剩余条数会对不上
 */
async function getNewsCountImpl(opts: {
  type?: number;
  /** 与 getNews 的多类型口径一致（用户主页「发表/评论」tab 剩余条数） */
  types?: number[];
  userId?: number;
  level?: string;
  /** 与 getNews 的 home 口径一致（首页「加载更多」剩余条数） */
  home?: boolean;
  /** 与 getNews 的首页阶段筛选一致（2026-10-29） */
  stage?: FeedStage;
  /** 与 getNews 的「关注」筛选一致（2026-11-18） */
  followeeOf?: number;
  /** 登录态实时盐（2026-11-09）：仅作 unstable_cache 键成分，非筛选条件；impl 直查路径忽略 */
  salt?: string;
}): Promise<number> {
  // 阶段筛选走 raw SQL count（档位条件需按关联录像 real_time 求有效评定时间，
  // 与 getNews / getNewsPage 共用 newsFeedSqlParts，保证行集与计数严格一致）。
  // LEFT JOIN video_info 按 PK 至多一行，不会放大计数。
  // 2026-12-11：首页「全部」档（home 无 stage）也走 raw count——被同人合并掉的行不计数，
  // 与 getNews/getNewsPage 行集严格同口径
  if (opts.stage || opts.home) {
    // 2026-12-14 物化：重 raw count（details_data LIKE + 24h NOT EXISTS 合并）结果落
    // home_metric，读端毫秒级；重算由后台串行刷新器承担，compute 保留原 SQL 零漂移。
    // 键含全部影响 SQL 的 opts 维度（salt 不影响 impl 逻辑，故不入键），长度 < 64。
    const key = `news-count:${opts.stage ?? ""}|${opts.level ?? ""}|${opts.type ?? ""}|${(opts.types ?? []).join(",")}|u${opts.userId ?? ""}`;
    return readMetric<number>(
      key,
      async () => {
        const { conds, params, winConds } = newsFeedSqlParts(opts, opts.home ? await getHomeBvsGate() : undefined);
        const rows = await prisma.$queryRawUnsafe<{ c: bigint }[]>(
          `SELECT COUNT(*) AS c FROM ${newsFeedFrom(opts.stage, winConds)} WHERE ${conds.join(" AND ")}`,
          ...params
        );
        return N(rows[0]?.c);
      },
      600
    );
  }
  void opts.salt;
  // 「关注」筛选（2026-11-18）：user IN (关注目标) 的 count（与 getNews/getNewsPage 严格同口径）
  if (opts.followeeOf) {
    const followeeIds = (
      await prisma.userFollow.findMany({
        where: { follower: BigInt(opts.followeeOf) },
        select: { followee: true },
      })
    ).map((r) => N(r.followee));
    return prisma.news.count({
      where: followeeIds.length ? { user: { in: followeeIds.map(BigInt) } } : { id: { in: [] } },
    });
  }
  return prisma.news.count({
    where: {
      // 与 getNews / getNewsPage 严格同一类型口径（级别筛选只认成绩类，2026-10-27），
      // 否则剩余条数 / 翻页条总页数会与实际行集对不上（stage≠"" 已在上方 raw SQL 分支返回）
      ...feedTypeFilter(opts),
      ...(opts.userId ? { user: BigInt(opts.userId) } : {}),
      ...(opts.level ? { AND: [newsLevelFilter(opts.level)] } : {}),
    },
  });
}

// 2026-10-15 上线前性能审计：news 23 万行无 type 索引时该 count 是全表扫描。
// 键空间有界的组合（首页 home / 版块 type(s) / 级别 level）缓存 60s；
// 带 userId 的组合每用户一档、键空间无界，直查不走缓存（用户页另有索引兜底）。
// singleFlight：home 口径 count 走合并相关子查询（1.8s+）miss 窗内并发挤兑防护
const fetchNewsCountNoUser = singleFlight(
  unstable_cache(
    async (opts: Omit<Parameters<typeof getNewsCountImpl>[0], "userId">) => getNewsCountImpl(opts),
  // v11：2026-11-22 home 口径排除完赛纯保底动态（floorOnly 标记，张老师定）。
  // v10：2026-11-22 home 白名单扩入完赛动态（NEWS_TYPE.TOUR_FINISH，张老师定）——
  //  行集与计数口径同变，换键防旧计数（少了 59 行）最长 5 分钟不更新。
  // v9：2026-10-31 阶段档改按「有效评定时间」分档（快照与关联录像 real_time 取优，
  //  与徽章 recordNewsExpTime 同口径，张老师报告张子豪 69.89 破纪录动态档错位）。
  // v8：2026-10-29 阶段档排除「当选每日一星」动态（STAR 只进「全部」tab，张老师定）。
  // v7：2026-10-29 首页阶段筛选（stage 维度并入键空间：home×stage 5 档，有界）。
  // v6：2026-10-27 级别筛选收窄为「成绩类动态」（录像评论的 lv 不再命中级别 tab）。
  // v5：2026-10-26 home 口径扩「预备役破纪录一律不进首页」（exp_time/ranked=0 并入排除）。
  // v4：缓存 60s → 5min（2026-10-26 慢 SQL 巡检）。home 口径 10-25 上线首创行（or=0）双 LIKE
  // 排除后无法走索引，news 22.8 万行 count 全扫 avg 1.25s × 258 次/日（上线前基线 3 次/日）。
  // total 仅用于页码滑条 maxPage 与 hasMore，滞后 5 分钟无感（新动态多一页晚 5 分钟可翻）
  // v12：2026-12-11 首页同人合并——被合并掉的行不再计数，换键防旧总数滞后
  // v13：2026-12-12 白名单撤 STAR(54)/NEWBIE(10)——home 计数行集同变（张老师定）
  // v14：2026-12-15 新闻流窗口化——home/stage 计数改「最近 1000 行内 COUNT」（永不扫全表）
  // v16：2026-12-15 四修——新闻流窗口 7 天放宽到 30 天，计数行集同变，升键防旧计数
  // v17：2026-12-23 白名单扩入 STNB 纪录新闻（type=60）——home 计数行集同变，升键防旧计数
  // v18：2026-12-25 NF 纪录动态入流 + 同人合并 NF 同键隔离——home 计数行集同变，升键防旧计数
  ["news-count-v18"],
    { revalidate: REVALIDATE_HOME_CACHE, tags: ["home-news"] }
  )
);

// 登录态实时盐版（2026-11-09）：首页计数条随水位变化即时重建；访客键=salt""
const fetchNewsCountLive = singleFlight(
  unstable_cache(
    async (salt: string, opts: Omit<Parameters<typeof getNewsCountImpl>[0], "userId">) =>
      getNewsCountImpl(opts),
    // v6 与 fetchNewsCountNoUser v14 同步（v5＝白名单撤 STAR/NEWBIE；v4＝首页同人合并；
    // v6＝2026-12-15 新闻流窗口化；v8＝2026-12-15 四修窗口 7 天放宽到 30 天，计数行集同变；
    // v9＝2026-12-23 白名单扩入 STNB 纪录新闻 type=60，与 NoUser v17 同步；
    // v10＝2026-12-25 NF 纪录动态入流 + 同人合并 NF 同键隔离，与 NoUser v18 同步）
    ["news-count-live-v10"],
    { revalidate: REVALIDATE_HOME_CACHE, tags: ["home-news"] }
  )
);

export async function getNewsCount(opts: Parameters<typeof getNewsCountImpl>[0]): Promise<number> {
  if (opts.userId) return getNewsCountImpl(opts);
  if (opts.home && opts.salt) return fetchNewsCountLive(opts.salt, opts);
  return fetchNewsCountNoUser(opts);
}

/** 首页新闻总数（固定 home 口径）：page.tsx 与预热注册共用此零参形态，参数不可能漂移 */
export function getHomeNewsCount(salt = ""): Promise<number> {
  return getNewsCount({ home: true, ...(salt ? { salt } : {}) });
}
registerPreheat("news-count", REVALIDATE_HOME_CACHE, async () => {
  await refreshStaleMetrics("news-count:");
  return getHomeNewsCount();
});

// 首页动态缓存主动失效+即时重建的入口在 ./homenews-refresh（2026-11-06 张老师需求）：
// 不能放本文件——queries.ts 会被客户端 bundle 引到（BbsFeed → bbs.ts → 本文件
// 的 videoScores re-export），revalidateTag 顶层 import 直接炸 Pages/Client 编译
// （dev 实证 500）。tag 名 "home-news" 的挂点在本文件三个条目 + homenews-refresh。

// ---------- 封禁用户（旧站「停用」）与「上榜」口径 ----------
// 移植 2008 口径：旧站**所有「上榜」查询都带 `Player_IsLive=1`**（database/mssql/procedures.sql
// 数十处：排行榜 / 军衔人数 / 英雄榜 / 地区榜 / 随机串门），即停用账号**不上榜、不计入人数统计**；
// 而个人主页、录像/评论/帖子的归属照常显示（旧站 Player/Show.asp 也只是隐藏名次块）。
//
// 2026-10-14：旧站停用账号已全量导入新站（user.status=-1，见 scripts/sync/backfill-banned-users.py），
// 需要在新站复刻这条口径。user_scores 与 user 同主键，故用「封禁 id 黑名单」表达——
// 不动 schema；封禁量级仅数百，对 3.4 万行的 user_scores 代价可忽略。
// 原始 SQL 处直接 `JOIN \`user\` u ON u.id = s.id AND u.status = 0`（同义，且更省）。
// 缓存 60 秒：后台封禁/解封最多 1 分钟内体现在榜单。
// 2026-10-16 限时封禁：缓存重建前先清扫到期限时封禁（解禁+连坐录像恢复），
// 保证黑名单不含「已到期」账号。
const fetchBannedUserIds = singleFlight(
  unstable_cache(
    async (): Promise<number[]> => {
      await liftExpiredBans();
      const rows = await prisma.user.findMany({ where: { status: { not: 0 } }, select: { id: true } });
      return rows.map((r) => N(r.id));
    },
    ["banned-user-ids-v1"],
    // 2026-11-03 首页缓存永续化：60→REVALIDATE_HOME_CACHE（配合预热自驱，过期重建由预热承担）
    { revalidate: REVALIDATE_HOME_CACHE }
  )
);

/** 「上榜」口径通用排除条件（无封禁用户时返回空对象，可直接展开进 where） */
export async function rankedOnly(): Promise<{ id?: { notIn: number[] } }> {
  const ids = await fetchBannedUserIds();
  return ids.length ? { id: { notIn: ids } } : {};
}

/** 「上榜」口径的 user 表条件（人数统计用）：只要正常账号 */
const ACTIVE_USER = { status: 0 } as const;

/** 海外判定 SQL 片段（2026-12-11「特邀选手」口径，与当日落库口径一致）：
 *  area=海外 或 country 非空非 CN；空 country=未填按国内。
 *  aCol/cCol=含别名前缀的列名，「海外」常量由调用方以 ? 传参（AREA_OVERSEAS）。
 *  供全国主榜 CN 序位 / 国内 TOP10 / 雷帝判定 / 搜索名次四处共用，防口径漂移。 */
const OVERSEAS_SQL_CHK = (aCol: string, cCol: string) =>
  `(${aCol} = ? OR (IFNULL(${cCol},'') <> '' AND IFNULL(${cCol},'') <> 'CN'))`;

/**
 * CN 序位批量计算（2026-12-13 慢 SQL 巡检改写，张老师拍板「单遍扫描改写」）：
 * 原形态「候选 id IN(...) × 相关子查询 COUNT(*)」——榜单页 20 行各扫一遍成绩表，
 * 生产实测 72 次/日、avg 2.09s、rows_examined 129.7 万/次（全库最高）。
 * 新形态：CTE 一次算全站中国玩家的 ROW_NUMBER（ORDER BY 排序列走 user_scores
 * 单列索引序，(col,id) 平序与榜单行序严格一致），再与候选 LEFT JOIN 点查；
 * 海外候选 rk=0（渲染层显「—」+ 特邀徽章），中国候选取 CN 序位。
 * 口径与 getRankOfUsers/getRankingTable 原相关子查询等价：
 *   计数对象 = col>0 且 status=0 且非海外；候选自身 = col>0 且 status=0；
 *   time 列升序（更小更好）、3bvs/act 列降序（更大更好）；
 *   同分 tie-break：通用列与 col 同向，act 列固定 id 升序。
 */
async function cnRanksByMetric(
  ids: string,
  col: string,
  tbl: string,
  idCol: "id" | "user_id",
  dir: "ASC" | "DESC",
  idDir: "ASC" | "DESC"
): Promise<Map<number, number>> {
  if (!ids) return new Map();
  const rows = await prisma.$queryRawUnsafe<{ id: bigint; rk: bigint | number }[]>(
    `WITH cn AS (
       SELECT s.${idCol} AS id,
              ROW_NUMBER() OVER (ORDER BY s.${col} ${dir}, s.${idCol} ${idDir}) AS rk
       FROM ${tbl} s JOIN \`user\` u ON u.id = s.${idCol}
       WHERE s.${col} > 0 AND u.status = 0
         AND NOT ${OVERSEAS_SQL_CHK("u.area", "u.country")}
     ), cand AS (
       SELECT a.${idCol} AS id, ${OVERSEAS_SQL_CHK("ua.area", "ua.country")} AS overseas
       FROM ${tbl} a JOIN \`user\` ua ON ua.id = a.${idCol} AND ua.status = 0
       WHERE a.${col} > 0 AND a.${idCol} IN (${ids})
     )
     SELECT c.id, CASE WHEN c.overseas THEN 0 ELSE COALESCE(cn.rk, 0) END AS rk
     FROM cand c LEFT JOIN cn ON cn.id = c.id`,
    AREA_OVERSEAS,
    AREA_OVERSEAS
  );
  return new Map(rows.map((r) => [N(r.id), N(r.rk)]));
}

/** 该用户是否在榜（封禁用户一律不在榜；「我在哪里」/定位用） */
export async function isRankedUser(id: number): Promise<boolean> {
  const u = await prisma.user.findUnique({ where: { id: BigInt(id) }, select: { status: true } });
  return !!u && u.status === 0;
}

/** 国内 TOP10：按总计时间前 10（移植 home/_top；展示序仍按总时间，军衔列按高级时间评定）
 *  2026-10-13 张老师要求：原「十大元帅」更名「国内TOP10」，右列表由时间改为「所在地区」，
 *  故此处直接查 user（usersByIds 只回 UserBrief，不含 area） */
async function getTopUsersImpl(
  limit = HOME_TOP_NUMBER
): Promise<(UserBrief & { area: string; title: string; titleDate: number; classic: { name: string; color: string } | null })[]> {
  const rows = await prisma.userScores.findMany({
    where: { sumTime: { gt: 0 }, ...(await rankedOnly()) },
    orderBy: { sumTime: "asc" },
    // 特邀选手口径（2026-12-11 张老师定）：国内 TOP10 只数中国玩家——多取一批再按
    // 海外判定过滤（海外玩家 <30 人，+120 余量充足；缓存 60s，极端竞态下列表不满可接受）
    take: limit + 120,
  });
  const users = await prisma.user.findMany({ where: { id: { in: rows.map((r) => r.id) } } });
  const byId = new Map(users.map((u) => [N(u.id), u]));
  // 过滤海外（口径同 OVERSEAS_SQL_CHK，此处走 TS 侧 Map）后截前 limit
  const cnRows = rows
    .filter((r) => {
      const u = byId.get(N(r.id));
      return !!u && u.area !== AREA_OVERSEAS && (!u.country || u.country === "CN");
    })
    .slice(0, limit);
  // Phase 5：批量补旧版称号备选（2026-11-06 总司令/雷帝=动态阈值档，dualTitles 内部统一评定）
  const kingTh = await getThunderKingThreshold();
  // dualTitles 行序数组（2026-10-27）：与 rows 下标一一对应
  const topPairs = await dualTitles(
    cnRows.map((r) => ({ userId: N(r.id), expTime: N(r.expTime), ranked: true, sex: byId.get(N(r.id))?.sex ?? 1 }))
  );
  return cnRows.map((r, i) => {
    const u = byId.get(N(r.id));
    return {
      id: N(r.id),
      chineseName: u?.chineseName ?? "?",
      englishName: u?.englishName ?? "",
      sex: u?.sex ?? 1,
      area: u?.area ?? "",
      title: title(r.expTime, kingTh),
      classic: topPairs[i]?.c ?? null,
      // 获得军衔的时间（近似值）：三项最好成绩日期中的最新一个
      titleDate: Math.max(N(r.begTimeDate), N(r.intTimeDate), N(r.expTimeDate)),
    };
  });
}

// 2026-10-15 性能审计：首页右栏排行前十，榜内成员极少变动，缓存 60s
const fetchTopUsers = singleFlight(unstable_cache(getTopUsersImpl, ["top-users-v2"], { revalidate: REVALIDATE_HOME_CACHE }));

export async function getTopUsers(
  limit = HOME_TOP_NUMBER
): Promise<(UserBrief & { area: string; title: string; titleDate: number; classic: { name: string; color: string } | null })[]> {
  return fetchTopUsers(limit);
}

// ---------- 排行榜 ----------

// 字段名构造（导出给 ranksnap 进步榜复用，保证 8 列成绩映射一致）
export const SCORE_FIELD = (level: Level, order: Order) => `${level}${order === "time" ? "Time" : "3bvs"}` as const;
export const VIDEO_FIELD = (level: Level, order: Order) => `${level}${order === "time" ? "TimeVideo" : "3bvsVideo"}` as const;
const DATE_FIELD = (level: Level, order: Order) => `${level}${order === "time" ? "TimeDate" : "3bvsDate"}` as const;

// user_scores 与 user_scores_nf 字段结构一致，收敛为统一委托类型，避免 union delegate 不可调用
interface UserScoresDelegate {
  count(args: { where?: Record<string, unknown> }): Promise<number>;
  findMany(args: {
    where?: Record<string, unknown>;
    select?: { id: true };
    orderBy: Record<string, string>;
    skip?: number;
    take?: number;
  }): Promise<Record<string, bigint | number | null>[]>;
  findUnique(args: {
    where: { id: bigint };
  }): Promise<Record<string, bigint | number | null> | null>;
}

function userScoresTable(nf: boolean): UserScoresDelegate {
  return (nf ? prisma.userScoresNf : prisma.userScores) as unknown as UserScoresDelegate;
}

/** 批量取 7 日活跃值（2026-11-10 地区内页「活跃」列）：user_activity_snapshot 点查，
 *  与用户主页活跃值/领军人物判定同源（每分钟刷新）。查无快照行（或活跃值 0）不入 Map。 */
export async function getActPoints(ids: number[]): Promise<Map<number, number>> {
  const uniq = [...new Set(ids.filter((i) => Number.isInteger(i) && i > 0))].map((v) => BigInt(v));
  if (!uniq.length) return new Map();
  const rows = await prisma.userActivitySnapshot.findMany({
    where: { userId: { in: uniq }, activePoints: { gt: 0 } },
    select: { userId: true, activePoints: true },
  });
  return new Map(rows.map((r) => [N(r.userId), N(r.activePoints)]));
}

export async function getRanking(
  level: Level,
  order: Order,
  page: number,
  nf = false
): Promise<{ users: RankingUser[]; total: number; pageSize: number }> {
  const field = SCORE_FIELD(level, order);
  // NF（无标雷）榜切换数据源（移植 2008 版 Ranking_NF 的 *_Score_NF 语义）
  const table = userScoresTable(nf);
  const where: Record<string, unknown> = { [field]: { gt: 0 }, ...(await rankedOnly()) };
  const total = await table.count({ where });
  const rows = await table.findMany({
    where,
    orderBy: { [field]: ORDER_DIRECTION[order] },
    skip: (page - 1) * RANKING_PAGESIZE,
    take: RANKING_PAGESIZE,
  });
  const authors = await usersByIds(rows.map((r) => N(r.id)));
  const kingTh = await getThunderKingThreshold(); // 2026-11-06 总司令=动态阈值档
  const vField = VIDEO_FIELD(level, order);
  const dField = DATE_FIELD(level, order);
  const users: RankingUser[] = await Promise.all(
    rows.map(async (r, i) => {
      const rec = r as unknown as Record<string, bigint | number | null>;
      const brief = authors.get(N(r.id)) ?? { id: N(r.id), chineseName: "?", englishName: "", sex: 1 };
      return {
        ...brief,
        rank: (page - 1) * RANKING_PAGESIZE + i + 1,
        score: N(rec[field] as number),
        videoId: N(rec[vField] as bigint),
        date: N(rec[dField] as bigint),
        title: title(rec.expTime as number | null, kingTh),
      };
    })
  );
  return { users, total, pageSize: RANKING_PAGESIZE };
}

/** 「我在哪里」：计算用户在排行榜的页码（移植 Ranking::getPage，同分时从粗定位逐页扫描找到本人）。
 *  带 area 时限定该地区人口（2026-10-14 地区内页搜索定位；本人不在该地区返回 -1）。
 *  2026-11-10：level=act（7 日活跃值）分支——数据源 user_activity_snapshot，
 *  排序 active_points DESC / 同值 userId ASC（与榜单 act 列同口径）。 */
export async function getRankingPageOfUser(
  id: number,
  level: RankLevel,
  order: Order,
  nf = false,
  area?: string
): Promise<number> {
  // act 列（地区内页「活跃」排序定位）：快照表活跃值页码，无成绩表参与
  if (level === "act") {
    const snap = await prisma.userActivitySnapshot.findUnique({
      where: { userId: BigInt(id) },
      select: { activePoints: true },
    });
    const score = snap ? N(snap.activePoints) : 0;
    if (score <= 0) return -1;
    const areaUsers = area
      ? await prisma.user.findMany({ where: { area, ...ACTIVE_USER }, select: { id: true } })
      : null;
    if (area && !areaUsers!.some((u) => N(u.id) === id)) return -1;
    const where = {
      activePoints: { gt: 0 },
      ...(areaUsers ? { userId: { in: areaUsers!.map((u) => u.id) } } : {}),
    };
    const better = await prisma.userActivitySnapshot.count({ where: { ...where, activePoints: { gt: score } } });
    let offset = better - (better % RANKING_PAGESIZE);
    for (;;) {
      const rows = await prisma.userActivitySnapshot.findMany({
        where,
        select: { userId: true },
        orderBy: [{ activePoints: "desc" }, { userId: "asc" }],
        skip: offset,
        take: RANKING_PAGESIZE,
      });
      if (!rows.length) return -1;
      if (rows.some((r) => N(r.userId) === id)) return Math.floor(offset / RANKING_PAGESIZE) + 1;
      offset += RANKING_PAGESIZE;
    }
  }
  const field = SCORE_FIELD(level, order);
  const table = userScoresTable(nf);
  if (!(await isRankedUser(id))) return -1; // 封禁用户不在榜
  const row = await table.findUnique({ where: { id: BigInt(id) } });
  if (!row) return -1;
  const score = Number((row as unknown as Record<string, number | null>)[field] ?? 0);
  if (!score) return -1;
  // 地区内页：人口限定该地区注册用户（与 getRankingTable 的 area 过滤同口径）
  let idIn: Record<string, unknown> | undefined;
  if (area) {
    const areaUsers = await prisma.user.findMany({ where: { area, ...ACTIVE_USER }, select: { id: true } });
    if (!areaUsers.some((u) => N(u.id) === id)) return -1;
    idIn = { id: { in: areaUsers.map((u) => u.id) } };
  }
  const ranked = await rankedOnly();
  const better = await table.count({
    where: {
      ...(order === "time" ? { [field]: { lt: score, gt: 0 } } : { [field]: { gt: score } }),
      ...idIn,
      ...ranked,
    },
  });
  let offset = better - (better % RANKING_PAGESIZE);
  for (;;) {
    const rows = await table.findMany({
      where: { [field]: { gt: 0 }, ...idIn, ...ranked },
      select: { id: true },
      orderBy: { [field]: ORDER_DIRECTION[order] },
      skip: offset,
      take: RANKING_PAGESIZE,
    });
    if (!rows.length) return -1;
    if (rows.some((r) => N(r.id) === id)) return Math.floor(offset / RANKING_PAGESIZE) + 1;
    offset += RANKING_PAGESIZE;
  }
}

/**
 * 批量求用户在成绩榜中的名次（2026-10-14 张老师要求：搜索下拉也显示名次）。
 * 口径与榜单表格完全一致：区间 [field > 0] 内按 field 排序，**同分时 id 与主排序同向**
 * （榜单查询走 (field, id) 二级索引：升序=正向扫描 → 同分 id 升序；降序=反向扫描（EXPLAIN
 * 的 Backward index scan）→ 同分 id 降序。实测 3bvs 列同分极多，这个方向差会带来几十名偏差）。
 * 故名次 = 1 + 更好者数 + 同分且 id 更靠前者数（比较符与主排序同向）。
 * 不在表中或成绩为 0 的 id 不出现在结果里（前端显示「未加入排行」）。
 * 单条 SQL（候选 id 各做一次索引区间统计，12 个候选约 40ms），不缓存。
 */
export async function getRankOfUsers(
  ids: number[],
  by: RankingBy,
  nf = false,
  area?: string
): Promise<Map<number, number>> {
  // 只接受正整数 id 后直插 SQL（无注入面；配合下面的 0 值过滤）
  const uniq = [...new Set(ids.filter((i) => Number.isInteger(i) && i > 0))];
  if (!uniq.length) return new Map();
  const { level, order } = byLevelOrder(by);
  // act 列（2026-11-10 地区内页「活跃」排序）：名次口径=快照表活跃值降序、同值 userId
  // 升序（与榜单 act 列完全一致）；活跃值 0 / 无快照行=未加入该排序。
  // area 来源=whereami/search 的 URL 参数（slice(0,12) 截断），值走 ? 占位符（$queryRaw 变参）
  if (level === "act") {
    const idList = uniq.join(",");
    // 特邀口径（2026-12-11）：名次只在中国玩家间累计，海外候选 rk=0
    // （2026-12-13 改走 cnRanksByMetric 单遍扫描，口径不变）
    if (!area) {
      return cnRanksByMetric(idList, "active_points", "user_activity_snapshot", "user_id", "DESC", "ASC");
    }
    const rows = await prisma.$queryRaw<{ id: bigint; rk: bigint }[]>`SELECT a.user_id id, 1 + (SELECT COUNT(*) FROM user_activity_snapshot b
            JOIN \`user\` ub ON ub.id = b.user_id AND ub.status = 0 AND ub.area = ${area}
          WHERE b.active_points > 0 AND (b.active_points > a.active_points
            OR (b.active_points = a.active_points AND b.user_id < a.user_id))) AS rk
        FROM user_activity_snapshot a
        JOIN \`user\` ua ON ua.id = a.user_id AND ua.status = 0 AND ua.area = ${area}
        WHERE a.active_points > 0 AND a.user_id IN (${idList})`;
    return new Map(rows.map((r) => [N(r.id), N(r.rk)]));
  }
  // 2026-10-27 SQL 注入加固：列名/表名走占位符接不了，只能拼——拼前过 assertIdent 白名单断言
  const col = assertIdent(`${level}_${order === "time" ? "time" : "3bvs"}`); // raw SQL 用 snake_case 列名
  const tbl = assertIdent(nf ? "user_scores_nf" : "user_scores");
  const cmp = order === "time" ? "<" : ">"; // time 越小越好、3bvs 越大越好（同分时 id 也按此向排）
  // 地区内页搜索（2026-10-14）：名次限定该地区人口（join `user` 过滤 area），
  // 本人不在该地区的 id 不出现在结果里（前端显示「未加入地区排行」）；area 一律 ? 传参
  if (area) {
    const rows = await prisma.$queryRawUnsafe<{ id: bigint; rk: bigint }[]>(
      `SELECT a.id, 1 + (SELECT COUNT(*) FROM ${tbl} b
            JOIN \`user\` ub ON ub.id = b.id AND ub.area = ? AND ub.status = 0
          WHERE b.${col} > 0 AND (b.${col} ${cmp} a.${col} OR (b.${col} = a.${col} AND b.id ${cmp} a.id))) AS rk
        FROM ${tbl} a
        WHERE a.${col} > 0 AND a.id IN (${uniq.join(",")})
          AND a.id IN (SELECT id FROM \`user\` WHERE area = ? AND status = 0)`,
      area,
      area
    );
    return new Map(rows.map((r) => [N(r.id), N(r.rk)]));
  }
  // 封禁用户不上榜：候选人自身与 CN 序位计算都 join user.status = 0
  // 特邀选手口径（2026-12-11 张老师定）：名次只在中国玩家间累计；
  // 海外候选本人无 CN 名次（rk=0，渲染层按「—」/不显名次处理）
  // （2026-12-13 改走 cnRanksByMetric 单遍扫描：time 升序、3bvs 降序，同分 id 与 col 同向）
  return cnRanksByMetric(
    uniq.join(","), col, tbl, "id",
    order === "time" ? "ASC" : "DESC",
    order === "time" ? "ASC" : "DESC"
  );
}

// ---------- 录像列表 ----------

/** 时间成绩搜索窗口 + 各排序有效性过滤的公共 WHERE 片段（行查询与 count 同源）。
 *  索引设计（2026-10-15 实测）：time/3bv 走 video_info 索引序扫描（免 30 万行 filesort），
 *  3bvs 计算比值走 (board_3bv, real_time) 复合覆盖索引（filesort 免回表），
 *  comments/clicks 走 video_stat 单列索引反向扫描；故 ORDER BY 不带跨表 tie-break
 *  （混合方向会强制 filesort；索引序扫描的并列键按 InnoDB (键,id) 物理序天然稳定）。
 *  返回 selectId：id 列取驱动表别名（vi/vs/v id 同值，各 join 形态下别名必须存在）。 */
function videoListConds(opts: {
  level: VideoLevel | "all";
  order: VideoListOrder;
  author?: number;
  win: [number, number] | null;
  /** 3BV 精确筛选（2026-10-20）：vi.board_3bv = N（显示值即库值，无舍入窗口） */
  bv: number | null;
  /** NF 筛选（2026-10-20 张老师要求）：只显示 NF 录像（vi.noflag=1） */
  nf: boolean;
  /** COUNT 路径（2026-11-03 慢 SQL 巡检修复）：true 时 vm 不加 FORCE INDEX——
   *  FORCE(stnb_idx) 是给行查询 ORDER BY stnb 索引序免 filesort 用的（2026-10-20
   *  「STNB 排序 10~12s」修复主力），COUNT 无排序需求，被钉死的 vm 索引全扫
   *  31.5 万行 + 每行两次 PK 回表（62.5 万 lookup）纯浪费；生产 EXPLAIN ANALYZE
   *  实测去 FORCE 后优化器自选 video 覆盖索引驱动 2.86s→1.48s（快一倍）。
   *  ioe 同理（行查询反扫 ioe_idx 只取前 N 行，COUNT 全量数行用不上索引序）。 */
  forCount?: boolean;
}): { joins: string; where: string; selectId: string } {
  const { level, order, author, win, bv, nf, forCount } = opts;
  const needVi =
    !!win || !!bv || nf || order === "time" || order === "3bv" || order === "3bvs" || order === "stnb";
  const needVs = order === "comments" || order === "clicks";
  // 2026-10-20 ioe/stnb 排序：join video_metrics（指标行可能缺——老盘跑批已全量覆盖，
  // 仅个别解析失败盘无行；排序语义=「有指标者中排前」，缺行自然不出现）
  const needVm = order === "ioe" || order === "stnb";
  // 2026-10-20 stnb 单表化曾在此免 join（vm 与 v 全量一致）——2026-10-22 作废：
  // 前台列表屏蔽录像（status=0）一律不展示（张老师指令），vm 无 status 列必须
  // join video 过滤。
  // 2026-10-25 个人页排序卡顿修复（张老师报「STNB/IOE 比其他排序卡」）：FORCE INDEX
  // 收窄到无 author 的全站列表——author 过滤选择性极高（个人录像几百条 vs 全站 30 万），
  // FORCE 钉死 vm 驱动会沿全表指标序扫描找该用户的行（每行 video/video_info 两次 PK
  // 回表，级别筛选/翻页越深扫得越多）；IOE 更惨：ORDER BY ioe 用不上 stnb 索引 →
  // 全表扫 29.6 万行 + filesort（本地实测 ~0.9s，「等一会才刷新」的根因）。去 FORCE 后
  // 优化器走 video(user) 索引驱动 + 用户录像小集合 filesort（本地实测毫秒级）。
  // 全站路径保留 FORCE（2026-10-20「STNB 排序 10~12s」根因修复的主力），但索引按排序列
  // 匹配：ioe 排序反扫 ioe 索引——原两排序共用 stnb_idx 是笔误，[ioe] 索引建了却被
  // FORCE 废掉（全站 IOE 排序同样在吃全表扫 + filesort）。
  const table = needVm
    ? author || forCount
      ? "video_metrics vm"
      : `video_metrics vm FORCE INDEX (${
          order === "ioe" ? "video_metrics_ioe_idx" : "video_metrics_stnb_idx"
        })`
    : needVi
      ? "video_info vi"
      : needVs
        ? "video_stat vs"
        : "video v";
  // 2026-10-20 修复：驱动表之外的引用表必须补 JOIN——bv/time 筛选（needVi）+ comments/clicks
  // 排序（needVs）组合下，驱动表是 video_info 而 conds 引用 vs.comments/vs.clicks，
  // 漏 JOIN 直接 SQL 报错 500（线上定向列表点「评论/点击」无反应的根因）
  const joins = `FROM ${table} JOIN video v ON v.id = ${
    needVm ? "vm.id" : needVi ? "vi.id" : needVs ? "vs.id" : "v.id"
  }${needVi && needVm ? " JOIN video_info vi ON vi.id = v.id" : ""}${
    needVs && (needVi || needVm) ? " JOIN video_stat vs ON vs.id = v.id" : ""
  }`;
  const selectId = needVm ? "vm.id" : needVi ? "vi.id" : needVs ? "vs.id" : "v.id";
  const conds: string[] = [];
  // 2026-10-23 张老师指令：待审（status=10）录像即上前台（列表/首页流/个人主页，
  // 渲染层无「已审核✓」下标）；屏蔽（0）仍一律不进。原 2026-10-22 的全路径
  // v.status=20 过滤放宽为 <>0（旧站 2008 语义：IsLive=1 即显示，审核只管成绩入榜）
  conds.push(`v.status <> ${VIDEO_STATUS.BANNED}`);
  // NF 筛选（2026-10-20）：needVi 已因 nf=true 走 video_info 驱动/JOIN，
  // 此处统一 vi 列引用安全
  if (nf) conds.push(`vi.noflag = 1`);
  // 2026-10-27 SQL 注入加固：级别走 assertVideoLevel 运行时白名单，脏值立即抛错（勿静默拼接）
  if (level !== "all") conds.push(`v.level = '${assertVideoLevel(level)}'`);
  if (author) conds.push(`v.user = ${BigInt(author)}`);
  if (win) conds.push(`vi.real_time >= ${win[0]} AND vi.real_time < ${win[1]}`);
  if (bv !== null) conds.push(`vi.board_3bv = ${bv}`);
  if (order === "time" || order === "3bvs" || order === "stnb") conds.push(`vi.real_time > 0`);
  // 运气盘限界（2026-10-20 张老师定：初级 3BV<10 不参与排行；2026-12-23 张老师定
  // STNB 独立下限统一 10——3BV<10 的图 STNB 不算，见 MIN_3BV_FOR_STNB）：
  // 3bvs 用 MIN_3BV_FOR_3BVS（初 10 / 中 4 / 高 4）、stnb 用 MIN_3BV_FOR_STNB（统一 10）——
  // 不限则初级 3BV=2 的 0.09s 秒开盘 STNB 4316 会霸榜（STNB 榜同理，见 fetchStnbCollection）。
  // 2026-10-20 修复：bv 精确筛选时跳过限界——用户已锁定 3BV 集合（如初级 3BV=5 的
  // 定向列表），限界与筛选矛盾会把行全部滤空（线上点 3BVS/STNB「录像消失」根因）；
  // 无效成绩由渲染层处理（videoScores 低于限界记负值显示删除线，口径一致）
  if (order === "3bvs" && bv === null)
    conds.push(
      `vi.board_3bv >= CASE v.level WHEN 'beg' THEN ${MIN_3BV_FOR_3BVS.beg} WHEN 'int' THEN ${MIN_3BV_FOR_3BVS.int} ELSE ${MIN_3BV_FOR_3BVS.exp} END`
    );
  if (order === "stnb" && bv === null)
    conds.push(`vi.board_3bv >= ${MIN_3BV_FOR_STNB}`);
  if (order === "comments") conds.push(`vs.comments > 0`);
  if (order === "clicks") conds.push(`vs.clicks > 0`);
  // 运气盘不按成绩排序（2026-11-02 张老师定）：no_record=1 的盘所有成绩划线无效，
  // 按时间/3BV/s/STNB 排序的列表不出现（3BV 精确搜索/上传时间序照常可见）
  if (order === "time" || order === "3bvs" || order === "stnb")
    conds.push(`vi.no_record = 0`);
  return { joins, where: conds.length ? `WHERE ${conds.join(" AND ")}` : "", selectId };
}

/** 列表总数（非默认排序/时间搜索路径）：join 计数有 0.1~0.5s 代价（30 万行），
 *  挂 60s 缓存（2026-10-15 上线前性能审计同口径：热点统计必须 unstable_cache）；
 *  键升级 v2（改查询逻辑必须升缓存键版本号）；v3（2026-10-20：videoListConds
 *  加 3bv 精确筛选与 ioe/stnb 排序，键空间随参数扩容）；v4（2026-10-20：stnb
 *  排序补运气盘限界 MIN_3BV_FOR_3BVS，与 3bvs 口径对齐）；v5（2026-10-20 修复：
 *  bv 筛选时跳过运气盘限界 + needVs 时补 video_stat JOIN——旧缓存里这些组合的
 *  计数是 0/陈旧值，必须失效）；v6（2026-10-20：stnb 无筛选路径单表化免 join，
 *  条件列同步换 vm 自身列——旧缓存计数同值但查询形态已变，失效重来）；
 *  v7（2026-10-20：加 NF 筛选参数，键空间扩容）；
 *  v8（2026-10-22：全路径统一 v.status=20 过滤（屏蔽/待审不进前台）——
 *  stnb 单表化作废恢复 join video，旧缓存计数含屏蔽行，必须失效）；
 *  v9（2026-10-23：待审放行进前台，过滤放宽 v.status<>0——旧缓存计数不含
 *  待审行，必须失效）；
 *  v10（2026-10-25：FORCE INDEX 收窄到无 author 路径 + ioe 排序改反扫 ioe 索引，
 *  查询计划形态变——旧缓存计数值仍正确但为彻底失效重来）；
 *  v11（2026-11-02：运气盘 no_record=1 不进按成绩排序的列表——旧缓存计数含
 *  运气盘行（当前为 0 行，防患未然），必须失效重来）；
 *  v12（2026-11-03：COUNT 路径去 FORCE INDEX——stnb/ioe 计数不再钉 stnb_idx/
 *  ioe_idx 全扫（优化器自选计划生产实测快一倍）+ revalidate 60→300s 摊薄冷启动） */
const getVideoListJoinCount = unstable_cache(
  async (
    level: string,
    order: string,
    author: number,
    time: string,
    bv: number,
    nf: boolean
  ): Promise<number> => {
    const win = parseVideoTimeWindow(time);
    const { joins, where } = videoListConds({
      level: level as VideoLevel | "all",
      order: order as VideoListOrder,
      author: author || undefined,
      win,
      bv: bv || null,
      nf,
      forCount: true,
    });
    const rows = await prisma.$queryRawUnsafe<{ c: bigint }[]>(`SELECT COUNT(*) AS c ${joins} ${where}`);
    return N(rows[0]?.c);
  },
  ["video-list-join-count", "v12"],
  { revalidate: REVALIDATE_HOME_CACHE }
);

/**
 * 录像列表（2026-10-15 张老师需求重构：右侧排序 tabs 换搜索框后，排序改表头点击，
 * 6 列 × 级别/玩家/时间筛选须全组合可用）：
 * - order=id（默认，上传时间倒序）且无时间搜索：保持原路径（video 表 / 成绩表，
 *   2026-10-22 起按 (create_time, id) 倒序——真上传时间序，索引已补齐）；
 * - 其余排序或时间成绩搜索：统一 join 查询（驱动表与 ORDER BY 按排序键选索引，见 videoListConds）。
 * 时间成绩搜索：parseVideoTimeWindow 的 ±5ms 显示舍入窗口（匹配所有显示相同的成绩）。
 * 各排序方向：time 升序（快在前）、3bv 降序（大在前）、3bvs/stnb 降序（快/大在前，
 * 均排除运气盘：初级 3BV<10、中/高级 3BV<4，见 MIN_3BV_FOR_3BVS——2026-10-20 张老师定
 * STNB 成绩与 3BV/s 同口径，限界内才有效）、
 * comments/clicks 降序（多在前，保留原 >0 过滤口径）。
 */
/** 录像列表（2026-12-17 张老师扩展）：第一页「无搜索、非批量」组合走 home_board 快照
 *  ——键=level×order×dir×nf（枚举有界）；author/time/bv 搜索、pageSize/pageAnchor
 *  批量（用户主页/加载更多）、includeBanned 保持原路径（键空间无界不进快照）。 */
export async function getVideoList(opts: {
  level: VideoLevel | "all";
  order: VideoListOrder;
  /** 排序方向（2026-10-23 升降序切换）：缺省=该列默认方向（VIDEO_LIST_DEFAULT_DIR） */
  dir?: VideoListDir;
  author?: number;
  /** 时间成绩搜索输入（秒字符串，如 "37.29"），非法输入忽略 */
  time?: string;
  /** 3BV 精确搜索输入（整数字符串，如 "42"），非法输入忽略（2026-10-20） */
  bv?: string;
  /** NF 筛选（2026-10-20 张老师要求）：true=只显示 NF 录像 */
  nf?: boolean;
  /** 屏蔽盘放行（2026-10-23 张老师需求）：true=不过滤 status=0（本人主页看自己被屏蔽
   *  的录像用）。仅默认排序（order=id 无搜索）路径支持；其余排序路径走
   *  videoListConds 仍滤屏蔽（个人页屏蔽盘排序无意义，本人按上传时间翻找即可） */
  includeBanned?: boolean;
  page: number;
  /** 每页条数（默认 VIDEO_PAGESIZE；用户主页录像版块传 USER_VIDEO_NUMBER，2026-09-26） */
  pageSize?: number;
  /** 页锚点（2026-10-26 修复「加载更多」跳行漏行）：OFFSET/skip 恒按本页基锚定，pageSize
   *  （size）退化为「本批行数 take」。原实现 OFFSET=(page-1)*size 与客户端页码按 20/页
   *  推进（page = winStart + items.length/20）基准错位——递增批量（40/80/100）下每次
   *  「加载更多」都跳过一段行且间隙越滚越大（81-130 行区间整段漏掉，玩家钱旭程评论=5
   *  的 342344 落在间隙里「翻不到」的根因）。对齐 BBS/Ranking/Grow/News 的
   *  skip-锚定-base 模式；锚点恒为 20（/video 列表与用户主页页基相同）。 */
  pageAnchor?: number;
}): Promise<{ videos: VideoListItem[]; total: number; pageSize: number }> {
  // 快照分流（2026-12-17）：默认第一页（无搜索/批量/屏蔽放行）进快照，键枚举有界
  if (
    opts.page === 1 &&
    !opts.author &&
    !opts.time &&
    !opts.bv &&
    !opts.includeBanned &&
    opts.pageSize === undefined &&
    opts.pageAnchor === undefined
  ) {
    const dirKey = opts.dir ?? VIDEO_LIST_DEFAULT_DIR[opts.order];
    return boardSnapshot(
      `rk-vlist:${opts.level}:${opts.order}:${dirKey}:${!!opts.nf}`,
      () => getVideoListImpl(opts)
    );
  }
  return getVideoListImpl(opts);
}

async function getVideoListImpl(opts: {
  level: VideoLevel | "all";
  order: VideoListOrder;
  dir?: VideoListDir;
  author?: number;
  time?: string;
  bv?: string;
  nf?: boolean;
  includeBanned?: boolean;
  page: number;
  pageSize?: number;
  pageAnchor?: number;
}): Promise<{ videos: VideoListItem[]; total: number; pageSize: number }> {
  const { level, order, author, page } = opts;
  const size = opts.pageSize ?? VIDEO_PAGESIZE;
  const anchor = opts.pageAnchor ?? VIDEO_PAGESIZE;
  const win = parseVideoTimeWindow(opts.time);
  const bv = parseVideo3bv(opts.bv);
  const nf = !!opts.nf;
  // 方向归一（2026-10-23）：非法/缺省回退该列默认方向
  const dir: VideoListDir = opts.dir ?? VIDEO_LIST_DEFAULT_DIR[order];
  const asc = dir === "asc";

  if (order === "id" && !win && bv === null && !nf) {
    // 默认排序（上传时间倒序）原路径：全部=video 表；指定级别=成绩表。
    // 2026-10-22（张老师要求）：id 倒序 → (create_time, id) 倒序——历史同步数据
    // id 序≠上传时间序（本地库 27.8 万处相邻逆序），id 充当时间序时「上传时间」列乱序。
    // 成绩表 create_time 与 video 全量一致（本地校验 0 差异）；索引已补
    // （video: (level,create_time) / video_scores_*: create_time），实测首屏 ~0.06s
    // 2026-10-23 张老师指令：待审录像放行进前台——过滤从 status=20 放宽为 <>0
    // （屏蔽仍挡）；级别路径顺带简化：video_scores_* 只有过审管线写入（review.ts），
    // 待审盘必无成绩表行，驱动 video (level, create_time) 过滤 status 后再 join
    // 成绩表已无必要，回归 video 单表直出 id
    // 同日二轮：includeBanned=true 时连屏蔽盘也放行（本人主页看自己的屏蔽录像，
    // 渲染层红 ✕ 标记）——仅此两路径放行，其余前台面仍一律滤屏蔽
    const noBanFilter = !!opts.includeBanned;
    let ids: number[] = [];
    let total = 0;
    // 方向（2026-10-23 升降序切换）：默认路径按 (create_time,id) 排，asc=正序（最早在前）
    const timeDir = asc ? "asc" : "desc";
    if (level === "all") {
      const where = {
        ...(noBanFilter ? {} : { status: { not: VIDEO_STATUS.BANNED } }),
        ...(author ? { user: BigInt(author) } : {}),
      };
      total = await prisma.video.count({ where });
      const rows = await prisma.video.findMany({
        where,
        select: { id: true },
        orderBy: [{ createTime: timeDir }, { id: timeDir }],
        skip: (page - 1) * size,
        take: size,
      });
      ids = rows.map((r) => N(r.id));
    } else {
      // 级别默认排序：原走成绩表（video_scores_* create_time 索引序）——10-23 起
      // 待审盘也要出列，成绩表无待审行，改 video (level, create_time) 复合索引反扫
      const conds = [
        `v.level = '${assertVideoLevel(level)}'`,
        ...(noBanFilter ? [] : [`v.status <> ${VIDEO_STATUS.BANNED}`]),
        ...(author ? [`v.user = ${BigInt(author)}`] : []),
      ].join(" AND ");
      const totalRows = await prisma.$queryRawUnsafe<{ c: bigint }[]>(
        `SELECT COUNT(*) AS c FROM video v WHERE ${conds}`
      );
      total = N(totalRows[0]?.c);
      const rows = await prisma.$queryRawUnsafe<{ id: bigint }[]>(
        `SELECT v.id AS id FROM video v WHERE ${conds} ORDER BY v.create_time ${timeDir.toUpperCase()}, v.id ${timeDir.toUpperCase()} LIMIT ${size} OFFSET ${(page - 1) * size}`
      );
      ids = rows.map((r) => N(r.id));
    }
    const videos = await getVideosByIds(ids);
    return { videos, total, pageSize: size };
  }

  // 其余排序 / 时间搜索 / 3BV 搜索 / NF 筛选：统一 join 查询（order=id 且带搜索时按上传时间排序）。
  // 方向（2026-10-23 升降序切换）：各排序键 ASC/DESC 双向；默认排序+搜索沿 (create_time,id)
  // 索引序双向。方向与列内并列无关（索引序扫描的并列键按 InnoDB (键,id) 物理序天然稳定）
  const idOrder = nf
    ? `vi.create_time ${asc ? "ASC" : "DESC"}, vi.id ${asc ? "ASC" : "DESC"}`
    : `v.create_time ${asc ? "ASC" : "DESC"}, v.id ${asc ? "ASC" : "DESC"}`;
  const D = asc ? "ASC" : "DESC";
  const orderBy =
    order === "time"
      ? `vi.real_time ${D}`
      : order === "3bv"
        ? `vi.board_3bv ${D}`
        : order === "3bvs"
          ? `(vi.board_3bv * 1000000 / vi.real_time) ${D}`
          : order === "ioe"
            ? `vm.ioe ${D}`
            : order === "stnb"
              ? `vm.stnb ${D}`
              : order === "comments"
                ? `vs.comments ${D}`
                : order === "clicks"
                  ? `vs.clicks ${D}`
                  : idOrder; // 默认排序 + 时间/3BV 搜索：上传时间序（create_time 索引序）
  const { joins, where, selectId } = videoListConds({ level, order, author, win, bv, nf });
  const [total, idRows] = await Promise.all([
    getVideoListJoinCount(level, order, author ?? 0, opts.time ?? "", bv ?? 0, nf),
    // 2026-10-26 修复：OFFSET 恒按页锚点 20（页码语义），take 才是本批行数（递增批量）——
    // 原 (page-1)*size 在递增批量下跳行（详见 pageAnchor 注）
    prisma.$queryRawUnsafe<{ id: bigint }[]>(
      `SELECT ${selectId} AS id ${joins} ${where} ORDER BY ${orderBy} LIMIT ${size} OFFSET ${(page - 1) * anchor}`
    ),
  ]);
  const videos = await getVideosByIds(idRows.map((r) => N(r.id)));
  return { videos, total, pageSize: size };
}

/**
 * 录像流（首页录像版块用）：按上传时间倒序游标翻页，语义与动态列表一致。
 * 与 getVideoList 的区别：① 游标而非页码（配合「加载更多」）；② 级别筛选按录像本身的级别过滤，
 * 始终「最新在前」（getVideoList 在指定级别下会切到成绩表排序，不适用首页「最新录像」）。
 * NF 筛选（2026-10-20 张老师要求）：nf=true 时只取 NF 录像（video_info.noflag=1）。
 * noflag 在 video_info（video 行不带），nf 路径改 raw SQL 单表扫 video_info——
 * 无 nf 索引下即全表扫过滤，实测 30 万行 count+首页页 ~0.3s，靠 60s count 缓存兜住。
 * 2026-10-22（张老师要求）：排序键 id DESC → (create_time, id) DESC——历史同步数据
 * id 序≠上传时间序（MSSQL 分组灌入，本地库 27.8 万处相邻逆序），id 充当时间序时
 * 「上传时间」列显示乱序。vi.create_time 与 v.create_time 全量一致（生产/本地校验 0 差异），
 * ORDER BY vi.create_time 吃 (noflag, create_time) 复合索引免 join 免 filesort。
 * 2026-10-22 张老师指令：屏蔽/待审录像不进前台——nf 路径 join video 滤 status=20
 * （单表免 join 优化作废；NF 全量 11.6 万行 join PK 等值查，实测 p1 仍 <0.1s）。
 * 2026-10-23：首页 SSR 已改走 getVideoFeedPage（发现流去重口径，见该函数注）；
 * 本函数仅剩 /api/video/more 游标分支（无调用方）引用，保持全量口径
 * （keyset 游标与配额去重不兼容，若未来启用需另行设计）。
 */
export async function getVideoFeed(opts: {
  level: VideoLevel | "all";
  cursor?: number;
  limit: number;
  nf?: boolean;
}): Promise<VideoListItem[]> {
  if (opts.nf) {
    const conds = [
      "v.status <> " + VIDEO_STATUS.BANNED,
      opts.level !== "all" ? `v.level = '${assertVideoLevel(opts.level)}'` : "",
      opts.cursor ? `vi.create_time < ${BigInt(opts.cursor)}` : "",
      "vi.noflag = 1",
    ]
      .filter(Boolean)
      .join(" AND ");
    // vi (noflag, create_time) 索引反扫驱动 + v PK 点查滤 status
    const rows = await prisma.$queryRawUnsafe<{ id: bigint }[]>(
      `SELECT vi.id FROM video_info vi JOIN video v ON v.id = vi.id WHERE ${conds} ORDER BY vi.create_time DESC, vi.id DESC LIMIT ${opts.limit}`
    );
    return getVideosByIds(rows.map((r) => N(r.id)));
  }
  const rows = await prisma.video.findMany({
    where: {
      // 2026-10-23 张老师指令：待审放行进前台（屏蔽仍挡），与 getVideoList 全路径同口径
      status: { not: VIDEO_STATUS.BANNED },
      ...(opts.level !== "all" ? { level: opts.level } : {}),
      // 游标：取 create_time 早于 cursor 的更早录像（动态 getNews 同语义；
      // (create_time, id) 双键稳定序，翻页无重复无遗漏）
      ...(opts.cursor ? { createTime: { lt: BigInt(opts.cursor) } } : {}),
    },
    select: { id: true },
    orderBy: [{ createTime: "desc" }, { id: "desc" }],
    take: opts.limit,
  });
  return getVideosByIds(rows.map((r) => N(r.id)));
}

/** 录像流页码模式（2026-10-14 四轮，首页录像版块翻页条）：上传时间倒序第 page 页起 limit 条。
 *  页锚点按 base（=调用方传入的页大小）计；skip 恒按 base 锚点，take 才是本批行数。
 *  NF 筛选（2026-10-20）：nf=true 走 video_info 单表 noflag 过滤（同 getVideoFeed nf 路径）。
 *  2026-10-22：排序键 id DESC → (create_time, id) DESC（真上传时间序，见 getVideoFeed 注）；
 *  同日张老师指令：屏蔽/待审不进前台（nf 路径 join video 滤 status=20）。
 *  2026-10-23（张老师定）防刷屏去重：发现流按 (用户, 级别) 分区配额——每人每级别最多露
 *  最新 FEED_USER_LEVEL_QUOTA 盘；纪录盘（user_scores(_nf) 12 个 *_video 指针 = 当前
 *  个人最好成绩）不占配额、永不参与淘汰（不进 ROW_NUMBER 计数，UNION ALL 直通）。
 *  仅首页发现流生效；/video 列表（getVideoList）、个人页、动态流保持全量口径。
 *  性能：全量窗口函数（30.9 万行排序物化）裸查 ~百 ms 级，按铁律 unstable_cache
 *  60s 兜底（[level,nf,page,base,limit] 键空间），首页第一页进 scripts/preheat.sh；
 *  冷页偶发一次重建（stale-while-revalidate 不阻塞请求）。 */

/** 纪录盘 id 集合子查询，两路同源（2026-11-25 张老师定）：
 *  ① 已审：user_scores / user_scores_nf 各 6 个 *_video 指针列（beg/int/exp ×
 *     time/3bvs），指向即「当前有效个人最好成绩」——审核管线自动维护（破纪录换
 *     指针、屏蔽撤纪录清指针），无需独立清理任务。
 *  ② 待审：video.record_pending=1（上传时按「若立即过审会刷新上述指针」判定落标），
 *     让未审核的破纪录盘同样不占 (用户,级别) 配额；过审后 status≠10 本路自动退出，
 *     无缝交给 ① 接管，屏蔽行 status=0 两路都不进。 */
/** pb 集合 BODY（两处消费：fetchFeedDedupIdsImpl 原样 NOT IN/IN；
 *  fetchFeedDedupCountImpl 用 WITH pb AS (...) 复用，pb 只物化一次）。
 *  ⚠️ 改动 BODY 必须同步核查两处消费点的语义（2026-10-23 遗产：原 PB_VIDEO_IDS_SQL）。 */
const PB_VIDEO_IDS_BODY_SQL = `
  SELECT beg_time_video AS id FROM user_scores WHERE beg_time_video IS NOT NULL
  UNION SELECT beg_3bvs_video FROM user_scores WHERE beg_3bvs_video IS NOT NULL
  UNION SELECT int_time_video FROM user_scores WHERE int_time_video IS NOT NULL
  UNION SELECT int_3bvs_video FROM user_scores WHERE int_3bvs_video IS NOT NULL
  UNION SELECT exp_time_video FROM user_scores WHERE exp_time_video IS NOT NULL
  UNION SELECT exp_3bvs_video FROM user_scores WHERE exp_3bvs_video IS NOT NULL
  UNION SELECT beg_time_video FROM user_scores_nf WHERE beg_time_video IS NOT NULL
  UNION SELECT beg_3bvs_video FROM user_scores_nf WHERE beg_3bvs_video IS NOT NULL
  UNION SELECT int_time_video FROM user_scores_nf WHERE int_time_video IS NOT NULL
  UNION SELECT int_3bvs_video FROM user_scores_nf WHERE int_3bvs_video IS NOT NULL
  UNION SELECT exp_time_video FROM user_scores_nf WHERE exp_time_video IS NOT NULL
  UNION SELECT exp_3bvs_video FROM user_scores_nf WHERE exp_3bvs_video IS NOT NULL
  UNION SELECT id FROM video WHERE status = ${VIDEO_STATUS.NORMAL} AND record_pending = 1`;

const PB_VIDEO_IDS_SQL = `SELECT id FROM (${PB_VIDEO_IDS_BODY_SQL}) pb`;

/** 录像行有效评定高级时间的 SQL 表达（与 assess.promotedExpTime 严格同语义，2026-10-28
 *  张老师定：上传后军衔变化的录像按新军衔显示——高级盘且本盘成绩严格更优（或快照为 0）
 *  时取本盘 real_time，否则维持快照）。阶段筛选必须与行内军衔徽章同一口径，否则
 *  会出现「士兵档里挂着少尉徽章」的错位（dev 实测 345091：快照 72090 → 士兵档，
 *  徽章按本盘 69340 评少尉）。仅阶段筛选路径 join video_info 后可用。 */
const VIDEO_PROMOTED_EXP_SQL =
  "CASE WHEN v.level = 'exp' AND vi.real_time > 0 AND (v.exp_time = 0 OR vi.real_time < v.exp_time) " +
  "THEN vi.real_time ELSE v.exp_time END";

/** 首页录像阶段筛选 SQL 片段（2026-10-29 张老师定，配额分支与纪录盘保位分支共用）。
 *  按上式有效评定时间分档，与 newsStageFilter 同档界（见 lib/stage.ts）：
 *  将帅 0<t<50s / 校尉 50~70s / 士兵 t≥70s ∪ t=0（预备役归士兵）/ 
 *  神界 ranked=1 且 0<t<60s（雷帝~雷仙）/ 人界=其余。数字为 lib/stage 自有常量，非外部输入。
 *  ⚠️ 仅在已 JOIN video_info（vi 别名）的路径使用（stage≠"" 或 nf 时由调用方保证）。 */
function videoStageCond(stage: FeedStage): string {
  const t = VIDEO_PROMOTED_EXP_SQL;
  switch (stage) {
    case "gen":
      return ` AND ${t} > 0 AND ${t} < ${STAGE_EXP.GENERAL_MAX}`;
    case "col":
      return ` AND ${t} >= ${STAGE_EXP.GENERAL_MAX} AND ${t} < ${STAGE_EXP.FIELD_MAX}`;
    case "sol":
      return ` AND (${t} = 0 OR ${t} >= ${STAGE_EXP.FIELD_MAX})`;
    case "god":
      return ` AND v.ranked = 1 AND ${t} > 0 AND ${t} < ${STAGE_EXP.GOD_MAX}`;
    case "man":
      return ` AND NOT (v.ranked = 1 AND ${t} > 0 AND ${t} < ${STAGE_EXP.GOD_MAX})`;
    default:
      return "";
  }
}

/** 首页发现流窗口（2026-11-28 A 方案起，2026-12-15 三修·张老师终版口径：**时间过滤，
 *  只显示最近 7 天**，不再使用固定条数）。
 *  演进史：原实现每 80s 为取首页 18 条全表排序（34 万行 1.8s+，高峰 8~12s）→ 11-28 改
 *  「先截窗口再去重」（最近 M 行，正确性地基：窗口内某行的 rn 只取决于比它更新的同组
 *  行，故窗口内去重 ≡ 全量去重 ∩ 窗口）→ 12-15 P0 计数侧同步窗口化（quota 物化层退役，
 *  慢日志 72% 火力归零）→ 二次拍板「明确只取最新 1000 条永不扫全表」→ 终版弃固定条数
 *  改 **7 天时间窗口**：天然有界（生产 ≈3 次上传/分 → 7 天 ~3 万行），走 create_time
 *  索引范围扫，无哨兵/无回落/无封顶——窗口就是完整范围，翻过 7 天边界即到底
 *  （完整的去 /video 看）。 */
const FEED_WINDOW_SECONDS = 7 * 86400;

const fetchFeedDedupIdsImpl = async (
  level: VideoLevel | "all",
  nf: boolean,
  stage: FeedStage,
  page: number,
  base: number,
  limit: number,
  /** 登录态实时盐（2026-11-09）：仅作 unstable_cache 键成分，SQL 逻辑不使用 */
  salt = ""
): Promise<number[]> => {
  void salt;
  const lvCond = level !== "all" ? ` AND v.level = '${assertVideoLevel(level)}'` : "";
  // 阶段筛选需要 vi.real_time 算有效评定时间；nf 需要 vi.noflag——两者都 JOIN video_info
  // （vi.create_time 与 v.create_time 全量一致，排序仍用 v），其余路径保持原单表形态（2026-10-29）
  const needsVi = nf || stage !== "";
  const viJoin = needsVi ? ` JOIN video_info vi ON vi.id = v.id${nf ? " AND vi.noflag = 1" : ""}` : "";
  const stCond = stage !== "" ? videoStageCond(stage) : "";
  const quota = FEED_USER_LEVEL_QUOTA;
  const offset = (page - 1) * base;
  // 子查询别名仍为 v —— viJoin / lvCond / stCond / 纪录盘子查询一字不改；
  // 时间窗口走 video(create_time) 索引范围扫（≈3 万行/7 天），无 LIMIT 哨兵——
  // 窗口=完整范围，产出不足一页即真末页
  const fromVideo = `(SELECT * FROM video WHERE create_time >= UNIX_TIMESTAMP() - ${FEED_WINDOW_SECONDS} ORDER BY create_time DESC, id DESC) v`;
  const rows = await prisma.$queryRawUnsafe<{ id: bigint }[]>(`
    SELECT f.id FROM (
      SELECT q.id, q.create_time FROM (
        SELECT v.id AS id, v.create_time AS create_time,
               ROW_NUMBER() OVER (PARTITION BY v.user, v.level ORDER BY v.create_time DESC, v.id DESC) AS rn
        FROM ${fromVideo}${viJoin}
        WHERE v.status <> ${VIDEO_STATUS.BANNED}${lvCond}${stCond} AND v.id NOT IN (${PB_VIDEO_IDS_SQL})
      ) q WHERE q.rn <= ${quota}
      UNION ALL
      SELECT v.id, v.create_time FROM ${fromVideo}${viJoin}
      WHERE v.status <> ${VIDEO_STATUS.BANNED}${lvCond}${stCond} AND v.id IN (${PB_VIDEO_IDS_SQL})
    ) f
    ORDER BY f.create_time DESC, f.id DESC
    LIMIT ${limit} OFFSET ${offset}
  `);
  return rows.map((r) => N(r.id));
};
// 2026-11-09 登录态实时化：salt 进键（访客 "" = 原键空间）；2026-11-25 纪录盘集合
// 并入待审 record_pending（SQL 口径变更），键升 v5 避免部署后命中旧缓存结果
// v7：2026-12-15 三修——窗口改 7 天时间过滤（终版口径），结果集口径变，换键防旧缓存
const fetchFeedDedupIds = singleFlight(
  unstable_cache(fetchFeedDedupIdsImpl, ["feed-dedup-v7"], {
    revalidate: REVALIDATE_HOME_CACHE,
    // 审核联动（2026-11-09）：一键过/屏蔽后审核收口 revalidateTag("home-video-feed")
    // 即时打脏 + kick 预热重建，不等 300s TTL（屏蔽录像最长 5 分钟仍挂首页的根因）
    tags: ["home-video-feed"],
  })
);

/** 首页发现流去重总数——**7 天时间窗口计数**（2026-12-15 三修·张老师终版口径）。
 *  演进史：旧口径全量聚合（40 万行 GROUP BY ×6 组合）曾走 video_feed_quota 物化层，
 *  每次上传把 6 行全标脏 → 后台刷新器逐组合重算（单条 1~2.4s），慢日志实证占当日全部
 *  慢 SQL 的 72%，全站动态页被波次顶到秒级 → P0 退役物化层改窗口计数 → 二次拍板
 *  「明确只取最新 1000 条」→ 终版弃固定条数改 **7 天时间过滤**（与取行 fetchFeedDedupIds
 *  同一窗口身份，天然有界无封顶语义）：video(create_time) 索引范围扫 ≈3 万行/7 天，
 *  聚合毫秒级~几十 ms。 */
const fetchFeedCountWindowImpl = async (
  level: VideoLevel | "all",
  nf: boolean,
  stage: FeedStage,
  /** 登录态实时盐：仅作 unstable_cache 键成分，SQL 逻辑不使用 */
  salt = ""
): Promise<number> => {
  void salt;
  const lvCond = level !== "all" ? ` AND v.level = '${assertVideoLevel(level)}'` : "";
  // 与 fetchFeedDedupIdsImpl 完全同款 join/条件口径（保证行集与计数一致）
  const needsVi = nf || stage !== "";
  const viJoin = needsVi ? ` JOIN video_info vi ON vi.id = v.id${nf ? " AND vi.noflag = 1" : ""}` : "";
  const stCond = stage !== "" ? videoStageCond(stage) : "";
  const rows = await prisma.$queryRawUnsafe<{ c: bigint }[]>(`
    WITH pb AS (${PB_VIDEO_IDS_BODY_SQL}),
    vids AS (
      SELECT v.id, v.user, v.level FROM
        (SELECT * FROM video WHERE create_time >= UNIX_TIMESTAMP() - ${FEED_WINDOW_SECONDS}) v${viJoin}
      WHERE v.status <> ${VIDEO_STATUS.BANNED}${lvCond}${stCond}
    )
    SELECT COALESCE((SELECT SUM(LEAST(t.cnt - t.pb_cnt, ${FEED_USER_LEVEL_QUOTA}) + t.pb_cnt) FROM (
      SELECT m.user, m.level, COUNT(*) AS cnt, SUM(m.id IN (SELECT id FROM pb)) AS pb_cnt
      FROM vids m GROUP BY m.user, m.level
    ) t), 0) AS c
  `);
  return N(rows[0]?.c);
};

// v9：2026-12-15 三修——窗口改 7 天时间过滤（终版口径），键升版防命中旧缓存形态
const fetchFeedCountWindow = singleFlight(
  unstable_cache(fetchFeedCountWindowImpl, ["feed-count-window-v9"], {
    revalidate: REVALIDATE_HOME_CACHE,
    tags: ["home-video-feed"], // 审核收口即时打脏（同 fetchFeedDedupIds）
  })
);

/** 首页「最新录像」发现流总数（去重口径，2026-10-23）——
 *  仅首页 SSR 与 /api/video/more 的 feedPage 分支使用；/video 列表仍用 getVideoCount 全量口径。
 *  2026-12-15 三修（终版）：**7 天时间窗口计数**，永不扫全表——首页发现流本就不需要
 *  完整，完整的去 /video 看（张老师定）。
 *  salt（2026-11-09 登录态实时盐，服务端取，不信客户端参数）：登录态随水位即时重建。 */
export async function getVideoFeedCount(
  opts: {
    level?: VideoLevel | "all";
    nf?: boolean;
    stage?: FeedStage;
    salt?: string;
    /** 「关注」筛选（2026-11-18）：只数关注目标们的录像（全量不去重口径） */
    followeeOf?: number;
  } = {}
): Promise<number> {
  if (opts.followeeOf) {
    return fetchFeedFolloweeCount(opts.followeeOf, opts.nf === true);
  }
  const level = opts.level ?? "all";
  const nf = opts.nf === true;
  const stage = opts.stage ?? "";
  const salt = opts.salt ?? "";
  return fetchFeedCountWindow(level, nf, stage, salt);
}

/** 「关注」录像流（2026-11-18 张老师需求）：关注目标们的全部录像，上传时间倒序，
 *  **全量不去重**（明确不去重，无发现流配额）。直查 video 表走 (create_time,id) 序；
 *  nf 时 JOIN video_info 滤 noflag。keyset 锚点口径同 getVideoList 页码（offset 分页）。
 *  每请求直查不走 unstable_cache（键空间=观看者×页码无界；关注列表查询有索引兜底，
 *  行装配复用 getVideosByIds 的 60s per-id 缓存链）。 */
export async function getVideoFeedFolloweePage(opts: {
  followeeOf: number;
  page: number;
  base: number;
  limit: number;
  nf?: boolean;
}): Promise<VideoListItem[]> {
  const ids = await fetchFeedFolloweeIds(opts.followeeOf, opts.nf === true, opts.page, opts.base, opts.limit);
  return getVideosByIds(ids);
}

/** 「关注」录像流计数（与 fetchFeedFolloweeIds 严格同口径）。
 *  nf 用 raw join video_info（schema 无 relation，Prisma where 表达不了跨表过滤） */
async function fetchFeedFolloweeCount(followeeOf: number, nf: boolean): Promise<number> {
  const followeeIds = (
    await prisma.userFollow.findMany({ where: { follower: BigInt(followeeOf) }, select: { followee: true } })
  ).map((r) => N(r.followee));
  if (!followeeIds.length) return 0;
  if (nf) {
    const rows = await prisma.$queryRawUnsafe<{ c: bigint }[]>(
      `SELECT COUNT(*) AS c FROM video v JOIN video_info vi ON vi.id = v.id` +
        ` WHERE v.status <> ${VIDEO_STATUS.BANNED} AND vi.noflag = 1 AND v.user IN (${followeeIds.map(Number).join(",")})`
    );
    return N(rows[0]?.c);
  }
  return prisma.video.count({
    where: { status: { not: VIDEO_STATUS.BANNED }, user: { in: followeeIds.map(BigInt) } },
  });
}

async function fetchFeedFolloweeIds(
  followeeOf: number,
  nf: boolean,
  page: number,
  base: number,
  limit: number
): Promise<number[]> {
  const followeeIds = (
    await prisma.userFollow.findMany({ where: { follower: BigInt(followeeOf) }, select: { followee: true } })
  ).map((r) => N(r.followee));
  if (!followeeIds.length) return [];
  if (nf) {
    const rows = await prisma.$queryRawUnsafe<{ id: bigint }[]>(
      `SELECT v.id AS id FROM video v JOIN video_info vi ON vi.id = v.id` +
        ` WHERE v.status <> ${VIDEO_STATUS.BANNED} AND vi.noflag = 1 AND v.user IN (${followeeIds.map(Number).join(",")})` +
        ` ORDER BY v.create_time DESC, v.id DESC LIMIT ${limit} OFFSET ${(page - 1) * base}`
    );
    return rows.map((r) => N(r.id));
  }
  const rows = await prisma.video.findMany({
    where: {
      status: { not: VIDEO_STATUS.BANNED },
      user: { in: followeeIds.map(BigInt) },
    },
    select: { id: true },
    orderBy: [{ createTime: "desc" }, { id: "desc" }],
    skip: (page - 1) * base,
    take: limit,
  });
  return rows.map((r) => N(r.id));
}

export async function getVideoFeedPage(opts: {
  level: VideoLevel | "all";
  page: number;
  base: number;
  limit: number;
  nf?: boolean;
  /** 首页阶段筛选（2026-10-29）：按录像行内快照 exp_time/ranked 分档 */
  stage?: FeedStage;
  /** 登录态实时盐（2026-11-09，仅首页 feedPage=1 与 SSR 同源时由调用方传入） */
  salt?: string;
}): Promise<VideoListItem[]> {
  const ids = await fetchFeedDedupIds(
    opts.level,
    opts.nf === true,
    opts.stage ?? "",
    opts.page,
    opts.base,
    opts.limit,
    opts.salt ?? ""
  );
  return getVideosByIds(ids);
}

/** 首页发现流第 1 页 / 总数（2026-10-23 去重口径）：page.tsx 与预热注册共用的零参形态，
 *  首页参数（base/limit/level）只在这里写一份。salt（2026-11-09 登录态实时盐）：
 *  访客 "" 键与预热同键；登录态换键阻塞重建一次，实时 */
export function getHomeVideoFeedPage(salt = ""): Promise<VideoListItem[]> {
  return getVideoFeedPage({ level: "all", page: 1, base: HOME_VIDEO_NUMBER, limit: HOME_VIDEO_NUMBER, salt });
}
export function getHomeVideoFeedCount(salt = ""): Promise<number> {
  return getVideoFeedCount({ level: "all", salt });
}
registerPreheat("video-feed-page1", REVALIDATE_HOME_CACHE, () => getHomeVideoFeedPage());
// 2026-12-15 P0：quota 物化层退役，预热只重建窗口计数缓存（毫秒级 fetcher）
registerPreheat("video-feed-count", REVALIDATE_HOME_CACHE, () => getHomeVideoFeedCount());

/** 录像总数（「加载更多」括号内剩余条数口径，过滤条件与 getVideoFeed 严格一致）
 *  2026-10-15 性能审计：键空间仅 all/beg/int/exp 四档，缓存 60s（video 30 万行 count 走主键扫描）
 *  2026-10-20 NF 筛选：键空间扩 nf 维度（v2）——nf 路径 join video_info 全表扫过滤，
 *  实测 ~0.3s，必须走缓存（与铁律「热点统计查询必须挂 unstable_cache」一致）
 *  2026-10-22 v3：屏蔽/待审不进前台（张老师指令）——nf 路径加 v.status=20
 *  （join video 滤；原 vi 单表 SQL 形态已变），非 nf 路径 count 加 status 条件，
 *  旧缓存计数含 1285 部屏蔽行，必须失效重来；
 *  2026-10-23 v4：待审放行进前台——过滤放宽 v.status<>0，旧缓存计数不含待审行，失效 */
const fetchVideoCount = unstable_cache(
  async (opts: { level?: VideoLevel | "all"; nf?: boolean; salt?: string } = {}) => {
    void opts.salt; // 登录态实时盐：仅作键成分（见 unstable_cache 包装处），SQL 逻辑不使用
    if (opts.nf) {
      const rows = await prisma.$queryRawUnsafe<{ c: bigint }[]>(
        `SELECT COUNT(*) AS c FROM video v JOIN video_info vi ON vi.id = v.id WHERE v.status <> ${VIDEO_STATUS.BANNED}${
          opts.level && opts.level !== "all" ? ` AND v.level = '${assertVideoLevel(opts.level)}'` : ""
        } AND vi.noflag = 1`
      );
      return N(rows[0]?.c);
    }
    return prisma.video.count({
      where: {
        status: { not: VIDEO_STATUS.BANNED },
        ...(opts.level && opts.level !== "all" ? { level: opts.level } : {}),
      },
    });
  },
  ["video-count-v5"],
  { revalidate: REVALIDATE_HOME_CACHE, tags: ["home-video-feed"] } // 屏蔽改变总数，审核收口即时打脏
);

export async function getVideoCount(opts: { level?: VideoLevel | "all"; nf?: boolean; salt?: string } = {}): Promise<number> {
  return fetchVideoCount(opts);
}

const HOT_VIDEO_WINDOW_SECONDS = 30 * 24 * 3600;
const HOT_VIDEO_COMMENT_WEIGHT = 20;
/** 时间衰减重力（2026-10-28 张老师先拍 1.5、同日改定 1.2 温和档，HN 式；
 *  同日再令分母改按发布天数+1——当天记 1 天，30 天仅缩水约 56 倍，取代原小时口径） */
const HOT_VIDEO_GRAVITY = 1.2;
/** STNB 质量系数（2026-10-28 张老师需求：成绩好的相对得分更高，但不剥夺低成绩上榜可能）：
 *  系数 = clamp(√(STNB/100), 0.7, 1.4)——STNB=100 恰为 1（中性），√ 压平重尾；
 *  触顶 +40%（STNB≥196）、触底 −30%（STNB≤49），点击/评论仍是主导。
 *  无指标行或 STNB≤0 按 100 计（不奖不罚），兼容无重放指标的录像。 */
const HOT_VIDEO_STNB_REF = 100;
const HOT_VIDEO_QUALITY_MIN = 0.7;
const HOT_VIDEO_QUALITY_MAX = 1.4;

/**
 * 热门录像（现仅首页右栏使用）：近 30 天上传，按点击与他人有效评论综合排序，
 * 乘 STNB 质量系数，并按发布时长做重力衰减。
 * 热度 = (点击量 + 有效评论数 × 20) × clamp(√(STNB/100), 0.7, 1.4) / (发布天数 + 1)^1.2；
 * 评论只计 NORMAL，且 c.user <> v.user，排除作者自评（包括在自己录像下回复他人）对热度的影响。
 * 屏蔽录像仍不进前台。30 天窗口保留作**渐进扫描外边界**（2026-12-15 张老师拍板：候选
 * 从最新 1000 行起步、凑不满再每次追加 1000，取够为止，永不一次扫全候选集）；衰减到
 * 第 30 天时热度已缩水约 56 倍，出窗不再产生名次跳变。
 */
/** 热门录像窗口渐进扫描步长（2026-12-15 张老师拍板）：不再对 30 天全候选集（≈13 万行
 *  JOIN + 每行评论数相关子查询）排序，从最新 1000 行开始，窗口内凑不满 limit 再每次
 *  往前追加 1000 行整体重评，取够为止（或 30 天候选耗尽）。排序含时间重力衰减、
 *  越新越占优——从最新往旧扫天然对齐榜单语义；30 天 cutoff 保留作扫描外边界。 */
const HOT_SCAN_STEP = 1000;

async function getHotVideosImpl(limit = 10): Promise<VideoListItem[]> {
  const cutoff = BigInt(Math.floor(Date.now() / 1000) - HOT_VIDEO_WINDOW_SECONDS);
  const safeLimit = Math.max(1, Math.floor(limit));
  // 值走 Prisma.sql 参数化片段；结构位（ORDER BY / LIMIT 数字）用 Prisma.raw 内部常量拼接
  const conds = Prisma.sql`v.status <> ${VIDEO_STATUS.BANNED} AND v.create_time >= ${cutoff}`;
  const orderSql = Prisma.raw("v.create_time DESC, v.id DESC");
  let ids: number[] = [];
  for (let win = HOT_SCAN_STEP; ; win += HOT_SCAN_STEP) {
    const rows = await prisma.$queryRaw<{ id: bigint; scanned: bigint }[]>`
      WITH hot_candidates AS (
        SELECT v.id, v.create_time, vs.clicks,
          COALESCE(NULLIF(m.stnb, 0), ${HOT_VIDEO_STNB_REF}) AS stnb,
          (SELECT COUNT(*) FROM comment c
           WHERE c.video = v.id AND c.status = ${COMMENT_STATUS.NORMAL} AND c.user <> v.user
          ) AS external_comments
        FROM (SELECT * FROM video v WHERE ${conds} ORDER BY ${orderSql} LIMIT ${Prisma.raw(String(win))}) v
        JOIN video_stat vs ON vs.id = v.id
        LEFT JOIN video_metrics m ON m.id = v.id
      )
      SELECT id,
        (SELECT COUNT(*) FROM (
          SELECT id FROM video v WHERE ${conds} ORDER BY ${orderSql} LIMIT ${Prisma.raw(String(win))}
        ) z) AS scanned
      FROM hot_candidates
      ORDER BY (clicks + external_comments * ${HOT_VIDEO_COMMENT_WEIGHT})
        * LEAST(GREATEST(SQRT(stnb / ${HOT_VIDEO_STNB_REF}), ${HOT_VIDEO_QUALITY_MIN}), ${HOT_VIDEO_QUALITY_MAX})
        / POW((UNIX_TIMESTAMP() - create_time) / 86400 + 1, ${HOT_VIDEO_GRAVITY}) DESC,
        id DESC
      LIMIT ${Prisma.raw(String(safeLimit))}`;
    ids = rows.map((r) => N(r.id));
    if (rows.length >= safeLimit) break; // 窗口内已凑够
    // 窗口内不足且 30 天候选已耗尽（scanned < win）→ 全候选已评，就这些
    if (N(rows[0]?.scanned) < win) break;
    // 否则往前追加 1000 行整体重评（下一轮循环）
  }
  return getVideosByIds(ids);
}

// 2026-10-28 v10：衰减分母改按发布天数+1（张老师指令），升键作废旧缓存
// 2026-11-03 首页缓存永续化：60→REVALIDATE_HOME_CACHE
// v11：2026-12-15 渐进扫描（张老师拍板）——候选集从 30 天全量改最新 1000 行起步
// v12：2026-12-17 审核收口「先算后换」挂 tag "home-boards"（新过审录像进候选池须随收口
//  换新；原无 tag revalidateTag 摸不到）——挂 tag 不改行集，但升键让部署后首审即可命中
//  带 tag 的新条目（旧条目元数据无此 tag，标脏摸不到，最长 5 分钟不换新）
const fetchHotVideos = singleFlight(unstable_cache(getHotVideosImpl, ["hot-videos-v12"], { revalidate: REVALIDATE_HOME_CACHE, tags: ["home-boards"] }));

/** 席位数默认值即 config.HOME_HOT_VIDEO_NUMBER（page 与预热零参调用天然同参） */
export async function getHotVideos(limit = HOME_HOT_VIDEO_NUMBER): Promise<VideoListItem[]> {
  return fetchHotVideos(limit);
}
registerPreheat("hot-videos", REVALIDATE_HOME_CACHE, () => getHotVideos());

// ---------- 首页「稀有地图」板块（2026-12-11 张老师定，dev 先行） ----------
//
// 收集所在级别 3BV 出现概率 < 0.01% 的录像（概率数据同个人主页 BV 收集墙，
// 稀有值集合与稀有倍数见 lib/bbv-probability.ts）。不限上传时间，但**永不扫全表**
// （2026-12-15 张老师拍板）：从最新 1000 行开始找稀有候选，凑不满 5 条每次往前追加
// 1000 行，取够为止；缓存 1 小时 + 审核收口即时打脏（同热门录像形态）。
// 稀有度 = 稀有倍数（0.01% ÷ 出现概率）× STNB 质量系数 ÷ (发布天数 + 1)^1.2
// ——与热门录像同构：热门的「点击 + 评论×20」项换成稀有倍数，质量系数与时间重力衰减
// 原样复用（越稀有、越新、成绩越好越占优）。
// 低于级别 3BV 下限的运气盘（初 1 / 中 29 以下 / 高 99 以下）恰是最稀有的地图，照常纳入
// ——本板块衡量地图稀有度，不涉及成绩登记。屏蔽录像不进前台。改口径必须升 rare-videos 缓存键。
const HOME_RARE_VIDEO_NUMBER = 5;

/** 稀有地图窗口渐进扫描步长（2026-12-15 张老师拍板）：不再全表扫稀有值集（候选全集
 *  仅数千条但驱动侧要过滤整张 video），从最新 1000 行开始，稀有候选凑不满 5 条再每次
 *  往前追加 1000 行，取够为止（或全表耗尽——候选全集仅数千条，正常 1~2 轮收敛）。 */
const RARE_SCAN_STEP = 1000;

async function getRareVideosImpl(): Promise<VideoListItem[]> {
  // 各级别「level + 稀有 3BV 值 IN 列表」条件（值来自站内常量表，非用户输入，全程参数化）
  const condParts: Prisma.Sql[] = [];
  for (const level of VIDEO_LEVELS) {
    const vals = bbvRareValues(level);
    if (vals.length) {
      condParts.push(Prisma.sql`(v.level = ${level} AND vi.board_3bv IN (${Prisma.join(vals)}))`);
    }
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const orderSql = Prisma.raw("v.create_time DESC, v.id DESC");
  const rareCond = Prisma.join(condParts, " OR ");
  // 屏蔽录像不进前台（原口径保留）：窗口子查询与 scanned 判定共用「非屏蔽」行集，同构
  const notBanned = Prisma.sql`v.status <> ${VIDEO_STATUS.BANNED}`;
  const scored: { id: number; score: number }[] = [];
  // 渐进窗口每轮 LIMIT win 完整包含上一轮的行，重叠部分会重复计分——同 id 同分排序后
  // 相邻，slice 后带着重复 id 出结果，getVideosByIds 按传入列表逐个出行不去重（首页
  // 「稀有地图」同盘成对重复判例）。已计分的 id 一律跳过。
  const seenIds = new Set<number>();
  for (let win = RARE_SCAN_STEP; ; win += RARE_SCAN_STEP) {
    const winSql = Prisma.raw(String(win));
    const rows = await prisma.$queryRaw<
      { id: bigint; level: string; b3bv: number | bigint; stnb: number | null; ct: number | bigint; scanned: bigint }[]
    >`
      SELECT v.id, v.level, vi.board_3bv AS b3bv,
        COALESCE(NULLIF(m.stnb, 0), ${HOT_VIDEO_STNB_REF}) AS stnb,
        v.create_time AS ct,
        (SELECT COUNT(*) FROM (
          SELECT id FROM video v WHERE ${notBanned} ORDER BY ${orderSql} LIMIT ${winSql}
        ) z) AS scanned
      FROM (SELECT * FROM video v WHERE ${notBanned} ORDER BY ${orderSql} LIMIT ${winSql}) v
      JOIN video_info vi ON vi.id = v.id
      LEFT JOIN video_metrics m ON m.id = v.id
      WHERE (${rareCond})`;
    for (const r of rows) {
      const id = N(r.id);
      if (seenIds.has(id)) continue;
      seenIds.add(id);
      const rarity = bbvRarity(r.level as VideoLevel, N(r.b3bv));
      if (rarity == null) continue;
      const quality = Math.min(
        Math.max(Math.sqrt(N(r.stnb) / HOT_VIDEO_STNB_REF), HOT_VIDEO_QUALITY_MIN),
        HOT_VIDEO_QUALITY_MAX
      );
      const days = (nowSec - N(r.ct)) / 86400 + 1;
      scored.push({ id, score: (rarity * quality) / Math.pow(days, HOT_VIDEO_GRAVITY) });
    }
    if (scored.length >= HOME_RARE_VIDEO_NUMBER) break; // 窗口内已凑够
    // 窗口内不足且全表已耗尽（scanned < win）→ 候选全集已扫，就这些；
    // 主查询空行（rows.length=0，窗口内无稀有候选）时单独跑一次轻量判定避免无限翻倍
    if (rows.length) {
      if (N(rows[0].scanned) < win) break;
    } else {
      const z = await prisma.$queryRaw<{ scanned: bigint }[]>`
        SELECT COUNT(*) AS scanned FROM (
          SELECT id FROM video v WHERE ${notBanned} ORDER BY ${orderSql} LIMIT ${winSql}
        ) s`;
      if (N(z[0]?.scanned) < win) break;
    }
  }
  scored.sort((a, b) => b.score - a.score || b.id - a.id);
  return getVideosByIds(scored.slice(0, HOME_RARE_VIDEO_NUMBER).map((s) => s.id));
}

// 2026-12-12 v2（张老师「值集回查加索引」实测后的降载）：生产 EXPLAIN 实证稀有值
// 并集覆盖 board_3bv 值域 237/254，改走 video_info_board_3bv_real_time_idx 驱动
// 反而 cost 384478 > 原 193858（覆盖索引范围扫 37.6 万行），video 侧 FORCE INDEX
// 亦 232343 > 原值——「加索引」无收益，故改降频：5 分钟 → 1 小时，并随审核收口
// tag "home-news" 即时打脏（形态同 BV 收集 3600s + tags）。预热 TTL 同步 3600。
// v3：2026-12-15 渐进扫描（张老师拍板）——全表扫稀有值集改最新 1000 行起步、
// 取够为止（RARE_SCAN_STEP），结果集口径变，换键防旧缓存。
const fetchRareVideos = singleFlight(
  unstable_cache(
    () => readMetric<VideoListItem[]>("rare-videos", getRareVideosImpl, 3600),
    ["rare-videos-v3"],
    { revalidate: 3600, tags: ["home-news"] }
  )
);

/** 首页右栏「稀有地图」：席位数收敛在 getRareVideosImpl（与预热注册天然同参） */
export async function getRareVideos(): Promise<VideoListItem[]> {
  return fetchRareVideos();
}
registerPreheat("rare-videos", 3600, async () => {
  await refreshStaleMetrics("rare-videos");
  return getRareVideos();
});

// （2026-10-20 张老师要求 /video 列表改通栏、右栏「统计」板块下线——
//  getVideoBoxStats 与 VideoBoxStats 接口已随板块一并删除，无调用方）

/** 某用户今日新增录像（按级别 + 合计）；口径与首页「上传录像」增量一致：status<>0（屏蔽除外，
 * 2026-10-23 待审放行——但待审尚无 review_time，天然不落「今日审核」窗口，条件合并后语义不变）
 * 且 review_time 落在今日 */
export async function getUserTodayVideos(
  userId: number
): Promise<{ beg: number; int: number; exp: number; total: number }> {
  const now = new Date();
  const dayStart = BigInt(Math.floor(new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() / 1000));
  // 单用户走 (user, level) 索引；一次 GROUP BY 取三段
  const rows = await prisma.video.groupBy({
    by: ["level"],
    where: { user: BigInt(userId), status: { not: VIDEO_STATUS.BANNED }, reviewTime: { gte: dayStart } },
    _count: { _all: true },
  });
  const m = new Map(rows.map((r) => [r.level, r._count._all]));
  const beg = m.get("beg") ?? 0;
  const int = m.get("int") ?? 0;
  const exp = m.get("exp") ?? 0;
  return { beg, int, exp, total: beg + int + exp };
}

/**
 * 某用户「发表文章」（论坛主题）与「发表评论」（录像评论）数量 + 今日增量
 * （2026-10-13 张老师要求，用户主页右栏「数据统计」新增两行）。
 * 口径与首页「数据统计」的论坛主题/录像评论严格一致（2026-10-22 首页行名更新后：
 *   主题对应论坛主题、此处「发表评论」仍是录像评论）：
 *   文章 = bbs_post.status=0（软删 -1 不计）；评论 = comment.status=COMMENT_STATUS.NORMAL；
 *   今日增量按 create_time 落在今天（站点自然日，与首页增量同一算法）。
 */
export async function getUserActivity(
  userId: number
): Promise<{ posts: number; postsToday: number; comments: number; commentsToday: number }> {
  const now = new Date();
  const dayStart = BigInt(Math.floor(new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() / 1000));
  const uid = BigInt(userId);
  const [posts, postsToday, comments, commentsToday] = await Promise.all([
    prisma.bbsPost.count({ where: { user: uid, status: 0 } }),
    prisma.bbsPost.count({ where: { user: uid, status: 0, createTime: { gte: dayStart } } }),
    prisma.comment.count({ where: { user: uid, status: COMMENT_STATUS.NORMAL } }),
    prisma.comment.count({
      where: { user: uid, status: COMMENT_STATUS.NORMAL, createTime: { gte: dayStart } },
    }),
  ]);
  return { posts, postsToday, comments, commentsToday };
}

/**
 * 用户「活跃指数」（2026-11-08 张老师要求）：近 7 日活跃值合计，
 * 显示在用户主页「数据统计」「发表评论」行下（赞助金额之上）。计分：
 *   练习 = practice_daily 近 7 个自然日 act_points 之和
 *         （3BV 完成情况逐盘点数，口径同地区活跃指数 lib/areaactivity.ts）
 *   录像 = 近 7 天上传且 status<>0，按级别加权 初×1 中×2 高×10（未知级别×1 兜底）
 *   评论 = 近 7 天录像评论（comment，status 正常）×1 + 论坛回复（bbs_reply，status 正常）×1
 *   登录 = 近 7 天访问天数（user_daily_visit 打卡，每日 1 点；2026-11-10 张老师定）
 *   观看 = 近 7 天观看录像时长折点 + 旁观练习分钟数（user_watch_daily 每满 1 分钟 1 点，2026-11-10 定；
 *         旁观 2026-11-30 张老师定并入：user_live_watch_minute 分钟桶去重计数）
 *   （2026-11-08 二次修订：发表文章不计活跃值——避免灌水）
 * 窗口：练习/登录/观看按 +08:00 自然日（同 p7 口径）；其余按滚动 7×86400（同地区活跃指数 v7）。
 * 2026-11-08 性能改造：改读每分钟刷新的 user_activity_snapshot，一次主键点查替代
 * 四张源表并行聚合；JOIN user.status=0 保证封禁立即生效，无快照行即 0。
 */
export async function getUserActivityIndex(
  userId: number
): Promise<{
  total: number;
  practice: number;
  videos: number;
  comments: number;
  login: number;
  watch: number;
}> {
  const rows = await prisma.$queryRawUnsafe<
    { total: number; practice: number; videos: number; comments: number; login: number; watch: number }[]
  >(
    `SELECT s.active_points total, s.practice_points practice,
            s.video_points videos, s.comment_count comments,
            s.login_points login, s.watch_points watch
     FROM user_activity_snapshot s
     JOIN user u ON u.id = s.user_id AND u.status = 0
     WHERE s.user_id = ?
     LIMIT 1`,
    BigInt(userId),
  );
  const r = rows[0];
  if (!r) return { total: 0, practice: 0, videos: 0, comments: 0, login: 0, watch: 0 };
  return {
    total: Number(r.total),
    practice: Number(r.practice),
    videos: Number(r.videos),
    comments: Number(r.comments),
    login: Number(r.login),
    watch: Number(r.watch),
  };
}

/**
 * 某用户练习完成盘数（/online 全部胜局）+ 今日完成盘数（2026-11-02 张老师要求，
 * 用户主页「数据统计」在「录像总数」下新增「练习盘数」行，今日数绿色括号；
 * 2026-11-06 张老师定改按完成口径——尝试可以刷，完成需要付出努力）。
 * 数据源 = practice_daily 落盘日汇总（每局结束 /api/track/practice UPSERT，胜/负都记）：
 *   总盘数 = 该用户全部日行 wins 求和；今日 = 当日（+08:00 切天序号）行 wins。
 * 起记日 2026-10-16（原逐盘 practice_log 明细 2026-10-22 迁移汇总后清理，
 * 历史已并入日汇总）——此前的练习局无数据。排行局也走同一上报计入 wins
 * （mode_ranked 列另计排行局数）。
 */
export async function getUserPracticeWins(
  userId: number
): Promise<{ total: number; today: number }> {
  const uid = BigInt(userId);
  const nowSec = Math.floor(new Date().getTime() / 1000);
  const day = Math.floor((nowSec + 28800) / 86400); // +08:00 切天序号（与上报路由同算法）
  const [agg, todayRow] = await Promise.all([
    prisma.practiceDaily.aggregate({
      where: { userId: uid },
      _sum: { wins: true },
    }),
    prisma.practiceDaily.findUnique({
      where: { day_userId: { day, userId: uid } },
      select: { wins: true },
    }),
  ]);
  return { total: agg._sum.wins ?? 0, today: todayRow?.wins ?? 0 };
}

// 成绩表物理表名（raw SQL 用）：原 3BVS 榜分支使用，2026-10-15 排序统一改 video ⋈ video_info
// 计算序后不再需要；2026-10-22 起默认排序级别路径也改 raw SQL（JOIN video 滤
// status=20，屏蔽不进前台）——ScoresDelegate/scoresTable 已无调用方，随之移除

/** 按 id 批量取录像行（保持传入顺序）——比赛详情页「录像」板块复用（2026-11-13） */
export async function getVideosByIds(ids: number[]): Promise<VideoListItem[]> {
  if (!ids.length) return [];
  const bigIds = ids.map(BigInt);
  const [videos, infos, stats, metrics] = await Promise.all([
    prisma.video.findMany({ where: { id: { in: bigIds } } }),
    prisma.videoInfo.findMany({ where: { id: { in: bigIds } } }),
    prisma.videoStat.findMany({ where: { id: { in: bigIds } } }),
    // 2026-10-20 列表 IOE/STNB 列：批量补指标（缺行=无指标，显示 -）
    // 2026-11-22 扩 thrp/cp：比赛录像区计分项列（crossings/thrp）显示用
    prisma.videoMetrics.findMany({
      where: { id: { in: bigIds } },
      select: { id: true, ioe: true, stnb: true, thrp: true, cp: true },
    }),
  ]);
  const authors = await usersByIds(videos.map((v) => N(v.user)));
  // 「赛」下标（2026-11-22 张老师需求）：批量带出挂接比赛的全称（每页比赛数极少，
  // IN 点查 PK 开销可忽略）；悬空 id（理论不存在）降级为不带标记
  const tourIds = [...new Set(videos.map((v) => (v.tournamentId ? N(v.tournamentId) : 0)))].filter(Boolean);
  const tourNames = tourIds.length
    ? await prisma.tournament.findMany({
        where: { id: { in: tourIds.map(BigInt) } },
        select: { id: true, name: true, nameEn: true },
      })
    : [];
  const tourNameMap = new Map(tourNames.map((t) => [N(t.id), { name: t.name, nameEn: t.nameEn }]));
  const infoMap = new Map(infos.map((i) => [N(i.id), i]));
  const statMap = new Map(stats.map((s) => [N(s.id), s]));
  const metricMap = new Map(metrics.map((m) => [N(m.id), m]));

  // 保持传入 ids 的顺序（移植 Value::orderByIds）
  // 2026-10-17 称号快照制：authorTitle 按录像行内 exp_time 快照评定（上传时刻军衔），
  // 不再批量查 user_scores 当前值。Phase 5：批量补算旧版称号
  // 2026-10-27 dualTitles 改行序数组（旧 Map 同用户多行塌缩——个人主页录像区
  // 整页同一人时全部共用同一军衔的根因）：视频下标与称号下标一一配对
  // 2026-10-28 张老师定：上传后产生军衔变化（从无到有/从低到高）的录像按新军衔显示——
  // 快照 exp_time 与本盘高级成绩取优（promotedExpTime，仅高级盘且成绩更优时生效）
  const pairList = await dualTitles(
    videos.map((v) => ({
      userId: N(v.user),
      expTime: promotedExpTime(N(v.expTime), v.level, infoMap.get(N(v.id))?.realTime ?? 0),
      ranked: v.ranked === BigInt(1),
      sex: authors.get(N(v.user))?.sex ?? 1,
    }))
  );
  const videoMap = new Map(videos.map((v) => [N(v.id), v]));
  const videoIdx = new Map(videos.map((v, i) => [N(v.id), i]));
  const result: VideoListItem[] = [];
  for (const id of ids) {
    const v = videoMap.get(id);
    const info = infoMap.get(id);
    if (!v || !info) continue;
    const author = authors.get(N(v.user)) ?? null;
    const stat = statMap.get(id);
    const m = metricMap.get(id);
    const p = pairList[videoIdx.get(id) ?? 0];
    result.push({
      id,
      level: v.level,
      status: v.status,
      createTime: N(v.createTime),
      noflag: info.noflag,
      board3bv: info.board3bv,
      realTime: info.realTime,
      board: info.board,
      software: info.software,
      version: info.version,
      clicks: stat?.clicks ?? 0,
      comments: stat?.comments ?? 0,
      author,
      authorTitle: p?.m ?? "",
      authorClassic: p?.c ?? null,
      ioe: m ? m.ioe : null,
      stnb: m ? m.stnb : null,
      thrp: m ? m.thrp : null,
      cp: m ? m.cp : null,
      firstBv: v.firstBv === 1,
      pbBv: v.pbBv === 1,
      noRecord: info.noRecord,
      tournamentId: v.tournamentId ? N(v.tournamentId) : null,
      tournamentName: v.tournamentId ? tourNameMap.get(N(v.tournamentId))?.name ?? null : null,
      tournamentNameEn: v.tournamentId ? tourNameMap.get(N(v.tournamentId))?.nameEn ?? null : null,
    });
  }
  return result;
}

// ---------- 录像详情 ----------

export interface VideoDetail extends VideoListItem {
  hash: string;
  filepath: string;
  /** video_info.update_time：录像文件版本号，回放页 fetch 用它绕 CDN 缓存（2026-11-02） */
  fileVer: number;
  signature: string;
  /** 比赛标识（2026-11-14 张老师需求）：evf race_identifier / rmv token 段；
   *  NULL=文件无此字段或历史存量——详情页仅在非空时展示「比赛 xxx」 */
  race: string | null;
  /** DOMS 精确最少点击数（2026-12-02 替换 ZiNi 估计）：回放数据面板 DOMS 行；
   *  NULL＝未求解/求解失败（面板显示 "*"） */
  minClicks: number | null;
  /** 所属比赛（2026-12-18 张老师定：单一事实源）：video.tournament_id——上传自动分拣
   *  （matchTourByRace，race 精确或签名末尾命中）+ 分拣时 race 标识反查命中（窗口 +
   *  clients 闸）+ 后台手动挂接，均在落库时一次性判定写本字段；展示层只读不再现算。
   *  比赛改起止日期/标识码/clients 由 ops 编辑钩子重扫刷回（rescanTourRaceLinks） */
  tournamentId: number | null;
  /** 比赛归属简称（展示用）：按 tournamentId PK join tournament 取，展示层零反查。
   *  null=无归属（race 非空且未挂接时前端按「未识别」划线展示） */
  raceTour: { id: number; shortName: string; shortNameEn: string; isPublic: boolean } | null;
  reviewUser: number | null;
  reviewTime: number | null;
  reviewer: UserBrief | null;
  downloads: number;
  /** 外站同步来源（2026-11-07）：from_site 对应 api_key 的名称与 LOGO；站内原生=null */
  fromSite: { name: string; logo: string } | null;
}

export async function getVideoDetail(id: number): Promise<VideoDetail | null> {
  const v = await prisma.video.findUnique({ where: { id: BigInt(id) } });
  if (!v) return null;
  const [info, stat, author, reviewer, metrics, fromKey, tourRow] = await Promise.all([
    prisma.videoInfo.findUnique({ where: { id: v.id } }),
    prisma.videoStat.findUnique({ where: { id: v.id } }),
    prisma.user.findUnique({ where: { id: v.user } }),
    v.reviewUser ? prisma.user.findUnique({ where: { id: v.reviewUser } }) : null,
    // 2026-10-20 VideoListItem 扩 ioe/stnb：详情页顺带补指标行（缺行=null）
    // 2026-11-22 扩 thrp/cp：比赛录像区计分项列显示用
    prisma.videoMetrics.findUnique({
      where: { id: v.id },
      select: { ioe: true, stnb: true, thrp: true, cp: true },
    }),
    // 外站同步来源（2026-11-07）：站点名+LOGO 供详情页「上传于」后灰度小图标展示
    v.fromSite
      ? prisma.apiKey.findUnique({ where: { id: v.fromSite }, select: { name: true, logo: true } })
      : null,
    // 比赛归属简称（2026-12-18 张老师定）：按落库判定的 tournament_id PK join 取简称，
    // 展示层不再展示时反查（判据与重扫见 rescanTourRaceLinks）。
    // isPublic 随行带出（2026-12-25 公开开关）：展示层按观看者身份决定显隐
    //（详情数据走 Redis 缓存，观看者相关过滤不能进缓存层）
    v.tournamentId
      ? prisma.tournament.findUnique({
          where: { id: v.tournamentId },
          select: { id: true, shortName: true, shortNameEn: true, isPublic: true },
        })
      : null,
  ]);
  if (!info) return null;
  // Phase 5 双体系：按录像行内快照评定双套称号（dualTitles 行序数组，2026-10-27）
  // 2026-10-29 补统一口径：详情页与录像列表同律——快照与本盘高级成绩取优
  // （promotedExpTime，2026-10-28 张老师定；此前漏接导致详情页比列表多显示旧军衔，
  //  如 /video/9195 快照 40210=大将、本盘 37820 应评元帅）
  const [p] = await dualTitles([
    {
      userId: N(v.user),
      expTime: promotedExpTime(N(v.expTime), v.level, info.realTime),
      ranked: v.ranked === BigInt(1),
      sex: author?.sex ?? 1,
    },
  ]);
  return {
    id: N(v.id),
    level: v.level,
    status: v.status,
    hash: v.hash,
    createTime: N(v.createTime),
    reviewUser: v.reviewUser ? N(v.reviewUser) : null,
    reviewTime: v.reviewTime ? N(v.reviewTime) : null,
    reviewer: toBrief(reviewer),
    noflag: info.noflag,
    board3bv: info.board3bv,
    realTime: info.realTime,
    board: info.board,
    software: info.software,
    version: info.version,
    filepath: info.filepath,
    fileVer: N(info.updateTime),
    signature: info.signature,
    race: info.race,
    // DOMS 精确最少点击数（2026-12-02 替换 ZiNi）：回放数据面板 DOMS 行透传；
    // NULL＝未求解/求解失败，面板显示 "*"
    minClicks: info.minClicks,
    tournamentId: v.tournamentId ? N(v.tournamentId) : null,
    raceTour: tourRow
      ? { id: N(tourRow.id), shortName: tourRow.shortName, shortNameEn: tourRow.shortNameEn ?? "", isPublic: tourRow.isPublic }
      : null,
    clicks: stat?.clicks ?? 0,
    comments: stat?.comments ?? 0,
    downloads: stat?.downloads ?? 0,
    author: toBrief(author),
    // 2026-10-17 称号快照制：按录像行内快照评定（上传时刻军衔）
    authorTitle: p?.m ?? "",
    authorClassic: p?.c ?? null,
    ioe: metrics ? metrics.ioe : null,
    stnb: metrics ? metrics.stnb : null,
    thrp: metrics ? metrics.thrp : null,
    cp: metrics ? metrics.cp : null,
    firstBv: v.firstBv === 1,
    pbBv: v.pbBv === 1,
    noRecord: info.noRecord,
    // tournamentId 已在上方返回（挂接比赛权威关系）；列表新字段 tournamentName
    // 详情页不消费（详情页全称走「比赛」栏自身查询），置 null
    tournamentName: null,
    tournamentNameEn: null,
    fromSite: fromKey ? { name: fromKey.name, logo: fromKey.logo } : null,
  };
}

/** getVideoDetail 缓存包装（2026-12-18 张老师定）：L1 Redis 命中即返（miss 时 L2
 *  直算并回写，fire & forget）。浏览计数不入缓存——命中后补一次 video_stat 点查
 *  （PK 0.1ms）保持展示值实时，避免每浏览写库+失效打穿缓存。缓存层任何异常都
 *  与查询语义隔离（videocache 静默降级）。详情页/generateMetadata 一律走本入口。 */
export async function getVideoDetailCached(id: number): Promise<VideoDetail | null> {
  const cached = await videoDetailCacheGet(id);
  if (cached) {
    const freshStat = await prisma.videoStat.findUnique({
      where: { id: BigInt(id) },
      select: { clicks: true },
    });
    return { ...cached, clicks: freshStat?.clicks ?? cached.clicks };
  }
  const detail = await getVideoDetail(id);
  if (detail) void videoDetailCacheSet(id, detail);
  return detail;
}

// ---------- 用户主页 ----------

export interface UserDetail {
  user: UserBrief & { area: string; avatar: string; createTime: number; lastLoginTime: number; /** ISO 3166-1 alpha-2 国家码（2026-12-10 英文站注册；空串=未填，国内用户 CN） */ country: string; status: number; donateHidden: boolean; ageHidden: boolean; constellationHidden: boolean; /** 性别显示偏好（2026-12-12）：true=图标（默认）；false=GG / MM 文字下标（sprite 原色 蓝/红） */ genderIcon: boolean; followListHidden: boolean; followerListHidden: boolean; followNotifyDisabled: boolean; followBlocklist: string };
  info: { nickname: string; interest: string | null; qq: string; mouse: string; pad: string; birthday: number } | null;
  stat: { loginTimes: number; loginTime: number; points: number; begVideos: number; intVideos: number; expVideos: number } | null;
  scores: Record<string, { score: number | null; videoId: number | null; date: number | null }>;
  title: string;
  /** Phase 5：旧版称号备选（当前成绩+在榜状态评定；用户主页大徽章区切换渲染） */
  classicTitle: { name: string; color: string } | null;
}

export async function getUserDetail(id: number): Promise<UserDetail | null> {
  const u = await prisma.user.findUnique({ where: { id: BigInt(id) } });
  if (!u) return null;
  const [info, stat, scores] = await Promise.all([
    prisma.userInfo.findUnique({ where: { id: u.id } }),
    prisma.userStat.findUnique({ where: { id: u.id } }),
    prisma.userScores.findUnique({ where: { id: u.id } }),
  ]);
  const scoreMap: UserDetail["scores"] = {};
  const rec = (scores ?? {}) as unknown as Record<string, bigint | number | null>;
  for (const level of ["beg", "int", "exp", "sum"] as Level[]) {
    for (const order of ["time", "3bvs"] as Order[]) {
      const f = SCORE_FIELD(level, order);
      // sum 级别没有对应录像
      const hasVideo = level !== "sum";
      scoreMap[`${level}_${order}`] = {
        score: rec[f] != null ? Number(rec[f]) : null,
        videoId: hasVideo && rec[VIDEO_FIELD(level, order)] != null ? N(rec[VIDEO_FIELD(level, order)] as bigint) : null,
        date: hasVideo && rec[DATE_FIELD(level, order)] != null ? N(rec[DATE_FIELD(level, order)] as bigint) : null,
      };
    }
  }
  return {
    user: {
      ...toBrief(u)!,
      area: u.area,
      avatar: u.avatar,
      createTime: N(u.createTime),
      lastLoginTime: N(u.lastLoginTime),
      // ISO 3166-1 alpha-2 国家码（2026-12-10 英文站注册；空串=未填，国内用户 CN）
      country: u.country,
      // 账号状态（0 正常 / -1 封禁）：主页排名区对封禁用户显示红字提示用（2026-10-16 张老师要求）
      status: u.status,
      // 公开赞助金额开关（2026-11-02）：true=账户设置关闭公开，主页隐藏赞助金额行
      donateHidden: u.donateHidden,
      // 年龄/星座主页展示开关（2026-11-10 张老师：由 2026-11-04 的 birthHidden 分拆而来）：
      // true=账户设置关闭，主页资料不显示对应行
      ageHidden: u.ageHidden,
      constellationHidden: u.constellationHidden,
      // 性别显示偏好（2026-12-12 观看者维度）：true=全站性别用图标（默认）；false=GG / MM 文字下标（sprite 原色 蓝/红）
      genderIcon: u.genderIcon,
      // 关注系统隐私（2026-11-18）：列表公开双开关 + 新粉丝提醒 + 黑名单原文
      followListHidden: u.followListHidden,
      followerListHidden: u.followerListHidden,
      followNotifyDisabled: u.followNotifyDisabled,
      followBlocklist: u.followBlocklist,
    },
    info: info
      ? {
          nickname: info.nickname,
          interest: info.interest,
          qq: info.qq,
          mouse: info.mouse,
          pad: info.pad,
          // 生日（Unix 秒，2026-11-03）：账户设置/个人主页显示年龄+星座用
          birthday: N(info.birthday),
        }
      : null,
    stat: stat
      ? {
          loginTimes: N(stat.loginTimes),
          loginTime: N(stat.loginTime),
          points: stat.points,
          begVideos: stat.begVideos,
          intVideos: stat.intVideos,
          expVideos: stat.expVideos,
        }
      : null,
    scores: scoreMap,
    // 2026-11-06 总司令=动态阈值档（与雷帝同一阈值源）
    title: title(scores?.expTime, await getThunderKingThreshold()),
    // Phase 5：旧版称号备选（在榜=user.status===0 且有高级成绩；雷帝同阈值判定）
    classicTitle:
      (
        await dualTitles([
          { userId: N(u.id), expTime: N(scores?.expTime ?? 0), ranked: u.status === 0 && (scores?.expTime ?? 0) > 0, sex: u.sex },
        ])
      )[0]?.c ?? null,
  };
}

export async function getUserNews(userId: number, limit = 10): Promise<NewsItem[]> {
  return getNews({ userId, limit });
}

// ---------- 评论（移植 logic/Comment） ----------

export interface CommentItem {
  id: number;
  /** 发布者 uid（2026-10-26：前台删除按钮按「发布者本人」判定渲染，不必再依赖 author?.id） */
  authorId: number;
  content: string;
  createTime: number;
  author: UserBrief | null;
  /** 作者军衔（快照评定，2026-10-17 快照制） */
  authorTitle: string;
  /** 双体系称号对（Phase 5）：旧版称号备选，TitleBadge 按观看者体系渲染 */
  authorClassic: { name: string; color: string } | null;
  /** 2026-10-22 本人可见待审行：0 正常 / 5 待审（AI 复审转待审后仅作者本人仍可见，渲染「审核中」徽章） */
  status: number;
}

/** 评论可见性（2026-10-22 张老师要求：评论发出后不管过没过审，发表者本人必须一直能看到）
 *  他人/游客只看 NORMAL(0)；本人额外看到自己 PENDING(5) 的行 */
function commentVisibleWhere(videoId: number, viewerUid: number | null) {
  // 2026-10-27 张老师定：过敏感词即公开，AI/人审一律后置——待审（5）与正常（0）同列可见；
  // viewerUid 保留参数位（签名兼容调用方），已不参与过滤
  return {
    video: BigInt(videoId),
    status: { in: [COMMENT_STATUS.NORMAL, 5] },
  };
}

/** 评论列表：cursor=0 取最新，否则取 id<cursor 的更早评论（移植 Comment::getList + actionMore） */
export async function getComments(
  videoId: number,
  cursor = 0,
  limit = COMMENT_TOP_NUMBER,
  viewerUid: number | null = null
): Promise<CommentItem[]> {
  const rows = await prisma.comment.findMany({
    where: {
      ...commentVisibleWhere(videoId, viewerUid),
      ...(cursor > 0 ? { id: { lt: BigInt(cursor) } } : {}),
    },
    orderBy: { id: "desc" },
    take: limit,
  });
  // 2026-10-17 称号快照制：军衔按评论行内 exp_time 快照评定（回填脚本已迁移存量）
  // Phase 5 双体系：批量补算旧版称号
  // 2026-10-27 dualTitles 行序数组（旧 Map 同用户多条评论塌缩成同一军衔）
  const authors = await usersByIds([...new Set(rows.map((r) => N(r.user)))]);
  const pairList = await dualTitles(
    rows.map((r) => ({
      userId: N(r.user),
      expTime: N(r.expTime),
      ranked: r.ranked === BigInt(1),
      sex: authors.get(N(r.user))?.sex ?? 1,
    }))
  );
  return rows.map((r, i) => {
    const a = authors.get(N(r.user)) ?? null;
    const p = pairList[i];
    return {
      id: N(r.id),
      authorId: N(r.user),
      content: r.content ?? "",
      createTime: N(r.createTime),
      author: a,
      authorTitle: p?.m ?? "",
      authorClassic: p?.c ?? null,
      status: r.status,
    };
  });
}

/** 评论总数（「加载更多」括号内显示剩余条数用，过滤条件与 getComments 一致——含本人待审行） */
export async function getCommentsCount(videoId: number, viewerUid: number | null = null): Promise<number> {
  return prisma.comment.count({
    where: commentVisibleWhere(videoId, viewerUid),
  });
}

/** 按 id 取单条评论（发表接口返回新行用，2026-10-22）：作者信息/称号与列表同口径 */
export async function getCommentById(id: number): Promise<CommentItem | null> {
  const rows = await prisma.comment.findMany({
    where: { id: BigInt(id), status: { in: [COMMENT_STATUS.NORMAL, 5] } },
    take: 1,
  });
  if (!rows.length) return null;
  const r = rows[0];
  const authors = await usersByIds([N(r.user)]);
  const [p] = await dualTitles([
    {
      userId: N(r.user),
      expTime: N(r.expTime),
      ranked: r.ranked === BigInt(1),
      sex: authors.get(N(r.user))?.sex ?? 1,
    },
  ]);
  return {
    id: N(r.id),
    authorId: N(r.user),
    content: r.content ?? "",
    createTime: N(r.createTime),
    author: authors.get(N(r.user)) ?? null,
    authorTitle: p?.m ?? "",
    authorClassic: p?.c ?? null,
    status: r.status,
  };
}

/** 发表评论并递增录像评论计数（2013 版漏了计数递增，新版补齐）
 *  2026-09-24 起事务内同发「评论」动态（仅个人主页可见，不进首页新闻流）
 *  2026-10-17 称号快照制：写入评论时刻的 exp_time/ranked（评论行内嵌快照，渲染不再实时查）
 *  2026-10-22 张老师要求：动态带录像基本信息（「评论了yyy的高级40.44NF录像」）——
 *  lv/tm/nf（级别/成绩/NF）与 vn（楼主名）快照进 details；键序 cid 尾置不动，
 *  AI 复审/删除联动的 detailsData contains "cid":<id>} 精确匹配口径不受影响
 *  2026-10-24 张老师要求：自评自己的录像不发动态（口径同 addReply 自评文章） */
export async function addComment(videoId: number, userId: number, content: string): Promise<number> {
  const now = BigInt(Math.floor(Date.now() / 1000));
  const cid = await prisma.$transaction(async (tx) => {
    const snap = await userTitleSnapshot(userId, tx);
    const created = await tx.comment.create({
      data: {
        video: BigInt(videoId),
        user: BigInt(userId),
        expTime: BigInt(snap.expTime),
        ranked: snap.ranked ? BigInt(1) : BigInt(0),
        content,
        status: COMMENT_STATUS.NORMAL,
        createTime: now,
        updateTime: now,
      },
    });
    await tx.videoStat.update({
      where: { id: BigInt(videoId) },
      data: { comments: { increment: 1 } },
    });
    // 录像信息快照（video.level + video_info.noflag/real_time + 楼主名）。
    // 注意：交互式事务内不能用 Promise.all 并行发多个 tx 查询（P2028：事务被并发
    // 使用后立即失效，实测 addComment 500）——全部顺序 await
    const video = await tx.video.findUnique({ where: { id: BigInt(videoId) }, select: { level: true, user: true } });
    // 2026-10-24 张老师要求：自评自己的录像（含楼主在自己录像下回复他人）不发动态——
    // 「自己评论自己」对个人主页动态流没有信息量（口径同 bbs.ts addReply 自评守卫）；
    // 评论照常入库并提交，动态不发（info/楼主名只为动态快照服务，一并跳过）
    if (N(video?.user ?? 0) === userId) return N(created.id);
    const info = await tx.videoInfo.findUnique({ where: { id: BigInt(videoId) }, select: { noflag: true, realTime: true } });
    const ownerName =
      (await tx.user.findUnique({ where: { id: video?.user ?? BigInt(0) }, select: { chineseName: true } }))
        ?.chineseName ?? "";
    // 2026-10-29 张老师要求：评论录像给主人发站内信（补移植旧站 Video_Comment_Add
    // 存储过程的漏网逻辑；新站上线以来通知一直静默）。与动态同守卫：自评不发；
    // 模板见 format.videoCommentNotice（含 ?comment=#comment- 锚点，删除时按锚点撤回）。
    // video 为 null（事务内外极小窗口内录像被删）时跳过发信——通知必须有真实收件人
    if (video) {
      await tx.message.create({
        data: {
          fromUser: BigInt(userId),
          toUser: video.user,
          content: videoCommentNotice(
            videoId,
            Number(created.id),
            LEVEL_NAMES[(video.level ?? "") as VideoLevel] ?? String(video.level ?? ""),
            scoreTime(info?.realTime ?? 0),
            !!info?.noflag
          ),
          isRead: false,
          isSystem: false,
          createTime: now,
          updateTime: now,
        },
      });
    }
    await publishNews({
      tx,
      type: NEWS_TYPE.COMMENT,
      userId,
      reference: videoId,
      // cid = 本条评论 id：AI 后置复审/删除联动要按它精确定位并撤下这一条动态
      // （同秒多条评论 createTime 相同，只靠时间会把别人的动态一并删掉）——cid 必须尾置
      details: {
        kind: "video",
        lv: video?.level ?? "",
        tm: N(info?.realTime ?? 0),
        nf: info?.noflag ? 1 : 0,
        vn: ownerName.slice(0, 20),
        vid: N(video?.user ?? 0),
        cid: Number(created.id),
      },
      createTime: Number(now),
    });
    return N(created.id);
  });
  // 详情 Redis 缓存失效（2026-12-18）：评论计数进了详情 payload
  void invalidateVideoDetailCache(videoId);
  return cid;
}

// ---------- 雷界统计（移植 2008 版 Main/Satus.asp 的 SP dbo.Satus） ----------

export interface SiteStats {
  userTotal: number;
  userToday: number;
  rankedTotal: number;
  videoTotal: number;
  videoToday: number;
  commentTotal: number;
  commentToday: number;
  bbsTotal: number;
  bbsToday: number;
  // 2026-10-22 张老师要求：「发布评论」更名「论坛评论」并换数据源 bbs_reply（原 comment 表
  // 是录像评论，改挂「录像评论」新行）——两行统计数字各归各位
  bbsReplyTotal: number;
  bbsReplyToday: number;
  // 2026-10-22 张老师要求：新增「在线练习」行——practice_daily 累计练习盘数 + 今日增量
  // （2026-11-13 张老师定：改按完成盘数口径，取 wins 列——尝试可刷、完成要付出努力，
  // 同 user_scores.wins_7d / 后台 KPI 先例；游客完成局也计）
  practiceTotal: number;
  practiceToday: number;
  // 2026-11-02 张老师要求：新增「资金结余」行——赞助页同口径结余（分）：
  // 全站赞助收入（donate 合计）− 全站支出（donate_expense 合计）
  donateBalanceCents: number;
}

async function getSiteStatsImpl(): Promise<SiteStats> {
  const now = new Date();
  const dayStart = BigInt(Math.floor(new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() / 1000));
  // 今日增量口径：排行人数不显示增量——user_scores.create_time 是注册时间非上榜时间，
  // 历史同步行全落在同步日（2019-05-18 / 2026-09-23），无干净数据源；
  // 录像增量按 review_time（与总数同 status=REVIEWED 口径，审过才算「今日新增」）
  const [
    userTotal, userToday,
    rankedTotal,
    videoTotal, videoToday,
    commentTotal, commentToday,
    bbsTotal, bbsToday,
    bbsReplyTotal, bbsReplyToday,
    practiceTotal, practiceToday,
    donateSumCents, expenseSumCents,
  ] = await Promise.all([
    // 2026-10-14：注册人数按旧站口径排除封禁账号（旧站 @All_Number = count(...Player_IsLive='1')）
    prisma.user.count({ where: ACTIVE_USER }),
    prisma.user.count({ where: { createTime: { gte: dayStart } } }),
    prisma.userScores.count({ where: { sumTime: { gt: 0 }, ...(await rankedOnly()) } }),
    // 录像增量按 review_time（与总数同口径；2026-10-23 总数随前台放行待审改 status<>0——
    // 待审行无 review_time 不落今日窗口，今日增量口径实际不变）
    prisma.video.count({ where: { status: { not: VIDEO_STATUS.BANNED } } }),
    prisma.video.count({ where: { status: { not: VIDEO_STATUS.BANNED }, reviewTime: { gte: dayStart } } }),
    // 录像评论（comment 表带 video 外键；2026-10-22 起首页行名「录像评论」）
    prisma.comment.count({ where: { status: COMMENT_STATUS.NORMAL } }),
    prisma.comment.count({ where: { status: COMMENT_STATUS.NORMAL, createTime: { gte: dayStart } } }),
    prisma.bbsPost.count({ where: { status: 0 } }),
    prisma.bbsPost.count({ where: { status: 0, createTime: { gte: dayStart } } }),
    // 论坛评论（bbs_reply；2026-10-22 起首页行名「论坛评论」，口径同 bbs_post：软删 -1 不计）
    prisma.bbsReply.count({ where: { status: 0 } }),
    prisma.bbsReply.count({ where: { status: 0, createTime: { gte: dayStart } } }),
    // 在线练习（practice_daily 日汇总：SUM 全量；2026-11-13 张老师定：首页「练习盘数」
    // 按「完成盘数」口径，取 wins 列不再取 plays——尝试含踩雷可刷，完成才是有效盘数。
    // 2026-10-22 张老师定：不逐盘落行改汇总表，原 practice_log 已迁移清理）
    prisma.$queryRaw<Array<{ p: bigint }>>`SELECT COALESCE(SUM(wins),0) AS p FROM practice_daily`,
    prisma.$queryRaw<Array<{ p: bigint }>>`
      SELECT COALESCE(SUM(wins),0) AS p FROM practice_daily
      WHERE day = ${Math.floor((Number(dayStart) + 28800) / 86400)}
    `,
    // 资金结余（2026-11-02 张老师要求）：赞助页同口径——donate 合计 − donate_expense 合计；
    // 两个 aggregate 与赞助页 getDonateList/getExpenseList 的合计完全同源
    prisma.donate.aggregate({ _sum: { amount: true } }),
    prisma.donateExpense.aggregate({ _sum: { amount: true } }),
  ]);
  return {
    userTotal,
    userToday,
    rankedTotal,
    videoTotal,
    videoToday,
    commentTotal,
    commentToday,
    bbsTotal,
    bbsToday,
    bbsReplyTotal,
    bbsReplyToday,
    // $queryRaw SUM 返回 bigint → number
    practiceTotal: Number(practiceTotal[0]?.p ?? 0),
    practiceToday: Number(practiceToday[0]?.p ?? 0),
    donateBalanceCents: Number(donateSumCents._sum.amount ?? 0) - Number(expenseSumCents._sum.amount ?? 0),
  };
}

// 2026-10-15 性能审计：首页右栏「站点统计」9 个 count，其中 video/news/comment 三项
// 在 20 万级表上全表扫描（EXPLAIN 证实 ALL），是全站最重的单点。缓存 60s
// 2026-11-03 首页缓存永续化：60→REVALIDATE_HOME_CACHE
// 2026-11-13 练习盘数改完成口径（SUM(wins)），缓存键升 v3 令旧缓存（plays 口径）立即失效
// v4：2026-12-17 审核收口「先算后换」挂 tag "home-boards"（录像总数等统计随审核 status
//  变化须随收口换新；原无 tag revalidateTag 摸不到）——升键理由同 hot-videos v12
const fetchSiteStats = singleFlight(unstable_cache(getSiteStatsImpl, ["site-stats-v4"], { revalidate: REVALIDATE_HOME_CACHE, tags: ["home-boards"] }));

export async function getSiteStats(): Promise<SiteStats> {
  return fetchSiteStats();
}
registerPreheat("site-stats", REVALIDATE_HOME_CACHE, () => getSiteStats());

// ---------- 军衔页（移植 2008 版 World/World.asp：各军衔人数分布） ----------

/** 各军衔人数（thresholds 与 TITLES[1..] 按下标对应，升序数组：
 *  TITLES[i] 档 = (thresholds[i-2], thresholds[i-1]]（i≥1），新兵 = > 300s 无上界。
 *  总司令不占阈值档位：2026-10-19 张老师改口径=雷界排行第一人（getThunderKingId），
 *  恒 1 人（无人上榜时 0），并从其高级成绩所在档位中摘出。
 *  2026-10-18 张老师定：人神界体系撤销、军衔制回归 19 档（10-16 定稿版），缓存键升 v3；
 *  2026-10-19 总司令改口径，缓存键升 v4；
 *  2026-11-03 士兵段扩五档（上等兵/一等兵/二等兵/列兵/新兵），缓存键升 v5 */
async function getTitleCountsImpl(): Promise<{ title: string; count: number }[]> {
  const thresholds = getTitleDistribution().thresholds;
  if (!thresholds.length) return [];
  // 封禁账号不计入军衔人数（旧站数据库口径一律 Player_IsLive=1）
  const ranked = await rankedOnly();
  // 雷界第一人（总司令）：各档区间计数统一排除，恒计 1 人
  const kingId = await getThunderKingId();
  const counts = await Promise.all(
    TITLES.map((_, i) => {
      if (i === 0) return Promise.resolve(0); // 总司令：king 特判（下方置 1），不按区间计数
      const lower = i >= 2 ? thresholds[i - 2] : undefined; // 上一档线（不含）；大元帅无下界
      const upper = i < TITLES.length - 1 ? thresholds[i - 1] : undefined; // 本档线（含）；末档无上界
      // king 摘出为总司令，各档区间计数一律排除（合并封禁黑名单）
      const notIn = [...(ranked.id?.notIn ?? []), ...(kingId > 0 ? [kingId] : [])];
      return prisma.userScores.count({
        where: {
          expTime: {
            gt: 0,
            ...(lower !== undefined ? { gt: lower } : {}),
            ...(upper !== undefined ? { lte: upper } : {}),
          },
          ...(notIn.length ? { id: { notIn } } : {}),
        },
      });
    })
  );
  const result: { title: string; count: number }[] = TITLES.map((t, i) => ({
    title: t,
    count: i === 0 ? (kingId > 0 ? 1 : 0) : (counts[i] ?? 0),
  }));
  // 预备役：注册但没有任何高级成绩的玩家（2026-09-23 新增，2026-10-13 口径改高级）
  const [totalUsers, rankedTotal] = await Promise.all([
    prisma.user.count({ where: ACTIVE_USER }),
    prisma.userScores.count({ where: { expTime: { gt: 0 }, ...ranked } }),
  ]);
  result.push({ title: "预备役", count: Math.max(0, totalUsers - rankedTotal) });
  return result;
}

// 2026-10-15 性能审计：军衔页每次请求 18 次 user_scores count（合计≈全索引扫一遍），
// 军衔人数变化极慢，缓存 60s
// 2026-10-17 人神界改版（阈值全换 24 档）：缓存键升 v2；10-18 回退升 v3；10-19 总司令改口径升 v4；
// 2026-11-03 士兵段扩五档升 v5
const fetchTitleCounts = unstable_cache(getTitleCountsImpl, ["title-counts-v5"], {
  revalidate: 60,
});

export async function getTitleCounts(): Promise<{ title: string; count: number }[]> {
  return fetchTitleCounts();
}

// （雷神殿 getHeroList 已于 2026-10-13 随每日一星/神界概念一并移除，张老师要求）

// ---------- 军衔玩家列表（2026-09-24 张老师要求：徽章墙可点击查看本军衔所有玩家） ----------

export interface TitleMemberRow extends UserBrief {
  /** 全局总时间名次（1 起；预备役=行序号） */
  rank: number;
  sumTime: number;
  /** Phase 5：旧版称号备选（军衔成员按各自高级成绩；预备役=布衣） */
  classic: { name: string; color: string } | null;
  /** 注册时间（Unix 秒；预备役列表显示用） */
  createTime: number;
  /** 8 列成绩原始存储值（时间=ms，3bvs=×1000），0=无成绩（与 RankingRow 同构） */
  scores: Record<string, number>;
  /** 各级别成绩对应录像 id（sum 无录像=0） */
  videos: Record<string, number>;
  /** 活跃度等级（1~6，lib/activity.ts；缺省=不渲染活跃度点） */
  act?: number;
  /** 活跃度 hover 气泡第二行文案（括号内文字，颜色与 act 对应） */
  actTip?: string;
}

/** 军衔→user_scores 查询条件（与 getTitleCounts 同口径，升序 thresholds：
 *  TITLES[i] 档 = (thresholds[i-2], thresholds[i-1]]（i≥1））；
 *  总司令=雷界第一人特判（id = king，2026-10-19 改口径），不按区间；
 *  其余档位一律排除 king（已摘出为总司令，不重复占档）；
 *  预备役返回 null（查 user 表） */
async function titleScoresWhere(t: string): Promise<Record<string, unknown> | null> {
  const idx = TITLES.indexOf(t as (typeof TITLES)[number]);
  if (idx < 0) return null;
  const ranked = await rankedOnly();
  if (idx === 0) {
    // 总司令：雷界排行第一人（fetchThunderKingId 已保证 status=0，直接按 id 取；
    // 注意不能展开 ranked——其 id.notIn 会覆盖掉这里的 id 精确条件）
    const kingId = await getThunderKingId();
    return kingId > 0 ? { id: BigInt(kingId) } : { id: BigInt(-1) };
  }
  const dist = getTitleDistribution();
  if (!dist.thresholds.length) return null;
  const lower = idx >= 2 ? dist.thresholds[idx - 2] : undefined;
  const upper = idx < TITLES.length - 1 ? dist.thresholds[idx - 1] : undefined;
  const kingId = await getThunderKingId();
  // 合并封禁黑名单与 king 摘出（rankedOnly 只可能带 id.notIn）
  const notIn = [...(ranked.id?.notIn ?? []), ...(kingId > 0 ? [kingId] : [])];
  return {
    expTime: {
      gt: lower !== undefined ? lower : 0,
      ...(upper !== undefined ? { lte: upper } : {}),
    },
    ...(notIn.length ? { id: { notIn } } : {}),
  };
}

/** 预备役→user 查询条件（正常账号 + id 不在有高级成绩集合内；2026-10-13 口径改高级） */
async function reserveWhere(): Promise<Record<string, unknown>> {
  const ranked = await prisma.userScores.findMany({
    where: { expTime: { gt: 0 } },
    select: { id: true },
  });
  return { ...ACTIVE_USER, id: { notIn: ranked.map((r) => r.id) } };
}

/** 本军衔玩家数（列表页头部用；-1=军衔名不合法） */
export async function getTitleMemberCount(t: string): Promise<number> {
  if (t === "预备役") return prisma.user.count({ where: await reserveWhere() });
  const where = await titleScoresWhere(t);
  if (!where) return -1;
  return prisma.userScores.count({ where });
}

/**
 * 本军衔玩家一页（偏移分页，cursor=已加载条数）——照搬排行表结构（getRankingTable）
 * 普通军衔：user_scores 按 exp_time 升序 + 区间过滤，行含 8 列成绩与全局名次（名次=高级时间全局名次）；
 * 预备役：user 按注册时间倒序（无成绩列）。
 * @returns 不合法军衔返回 null
 */
export async function getTitleMembers(
  t: string,
  cursor: number,
  take = 20
): Promise<{ rows: TitleMemberRow[]; hasMore: boolean } | null> {
  if (t === "预备役") {
    const rows = await prisma.user.findMany({
      where: await reserveWhere(),
      orderBy: [{ createTime: "desc" }, { id: "desc" }],
      skip: cursor,
      take: take + 1,
      select: { id: true, chineseName: true, englishName: true, sex: true, avatar: true, createTime: true },
    });
    const hasMore = rows.length > take;
    const memberRows: TitleMemberRow[] = rows.slice(0, take).map((u) => ({
      id: N(u.id),
      chineseName: u.chineseName,
      englishName: u.englishName,
      sex: u.sex,
      avatar: u.avatar,
      createTime: N(u.createTime),
      rank: cursor + 1, // 预备役序号=行号（1 起）
      sumTime: 0,
      scores: {},
      videos: {},
      // Phase 5：未加入排行 → 旧体系「布衣」
      classic: classicTitle(0, false, u.sex),
    }));
    // 活跃度（2026-11-04 张老师需求）：性别标记后彩点 + 气泡第二行
    const acts = await activityInfo(memberRows.map((r) => r.id));
    for (const r of memberRows) {
      const a = acts.get(r.id);
      if (a) {
        r.act = a.act;
        r.actTip = a.tip;
      }
    }
    return {
      rows: memberRows,
      hasMore,
    };
  }
  const where = await titleScoresWhere(t);
  if (!where) return null;
  const rows = await prisma.userScores.findMany({
    where,
    orderBy: [{ expTime: "asc" }, { id: "asc" }],
    skip: cursor,
    take: take + 1,
  });
  const hasMore = rows.length > take;
  const page = rows.slice(0, take);
  const authors = await usersByIds(page.map((r) => N(r.id)));
  const ranks = await getUserSumRanksBatch(page.map((r) => r.id));
  // Phase 5：批量补旧版称号备选（成员各按高级成绩；本列表恒在榜）
  // dualTitles 行序数组（2026-10-27）：与 page 下标一一对应
  const memberPairs = await dualTitles(
    page.map((r) => ({ userId: N(r.id), expTime: N(r.expTime), ranked: true, sex: authors.get(N(r.id))?.sex ?? 1 }))
  );
  const memberRows: TitleMemberRow[] = page.map((r, i) => {
    const rec = r as unknown as Record<string, bigint | number | null>;
    const scores: Record<string, number> = {};
    const videos: Record<string, number> = {};
  for (const b of RANKING_BYS) {
    if (b === "act") {
      // 活跃列（2026-11-10 地区内页）：军衔成员页 rec 是 user_scores 记录无 act 字段，置 0
      scores[b] = 0;
      videos[b] = 0;
      continue;
    }
    const lo = byLevelOrder(b);
    scores[b] = N(rec[SCORE_FIELD(lo.level === "act" ? "sum" : lo.level, lo.order)] as number);
    videos[b] = lo.level === "sum" ? 0 : N(rec[VIDEO_FIELD(lo.level === "act" ? "sum" : lo.level, lo.order)] as bigint);
  }
    return {
      ...(authors.get(N(r.id)) ?? { id: N(r.id), chineseName: "?", englishName: "", sex: 1 }),
      createTime: 0,
      rank: ranks.get(N(r.id)) ?? 0,
      sumTime: N(r.sumTime),
      scores,
      videos,
      classic: memberPairs[i]?.c ?? null,
    };
  });
  // 活跃度（2026-11-04 张老师需求）：性别标记后彩点 + 气泡第二行
  const acts = await activityInfo(memberRows.map((r) => r.id));
  for (const r of memberRows) {
    const a = acts.get(r.id);
    if (a) {
      r.act = a.act;
      r.actTip = a.tip;
    }
  }
  return {
    rows: memberRows,
    hasMore,
  };
}

/**
 * 「我在哪里」：用户在本军衔列表的偏移量（用于定位到自己的位置）
 * @returns -1=不在此军衔/无成绩；否则返回行偏移（0 起，= 该行前有多少行）
 */
export async function getTitleMemberOffset(uid: number, t: string): Promise<number> {
  if (!(await isRankedUser(uid))) return -1; // 封禁用户不在任何军衔列表
  if (t === "预备役") {
    const row = await prisma.userScores.findUnique({ where: { id: BigInt(uid) }, select: { expTime: true } });
    if (row?.expTime && row.expTime > 0) return -1; // 有高级成绩，不是预备役
    const me = await prisma.user.findUnique({ where: { id: BigInt(uid) }, select: { createTime: true } });
    if (!me) return -1;
    const where = await reserveWhere();
    // 排序键 (createTime desc, id desc)：数排在自己前面的行数
    const before = await prisma.user.count({
      where: {
        ...where,
        OR: [
          { createTime: { gt: me.createTime } },
          { createTime: me.createTime, id: { gt: BigInt(uid) } },
        ],
      },
    });
    return before;
  }
  const where = await titleScoresWhere(t);
  if (!where) return -1;
  const row = await prisma.userScores.findUnique({ where: { id: BigInt(uid) } });
  if (!row?.expTime || !(row.expTime > 0)) return -1;
  // 总司令：仅雷界第一人本人（2026-10-19 改口径）
  const idx = TITLES.indexOf(t as (typeof TITLES)[number]);
  if (idx === 0) {
    return (await getThunderKingId()) === uid ? 0 : -1;
  }
  // 检验是否真在此军衔区间（同 titleScoresWhere 口径，升序 thresholds；
  // king 虽在区间内但已摘出为总司令，titleScoresWhere 的 id.notIn 已排除）
  const dist = getTitleDistribution();
  if (!dist.thresholds.length) return -1;
  const upper = idx < TITLES.length - 1 ? dist.thresholds[idx - 1] : Infinity;
  const lower = idx >= 2 ? dist.thresholds[idx - 2] : 0;
  if (row.expTime > upper || row.expTime <= lower) return -1;
  if ((await getThunderKingId()) === uid) return -1; // king 已摘出为总司令
  // 排序键 (expTime asc, id asc)：数排在自己前面的行数
  const before = await prisma.userScores.count({
    where: {
      ...where,
      OR: [{ expTime: { lt: row.expTime } }, { expTime: row.expTime, id: { lte: BigInt(uid) } }],
    },
  });
  return before;
}

/** 批量取全局高级时间名次（ROW_NUMBER 与军衔列表 exp_time 升序同口径；map 缺省 0）
 *  注意：rank 为 MySQL 保留字，别名须反引号 */
async function getUserSumRanksBatch(ids: bigint[]): Promise<Map<number, number>> {
  if (!ids.length) return new Map();
  // 名次口径与排行榜一致：封禁用户不参与（旧站 `Player_IsLive=1 and Player_Rank<>0`）
  const rows = await prisma.$queryRaw<
    { id: bigint; rank: bigint }[]
  >`SELECT id, \`rank\` FROM (
      SELECT s.id, ROW_NUMBER() OVER (ORDER BY s.exp_time ASC) AS \`rank\`
      FROM user_scores s JOIN \`user\` u ON u.id = s.id AND u.status = 0
      WHERE s.exp_time > 0
    ) r WHERE id IN (${Prisma.join(ids)})`;
  return new Map(rows.map((r) => [N(r.id), N(r.rank)]));
}

// ---------- 管理团队（移植 2008 版 Team/Index.asp：管理员 + 各自审核工作量） ----------

export interface TeamMember extends UserBrief {
  role: number;
  reviewCount: number;
  /** 军衔（2026-12-10 张老师要求：成员名后显示军衔徽章；与站内 TitleBadge 同口径评定） */
  title: string;
  /** 最近登录时间（Unix 秒；0=从未登录，user.last_login_time） */
  lastLoginTime: number;
}

async function getTeamImpl(): Promise<TeamMember[]> {
  const auths = await prisma.userAuth.findMany({
    where: { role: { in: [USER_ROLE.MANAGER, USER_ROLE.ADMINISTRATOR] } },
  });
  const teamIds = auths.map((a) => N(a.id));
  // 军衔（usersWithTitles：高级时间绝对阈值评定）与最近登录时间（2026-12-10 张老师要求）
  const [authors, titles, logins] = await Promise.all([
    usersByIds(teamIds),
    usersWithTitles(teamIds),
    prisma.user.findMany({
      where: { id: { in: teamIds.map(BigInt) } },
      select: { id: true, lastLoginTime: true },
    }),
  ]);
  const loginMap = new Map(logins.map((l) => [N(l.id), N(l.lastLoginTime ?? 0)]));
  // 2026-10-22 迁移收尾索引排查：审核量 count 改单条 GROUP BY；此前逐人 count，
  // 最大审核员 12.6 万条目扫 1.4s/人。
  // 2026-10-23 慢 SQL 巡检修正：Prisma groupBy 的 IN 列表让优化器弃用 (review_user,status)
  // 索引、改走 (status,…) 索引扫 30.8 万行且不覆盖 review_user（生产 1~3.5s/次）——
  // 改手写 SQL + FORCE INDEX 钉死覆盖索引（9 个区间 range 扫，毫秒级）
  const counts = await prisma.$queryRawUnsafe<{ review_user: bigint; c: bigint }[]>(
    `SELECT review_user, COUNT(*) c FROM video FORCE INDEX (video_review_user_status_idx)
     WHERE review_user IN (${auths.map((a) => a.id).join(",")}) AND status = ${VIDEO_STATUS.REVIEWED}
     GROUP BY review_user`,
  );
  const cntMap = new Map(counts.map((c) => [N(c.review_user), N(c.c)]));
  const members: TeamMember[] = auths.map((a) => ({
    ...(authors.get(N(a.id)) ?? { id: N(a.id), chineseName: "?", englishName: "", sex: 1 }),
    title: titles.get(N(a.id))?.title ?? "",
    lastLoginTime: loginMap.get(N(a.id)) ?? 0,
    role: a.role,
    reviewCount: cntMap.get(N(a.id)) ?? 0,
  }));
  return members.sort((x, y) => y.role - x.role || y.reviewCount - x.reviewCount);
}

// 2026-10-22：团队页低频变化，缓存 300s（大审核员 12.6 万条目覆盖扫描 ~1s，
// 没必要每次访问都跑）；缓存键 v3 起版（2026-12-10 行集新增 title / lastLoginTime 两字段）
const fetchTeam = unstable_cache(
  () => readMetric<TeamMember[]>("team", getTeamImpl, 600),
  ["team-v3"],
  { revalidate: 300 }
);

export async function getTeam(): Promise<TeamMember[]> {
  return fetchTeam();
}

/** 随机串门（移植 2008 版 Player/Random.asp：随机访问一个有成绩用户的地盘） */
export async function getRandomUserId(): Promise<number | null> {
  const where = { sumTime: { gt: 0 }, ...(await rankedOnly()) }; // 不串到封禁账号的地盘
  const total = await prisma.userScores.count({ where });
  if (!total) return null;
  const skip = Math.floor(Math.random() * total);
  const rows = await prisma.userScores.findMany({
    where,
    select: { id: true },
    orderBy: { sumTime: "asc" },
    skip,
    take: 1,
  });
  return rows.length ? N(rows[0].id) : null;
}

// ---------- 排行榜（2008 编排：一行展示全部级别成绩，2026-09-23 张老师要求） ----------

export interface RankingRow extends UserBrief {
  rank: number;
  /** 行流位置（页锚点+行序，2026-12-11 特邀改造时从 rank 拆出）：分页/页码推算专用——
   *  rank 已改为 CN 序位（海外行=0、中国玩家顺延跳号），不能再用于除法推页。
   *  仅 getRankingTable（雷界/NF/地区内页）回填；其他榜（进步等）无此字段，
   *  消费端一律 `seq ?? rank` 回退（地区内页 rank 未改=原语义） */
  seq?: number;
  /** 8 列成绩原始存储值（时间=ms，3bvs=×1000）；0 通常为无成绩，初级 3BV/s 有初级时间时为例外零纪录 */
  scores: Record<string, number>;
  /** 各级别成绩对应录像 id（sum 无录像=0） */
  videos: Record<string, number>;
  /** 主榜高级时间（军衔评定用；仅 NF 榜时与 scores.exp_time 不同，需额外回填） */
  overallExpTime?: number;
  /** 活跃度等级（1~6，lib/activity.ts；缺省=不渲染活跃度点） */
  act?: number;
  /** 活跃度 hover 气泡第二行文案（括号内文字，颜色与 act 对应） */
  actTip?: string;
}

/**
 * 全级别排行表（移植 2008 版 Ranking_All：按 By 列排序，其余列随行带出）
 * @param by   排序列（beg_time…sum_3bvs；2026-11-10 增 act=7 日活跃值）
 * @param nf   true 走 NF（无标雷）成绩表
 * @param area 限定地区（地区榜内页用）
 */
/** 全国/雷界排行表（2026-12-17 张老师扩展）：第一页（无地区过滤、非「加载更多」批量）
 *  走 home_board 快照——请求路径零重 SQL + Redis L1 零连接池；行龄 10min 后台串行重算。
 *  area（地区内页）/take（「加载更多」批量）/page>1 保持原路径。 */
export async function getRankingTable(
  by: RankingBy,
  nf: boolean,
  page: number,
  area?: string,
  /** 本批行数（2026-10-14「加载更多」递增批量）：skip 恒按 RANKING_PAGESIZE 页锚点，take 才是行数 */
  take?: number
): Promise<{ rows: RankingRow[]; total: number; pageSize: number }> {
  if (page === 1 && !area && take === undefined) {
    return boardSnapshot(`rk-all:${by}:${nf}`, () => getRankingTableImpl(by, nf, 1));
  }
  return getRankingTableImpl(by, nf, page, area, take);
}

async function getRankingTableImpl(
  by: RankingBy,
  nf: boolean,
  page: number,
  area?: string,
  take?: number
): Promise<{ rows: RankingRow[]; total: number; pageSize: number }> {
  const { level, order } = byLevelOrder(by);
  const size = take ?? RANKING_PAGESIZE;
  // act 列（2026-11-10 地区内页「活跃」排序）：数据源切 user_activity_snapshot
  // （7 日活跃值>0 才上榜，按活跃值降序、同值 id 升序——与活跃榜 ORDER_BY.act 同款），
  // 其余列仍走 user_scores(_nf) 成绩字段；nf 与 act 互斥（parseRankingBy 层不产生组合，
  // 防御性归退 sum_time）
  if (level === "act") nf = false;
  // act 虚拟级别不落成绩表字段映射（上面已切快照表分支）
  const field = SCORE_FIELD(level === "act" ? "sum" : level, order);
  const table = userScoresTable(nf);
  const ranked = await rankedOnly();
  // 地区人口（2026-10-14）：act 列同样限定该地区注册用户
  const areaUsers = area
    ? await prisma.user.findMany({ where: { area, ...ACTIVE_USER }, select: { id: true } })
    : null;
  let total: number;
  let rows: Record<string, bigint | number | null>[];
  if (level === "act") {
    const baseWhere = { userId: { in: (areaUsers ?? []).map((u) => u.id) }, activePoints: { gt: 0 } };
    total = await prisma.userActivitySnapshot.count({ where: baseWhere });
    rows = (await prisma.userActivitySnapshot.findMany({
      where: baseWhere,
      orderBy: [{ activePoints: "desc" }, { userId: "asc" }],
      select: { userId: true, activePoints: true },
      skip: (page - 1) * RANKING_PAGESIZE, // 页锚点恒按 base 20（页码语义不变）
      take: size,
    })) as unknown as Record<string, bigint | number | null>[];
  } else {
    const idsWhere: Record<string, unknown> = {
      [field]: { gt: 0 },
      ...ranked,
      ...(areaUsers ? { id: { in: areaUsers.map((u) => u.id) } } : {}),
    };
    total = await table.count({ where: idsWhere });
    rows = await table.findMany({
      where: idsWhere,
      orderBy: { [field]: ORDER_DIRECTION[order] },
      skip: (page - 1) * RANKING_PAGESIZE, // 页锚点恒按 base 20（页码语义不变）
      take: size, // 本批行数（「加载更多」递增批量可 > 20）
    });
  }
  // act 列行主键在 userId（快照表），其余在 id（成绩表）——归一成 id 列表
  const rowIds = rows.map((r) => N((r as { id?: bigint | number; userId?: bigint | number }).userId ?? (r as { id: bigint | number }).id));
  const authors = await usersByIds(rowIds);
  // act 列：仅快照内有成绩的用户在榜（LEFT JOIN 语义），成绩列仍要主表回填 → 单独批量取
  const scoreRows =
    level === "act"
      ? await prisma.userScores.findMany({ where: { id: { in: rowIds.map((v) => BigInt(v)) } } })
      : rows;
  // NF 榜：军衔按主榜高级时间评定（与榜单口径无关），需额外回填主榜 exp_time（2026-10-13 SUB 制）
  const overall = nf
    ? new Map(
        (
          await prisma.userScores.findMany({
            where: { id: { in: rowIds.map((v) => BigInt(v)) } },
            select: { id: true, expTime: true },
          })
        ).map((s) => [N(s.id), N(s.expTime)])
      )
    : null;
  // 活跃值（2026-11-10 张老师要求）：**任何排序都带出**——地区内页活跃列常驻，
  // 不能只在 by=act 时有值（切列后龚浩然们的活跃值变「-」）；按行批量点查快照表
  const actMap = await getActPoints(rowIds);
  const scoreRecById = new Map(scoreRows.map((s) => [N(s.id), s as unknown as Record<string, bigint | number | null>]));
  // CN 序位（2026-12-11「特邀选手」口径，张老师定）：全国主榜名次只在中国玩家间累计——
  // 海外玩家（area=海外 或 country 非空非 CN）行保留展示但 rank=0（渲染层名次格显「—」
  // + 名字旁特邀徽章），中国玩家名次顺延。口径与榜单行序完全一致：更好者计数含
  // 「同分同向 id」边界（同 getRankOfUsers 注释的 (field,id) 二级索引序），计数对象
  // 只数中国玩家（ub.status=0 与主查询 notIn banned 同源同义）。
  // 地区内页（area 传入）不受影响：海外是地区榜正常条目，保持原 rank。
  let cnRanks: Map<number, number> | null = null;
  if (!area) {
    const ids = rowIds.filter((i) => Number.isInteger(i) && i > 0).join(",");
    if (level === "act") {
      // act 排序：active_points 降序、同值 user_id 升序 → 更好者 = 分更高 或 同分 id 更小
      cnRanks = await cnRanksByMetric(ids, "active_points", "user_activity_snapshot", "user_id", "DESC", "ASC");
    } else {
      const col = assertIdent(`${level}_${order === "time" ? "time" : "3bvs"}`); // raw SQL 用 snake_case 列名
      const tbl = assertIdent(nf ? "user_scores_nf" : "user_scores");
      // time 越小越好、3bvs 越大越好；同分 id 与 col 同向（原相关子查询 cmp 复用同语义）
      cnRanks = await cnRanksByMetric(
        ids, col, tbl, "id",
        order === "time" ? "ASC" : "DESC",
        order === "time" ? "ASC" : "DESC"
      );
    }
  }
  const result: RankingRow[] = rows.map((r, i) => {
    const uid = rowIds[i];
    const rec =
      level === "act"
        ? (scoreRecById.get(uid) ?? ({} as Record<string, bigint | number | null>))
        : (r as unknown as Record<string, bigint | number | null>);
    const brief = authors.get(uid) ?? { id: uid, chineseName: "?", englishName: "", sex: 1 };
    const scores: Record<string, number> = {};
    const videos: Record<string, number> = {};
    for (const b of RANKING_BYS) {
      if (b === "act") {
        // 活跃值任何排序都带出（actMap 批量点查）；0=近 7 日无活跃，渲染端显示「-」
        scores[b] = actMap.get(uid) ?? 0;
        videos[b] = 0;
        continue;
      }
      const lo = byLevelOrder(b);
      scores[b] = N(rec[SCORE_FIELD(lo.level === "act" ? "sum" : lo.level, lo.order)] as number);
      videos[b] = lo.level === "sum" ? 0 : N(rec[VIDEO_FIELD(lo.level === "act" ? "sum" : lo.level, lo.order)] as bigint);
    }
    return {
      ...brief,
      // 全国主榜：CN 序位（海外行=0，渲染层显「—」+特邀徽章）；批量 SQL 漏行兜底原名义名次
      rank: cnRanks ? (cnRanks.get(uid) ?? (page - 1) * RANKING_PAGESIZE + i + 1) : (page - 1) * RANKING_PAGESIZE + i + 1,
      // 行流位置（原 rank 语义）：分页推算专用，恒不跳号
      seq: (page - 1) * RANKING_PAGESIZE + i + 1,
      scores,
      videos,
      ...(overall ? { overallExpTime: overall.get(uid) ?? 0 } : null),
    };
  });
  // 活跃度（2026-11-04 张老师需求）：性别标记后彩点 + 气泡第二行，随当页实时计算
  const acts = await activityInfo(result.map((r) => r.id));
  for (const r of result) {
    const a = acts.get(r.id);
    if (a) {
      r.act = a.act;
      r.actTip = a.tip;
    }
  }
  return { rows: result, total, pageSize: RANKING_PAGESIZE };
}

/** 雷界排行（总计时间）第一人 id：旧版称号「雷帝」判定用。
 *  特邀选手口径（2026-12-11 张老师定）：海外玩家不占 CN 名次，也不拿「雷帝」称号——
 *  改 raw SQL JOIN user 加中国过滤（原 findMany 无 tie-break 语义保持不变）。 */
export async function getFirstRankedUserId(nf = false): Promise<number | null> {
  const tbl = assertIdent(nf ? "user_scores_nf" : "user_scores");
  const rows = await prisma.$queryRawUnsafe<{ id: bigint }[]>(
    `SELECT s.id FROM ${tbl} s
     JOIN \`user\` u ON u.id = s.id AND u.status = 0
       AND NOT ${OVERSEAS_SQL_CHK("u.area", "u.country")}
     WHERE s.sum_time > 0
     ORDER BY s.sum_time ASC LIMIT 1`,
    AREA_OVERSEAS
  );
  return rows.length ? N(rows[0].id) : null;
}

/** 按中文姓名精确查找用户 id（「我在哪里」查找定位，移植 2008 版 Goto） */
export async function findUserByName(name: string): Promise<number | null> {
  const u = await prisma.user.findFirst({ where: { chineseName: name }, select: { id: true } });
  return u ? N(u.id) : null;
}

/** 排行榜搜索框模糊匹配推荐（2026-09-24 张老师要求）：中文姓名前缀→包含，
 *  英文名前缀兜底；纯数字按 ID 精确匹配（输入完整 ID 实时推荐该玩家）。
 *  2026-10-28 张老师要求：多个候选默认按**全国排行（总计时间榜）名次升序**——
 *  排名高的在前（张/李等大姓候选多时，强者优先比 id 序更好找）；未上榜（无总计成绩）
 *  的沉底按 id 升序。改走 LEFT JOIN user_scores 单条 raw SQL（值全 ? 占位 +
 *  escapeLike 转义，LIMIT 为本函数 clamp 后的整数直插，无注入面；user 3.5 万行
 *  LIKE 全扫数毫秒，与原 Prisma contains 同量级）。
 *
 *  @param enContains 英文名是否额外做**包含**匹配（2026-12-10 张老师定「用包含」）：
 *   英文站用户按名（拼音）搜人时，英文名只匹配开头会漏——「Zhang Shen Jia」只有打
 *   zhang 才出得来，打 shen jia 搜不到（实测某前缀：仅开头 18 人 / 含包含 27 人）。
 *   ⚠️ **默认 false，语义与改造前逐字节等价**——本函数被三处共用：排行榜下拉
 *   （/api/ranking/search，英文站传 true）与全站搜索（/api/global-search 两处，不传）。
 *   全站搜索结果有跨语言共享的内存缓存（cacheKey 不含语言），所以不能在函数内默认打开，
 *   必须由明确知道语言、且无共享缓存的调用方按需开启。 */
export async function searchUsers(q: string, limit = 8, enContains = false): Promise<UserBrief[]> {
  const kw = q.trim();
  if (!kw) return [];
  const take = Math.max(1, Math.min(12, limit));
  if (/^\d+$/.test(kw)) {
    // ID 精确匹配（张老师要求：不按前缀）——至多一行，排序无意义，保留轻量查询
    const rows = await prisma.user.findMany({
      where: { id: BigInt(kw), ...ACTIVE_USER }, // 榜单搜索：封禁账号不在榜，不出现在推荐里
      select: { id: true, chineseName: true, englishName: true, sex: true },
      take: 1,
    });
    return rows.map((r) => ({ id: N(r.id), chineseName: r.chineseName, englishName: r.englishName, sex: r.sex }));
  }
  // 姓名模糊匹配：中文前缀 / 中文包含 / 英文前缀 / 英文包含（仅 enContains）；
  // 排序＝上榜者按 sum_time 升序（全国总计时间榜名次序）→ 未上榜者沉底按 id 升序。
  // ⚠️ 第 4 条件靠**参数值**开关而不是改 SQL 文本：模板串保持零新增插值（raw SQL 护栏
  //    的「动态调用点」计数不变），也没有把开关逻辑写进 SQL 的余地。关闭时第 4 个参数
  //    与第 3 个相同（en LIKE 'kw%' OR en LIKE 'kw%' ≡ 原逻辑），开启时为 '%kw%'。
  const cnPrefix = `${escapeLike(kw)}%`;
  const enPrefix = `${escapeLike(kw)}%`;
  const rows = await prisma.$queryRawUnsafe<{ id: bigint; chinese_name: string; english_name: string; sex: number }[]>(
    `SELECT u.id, u.chinese_name, u.english_name, u.sex
     FROM user u
     LEFT JOIN user_scores s ON s.id = u.id
     WHERE u.status = 0
       AND (u.chinese_name LIKE ? OR u.chinese_name LIKE ? OR u.english_name LIKE ? OR u.english_name LIKE ?)
     ORDER BY CASE WHEN s.sum_time IS NULL OR s.sum_time <= 0 THEN 1 ELSE 0 END,
              s.sum_time ASC, u.id ASC
     LIMIT ${take}`,
    cnPrefix,
    `%${escapeLike(kw)}%`,
    enPrefix,
    enContains ? `%${escapeLike(kw)}%` : enPrefix
  );
  return rows.map((r) => ({ id: N(r.id), chineseName: r.chinese_name, englishName: r.english_name, sex: r.sex }));
}

// （getUserSumRank 每日一星卡专用，已随每日一星于 2026-10-13 移除）

// ---------- 地区榜（移植 2008 版 Ranking_Area + Ranking_Area_Refresh 公式实时计算） ----------
// Area_Power = Σ(全国有成绩人数 − 个人名次)；Area_Players = 人数 + 0.0001×平均名次（排序微调）
// 活跃人数＝该地区近 30 天内登录过的人数（user.last_login_time 为 Unix 秒，2026-10-13 新增）
// 榜序类型 AreaOrder 与表头定义在 lib/config（服务端与客户端共用），此处只做查询

export interface AreaRow {
  area: string;
  players: number;
  /** 近 30 天登录过的人数（含无成绩用户） */
  active: number;
  bestRank: number;
  power: number;
  /** 活跃指数（area_activity 落盘表，每小时重算；2026-11-02 张老师需求） */
  activity: number;
  /** 近 7 日练习完成盘数（落盘表快照，hover 气泡展示用；2026-11-06 张老师定改按完成口径） */
  wins7d: number;
  /** 近 7 日上传录像数（落盘表快照，hover 气泡展示用） */
  videos7d: number;
  bestId: number;
  bestName: string;
  /** 领军人物英文名（hover 气泡「姓名（英文名）#ID」用，2026-10-29） */
  bestEnglishName: string;
  bestExpTime: number;
  bestSumTime: number;
  bestSex: number;
  /** 领军人物缺位（地区内无人 7 日活跃值>0；bestId=0、bestName=「无」，2026-11-09 晚统一口径） */
  noActiveLeader: boolean;
  /** 战力领军（2026-11-10 张老师改口径：领军人物随排序切换——战力指数排行时=该地区
   *  全国名次最高者，不管活跃；即 ranked CTE 的 MIN(rk)，与 bestRank 同源） */
  powerLeadId: number;
  powerLeadName: string;
  powerLeadEnglishName: string;
  powerLeadExpTime: number;
  powerLeadSumTime: number;
  powerLeadSex: number;
}


async function getAreaRankingImpl(order: AreaOrder = "activity"): Promise<AreaRow[]> {
  const orderBy =
    order === "players"
      ? "players + 0.0001 * a.avg_rank DESC"
      : order === "active"
        ? "active DESC, a.power DESC"
        : order === "best"
          ? "best_rank ASC"
          : order === "activity"
            ? "act_score DESC, a.power DESC"
            : "power DESC";
  // 2026-11-16 张老师定：领军人物排行=按各地区领军人物的全国排名排——领军人物即
  // 全国名次最高者（powerLead*），榜序按 best_rank ASC。
  // 「领军人物」表头排序键=领军人物全国名次（best_rank，全区无人上榜的行不存在）
  const rows = await prisma.$queryRawUnsafe<
    {
      area: string;
      players: bigint;
      active: bigint;
      best_rank: bigint;
      power: bigint;
      act_score: bigint;
      wins_7d: bigint;
      videos_7d: bigint;
      best_id: bigint;
      best_name: string;
      best_english_name: string;
      best_exp_time: number;
      best_sum_time: number;
      best_sex: number;
      abest_rank: bigint;
      abest_id: bigint;
      abest_name: string;
      abest_english_name: string;
      abest_exp_time: number;
      abest_sum_time: number;
      abest_sex: number;
    }[]
  >(
    `WITH ranked AS (
        SELECT s.id, u.area,
              ROW_NUMBER() OVER (ORDER BY s.sum_time ASC) rk,
              COUNT(*) OVER () total
       FROM user_scores s JOIN user u ON u.id = s.id
       WHERE s.sum_time > 0 AND u.status = 0 AND u.area <> '' AND u.area NOT LIKE '%&%'
     ),
     ranked_act AS (
       SELECT ra.id, ra.area, ra.rk,
              ROW_NUMBER() OVER (PARTITION BY ra.area ORDER BY ra.rk ASC) ark
       FROM ranked ra
       JOIN user_activity_snapshot s2 ON s2.user_id = ra.id AND s2.active_points > 0
     ),
     agg AS (
       SELECT area, COUNT(*) players, ROUND(AVG(rk)) avg_rank, MIN(rk) best_rank,
              SUM(total - rk) power
       FROM ranked GROUP BY area
     ),
     act AS (
       SELECT u.area, COUNT(*) active
       FROM user u
       WHERE u.status = 0
         AND u.last_login_time > UNIX_TIMESTAMP() - 30 * 86400
         AND u.area <> '' AND u.area NOT LIKE '%&%'
       GROUP BY u.area
     )
     SELECT a.area, a.players, COALESCE(v.active, 0) active, a.best_rank, a.power,
            COALESCE(aa.score, 0) act_score, COALESCE(aa.wins_7d, 0) wins_7d,
            COALESCE(aa.videos_7d, 0) videos_7d,
            r.id best_id, u.chinese_name best_name, u.english_name best_english_name,
            s.exp_time best_exp_time, s.sum_time best_sum_time, u.sex best_sex,
            CAST(COALESCE(ar.ark, 0) AS UNSIGNED) abest_rank,
            CAST(COALESCE(ar.id, 0) AS UNSIGNED) abest_id,
            COALESCE(u3.chinese_name, '无') abest_name,
            COALESCE(u3.english_name, '') abest_english_name,
            CAST(COALESCE(s3.exp_time, 0) AS UNSIGNED) abest_exp_time,
            CAST(COALESCE(s3.sum_time, 0) AS UNSIGNED) abest_sum_time,
            COALESCE(u3.sex, 0) abest_sex
     FROM agg a
     JOIN ranked r ON r.area = a.area AND r.rk = a.best_rank
     JOIN user u ON u.id = r.id
     JOIN user_scores s ON s.id = r.id
     LEFT JOIN act v ON v.area = a.area
     LEFT JOIN area_activity aa ON aa.area = a.area
     LEFT JOIN ranked_act ar ON ar.area = a.area AND ar.ark = 1
     LEFT JOIN user u3 ON u3.id = ar.id
     LEFT JOIN user_scores s3 ON s3.id = ar.id
     ORDER BY ${orderBy}`,
  );
  return rows.map((r) => ({
    area: r.area,
    players: N(r.players),
    active: N(r.active),
    bestRank: N(r.best_rank),
    power: N(r.power),
    activity: N(r.act_score),
    wins7d: N(r.wins_7d),
    videos7d: N(r.videos_7d),
    bestId: N(r.abest_id),
    bestName: r.abest_name,
    bestEnglishName: r.abest_english_name,
    // ⚠️ abest_exp_time/abest_sum_time 是 CAST(... AS UNSIGNED)——$queryRaw 返回
    // BigInt（类型标注 number 是假的），裸传进 unstable_cache 值会让 Next 落盘
    // JSON.stringify 抛「Do not know how to serialize a BigInt」→ 条目永远无法
    // 持久化 → 地区榜每次渲染都重算 4.6s 窗口聚合 + 慢性 unhandledRejection
    // （2026-12-12 排查实证，23:1x 修复）。其余 CAST AS UNSIGNED 字段本就过 N()。
    bestExpTime: N(r.abest_exp_time),
    bestSumTime: N(r.abest_sum_time),
    bestSex: r.abest_sex,
    noActiveLeader: N(r.abest_id) === 0,
    powerLeadId: N(r.best_id),
    powerLeadName: r.best_name,
    powerLeadEnglishName: r.best_english_name,
    powerLeadExpTime: r.best_exp_time,
    powerLeadSumTime: r.best_sum_time,
    powerLeadSex: r.best_sex,
  }));
}

// 2026-10-15 性能审计：/area 每次请求跑全量窗口聚合（user_scores 3.5 万行 × JOIN user
// × 30 天活跃子查询），地区榜一天变不了几次，缓存 5 分钟（按 order 参数分键）
// 2026-10-15 海外条目：地区榜含「海外」（张老师同日改主意——海外也进地区榜表），
// 查询恢复不含排除；缓存键升 v3
// 2026-11-02 活跃指数：LEFT JOIN area_activity 落盘表（每小时重算，见 lib/areaactivity.ts），
// 缓存键升 v4
// 2026-11-06 气泡练习数改完成口径（wins_7d），缓存键升 v5
// 2026-11-09 领军人物口径随排序切换（战力=历史第一，其余=活跃最高名次/「无」），
// 缓存键升 v6
// 2026-11-09 晚 领军人物统一口径：7 日活跃值>0（user_activity_snapshot）的上榜者中
// 全国名次最高者，不再随排序切换（战力排序也是活跃领军），缓存键升 v7
// 2026-11-10 领军人物改回随排序切换（张老师：战力指数排行时领军应为该地区排行第一名，
// 不管活跃不活跃）——战力=全国名次最高（best_*，数据本就在 SELECT 里，仅透出），
// 其余（活跃指数/领军表头）=活跃领军；缓存键升 v8
// 2026-11-16 张老师定：领军人物排行=按各地区领军人物的全国排名排——领军恒为全国
// 名次最高者（powerLead*），表头排序键切 best_rank ASC；缓存键升 v9
const fetchAreaRanking = unstable_cache(getAreaRankingImpl, ["area-ranking-v9"], {
  revalidate: 300,
});

/** 地区榜（2026-12-17 张老师扩展）：整表快照（原 unstable_cache 1h 保留在 impl，
 *  快照行龄 10min 后台串行重算——泵内 compute 命中 impl 热缓存，重算近零成本）。 */
export async function getAreaRanking(order: AreaOrder = "activity"): Promise<AreaRow[]> {
  return boardSnapshot(`rk-area:${order}`, () => fetchAreaRanking(order));
}

/** 用户全国排名 + 省份排名（用户主页军衔徽章上方展示，09-23 晚张老师要求） */
export interface UserRanks {
  /** 名次（2026-12-11 特邀选手口径，张老师定）：中国玩家=CN 序位（只数中国玩家，
   *  海外选手不占位）；海外玩家=同国序位（country 相同者中名次）；country 为空的
   *  海外玩家=0（展示层回落「海外玩家」灰标）。不再读落盘表的全站 ROW_NUMBER */
  national: number;
  /** 国家码（CN=中国玩家；海外玩家为其 country 码，展示层映射国名文案） */
  country: string;
  area: string; // 军区名（用于文案）
  areaPos: number | null; // 省份名次（无军区/多地区为 null）
}

async function getUserRanksImpl(userId: number): Promise<UserRanks | null> {
  // 2026-10-22 名次落盘：user_rank 表（触发点增量维护 + 每日 00:05 重建兜底，见 lib/userrank.ts）。
  // 2026-12-11 特邀选手口径：area/area_pos（地区名次，含「海外」条目）照旧读落盘表；
  //   national 改读取层现算——落盘表是含海外的全站 ROW_NUMBER，与「排除海外/按国排序」
  //   新口径不同构；单条 count 索引区间计数毫秒级（替代全表窗口的是它自己，600s 缓存兜频率）。
  let rows = await prisma.$queryRaw<{ national: number; area: string; area_pos: number | null }[]>`
    SELECT national, area, area_pos FROM user_rank WHERE id = ${userId}`;
  if (!rows.length) {
    // 自愈兜底：该用户确实在榜却无落盘行（同步管线整表重写 user_scores 后漂移/表刚上线）→ 全量重建一次
    const ranked = await prisma.$queryRaw<unknown[]>`
      SELECT 1 x FROM user_scores s JOIN user u ON u.id = s.id
      WHERE s.id = ${userId} AND s.sum_time > 0 AND u.status = 0`;
    if (ranked.length) {
      await rebuildUserRanksOnce();
      rows = await prisma.$queryRaw<{ national: number; area: string; area_pos: number | null }[]>`
        SELECT national, area, area_pos FROM user_rank WHERE id = ${userId}`;
    }
  }
  if (!rows.length) return null;
  // 身份判定（与 OVERSEAS_SQL_CHK 同口径）：area=海外 或 country 非空非 CN
  const idRows = await prisma.$queryRaw<{ area: string; country: string }[]>`
    SELECT area, IFNULL(country,'') country FROM user WHERE id = ${userId}`;
  const uArea = idRows[0]?.area ?? "";
  const country = idRows[0]?.country ?? "";
  const isOverseas = uArea === AREA_OVERSEAS || (country !== "" && country !== "CN");
  // 名次现算（更好者计数，平序 (sum_time,id) 与落盘表/主榜完全同向；
  // user_rank 有行 = 在榜（status=0 且 sum_time>0），此处为防御性再判）
  let national = 0;
  const stRows = await prisma.$queryRaw<{ st: number }[]>`
    SELECT sum_time st FROM user_scores WHERE id = ${userId} AND sum_time > 0`;
  const sumTime = Number(stRows[0]?.st ?? 0);
  if (sumTime > 0) {
    if (!isOverseas) {
      // 中国玩家：CN 序位——只数中国玩家（海外选手不占位，与主榜 CN 序位同口径）
      const p = await prisma.$queryRaw<{ p: bigint }[]>`
        SELECT COUNT(*) + 1 p FROM user_scores s JOIN user u ON u.id = s.id
        WHERE s.sum_time > 0 AND u.status = 0
          AND u.area <> ${AREA_OVERSEAS} AND (IFNULL(u.country,'') = '' OR IFNULL(u.country,'') = 'CN')
          AND (s.sum_time < ${sumTime} OR (s.sum_time = ${sumTime} AND s.id < ${userId}))`;
      national = Number(p[0].p);
    } else if (country) {
      // 海外玩家：同国序位（country 相同者中名次；country 空保持 0）
      const p = await prisma.$queryRaw<{ p: bigint }[]>`
        SELECT COUNT(*) + 1 p FROM user_scores s JOIN user u ON u.id = s.id
        WHERE s.sum_time > 0 AND u.status = 0 AND u.country = ${country}
          AND (s.sum_time < ${sumTime} OR (s.sum_time = ${sumTime} AND s.id < ${userId}))`;
      national = Number(p[0].p);
    }
  }
  return {
    national,
    country: isOverseas ? country : "CN",
    area: rows[0].area,
    areaPos: rows[0].area_pos === null ? null : Number(rows[0].area_pos),
  };
}

// 2026-10-15 性能审计：用户主页每次浏览都跑一次全量 ROW_NUMBER 窗口（3.5 万行 ×2 CTE），
// 而名次只在有人出成绩时变化——按用户 id 分键缓存 10 分钟（userId 自动并入缓存键）
// 2026-10-15 海外名次：arear 恢复含「海外」，缓存键升 v3
// 2026-12-11 特邀选手口径：national 语义改 CN 序位/同国序位（见 UserRanks），缓存键升 v4
const fetchUserRanks = unstable_cache(getUserRanksImpl, ["user-ranks-v4"], { revalidate: 600 });

export async function getUserRanks(userId: number): Promise<UserRanks | null> {
  return fetchUserRanks(userId);
}

// ---------- 3BV 收集（2026-10-13 张老师方案：个人主页侧栏「3BV 收集」版块） ----------

/**
 * 各级别 3BV 收集区间（level_3bv_range 表，3 行小表，读取亚毫秒）。
 * 区间 = 站内已通过（status=REVIEWED）录像的 board_3bv 实际上下限，只扩不缩
 * （审核通过时在 lib/review.ts 同事务扩边）。
 * 2026-10-14 张老师：按现行排行规则收敛统计区间——下限钳到 LEVEL_MIN_3BV
 * （初 2 / 中 30 / 高 100），中级 <30、高级 <100 不再统计完成度；
 * 库里的行「只扩不缩」可能留着更低的下限，读取时钳（self-heal 补种同样钳）。
 * 2026-10-22 张老师：初级上限抬到理论最大值 54（8×8 非雷格全为孤立数字格），
 * 50/52/53 数学不可达（推导见 config.LEVEL_MAX_3BV），站内实际数据顶格 51 属
 * 「角上单 0」极限盘；库里的 max_3bv 只跟实际录像走（当前 51），读取时抬到理论值，
 * 54 被收集时 review.ts 扩边自然接上。50/52/53 三个不可达值在 BbvCollection
 * 格子墙单独渲染死格（不做收集目标），BV 榜分母按可达值个数计（见 bvDenoms）。
 * 仅初级——中/高级不做理论抬升（实际顶格 133/271 远低于理论值，抬了分母虚高）。
 * 缺行时从已通过录像现算并补种（自愈：兼容生产首次部署空表；主键幂等，
 * 并发补种最坏只是多跑一次现算）。
 */
export async function getLevel3bvRanges(): Promise<
  Partial<Record<VideoLevel, { min: number; max: number }>>
> {
  const rows = await prisma.level3bvRange.findMany();
  const out: Partial<Record<VideoLevel, { min: number; max: number }>> = {};
  for (const r of rows) {
    const level = r.level as VideoLevel;
    const min = Math.max(r.min3bv, LEVEL_MIN_3BV[level]);
    // 上限按级别定义抬到理论最大（2026-10-22，仅初级 54）：初级实际顶格 51，
    // 理论最大 54 留出收集目标位，54 被收集时 review.ts 扩边自然接上；
    // 中/高级无 LEVEL_MAX_3BV 定义，上限仍随实际数据走
    const theoryMax = LEVEL_MAX_3BV[level];
    const max = theoryMax ? Math.max(r.max3bv, theoryMax) : r.max3bv;
    if (min <= max) out[level] = { min, max };
  }

  const missing = VIDEO_LEVELS.filter((l) => !out[l]);
  if (missing.length) {
    // 现算全站已通过录像的实际上下限（仅首次/缺行时跑一次）
    const agg = await prisma.$queryRaw<{ level: string; mn: number; mx: number }[]>`
      SELECT v.level, MIN(vi.board_3bv) AS mn, MAX(vi.board_3bv) AS mx
      FROM video v JOIN video_info vi ON vi.id = v.id
      WHERE v.status = ${VIDEO_STATUS.REVIEWED}
      GROUP BY v.level`;
    const now = BigInt(Math.floor(Date.now() / 1000));
    for (const a of agg) {
      const level = a.level as VideoLevel;
      if (!missing.includes(level)) continue;
      const min = Math.max(N(a.mn), LEVEL_MIN_3BV[level]);
      const theoryMax = LEVEL_MAX_3BV[level];
      const max = theoryMax ? Math.max(N(a.mx), theoryMax) : N(a.mx);
      if (min > max) continue; // 该级别全部低于统计下限，不出区间（侧栏该级整行隐藏）
      await prisma.level3bvRange.upsert({
        where: { level },
        create: { level, min3bv: min, max3bv: max, createTime: now, updateTime: now },
        update: {},
      });
      out[level] = { min, max };
    }
  }
  return out;
}

/** 「3BV / PB」单格：某级别某 3BV 的录像数 + 最好成绩（该 3BV 最快那盘） */
export interface BbvCell {
  /** 该 3BV 的录像数（≥1） */
  n: number;
  /** 最好成绩用时（毫秒）——该 3BV 内 real_time 最小者 */
  bestTime: number;
  /** 最好成绩录像 id */
  bestVideo: number;
  /** 时间评级（SSS~F，含 +/-）。口径＝该盘 3BV/s 在它自己所属「级别 × 模式(NF/FL)」
   *  基准组内的分位等级（与录像详情页雷达「速度」轴同算法、同一份 video_metric_dist）；
   *  "?" ＝ 该组基准样本不足（<MIN_DIST_SIZE）或该 3BV 低于 3BV/s 计分限界（成绩不承认） */
  grade: string;
}

/**
 * 用户已收集的 3BV 集合（按级别分组的不同 board_3bv）。
 * 2026-10-28 张老师：待审（status=10）录像也计入收集——口径放宽为 v.status<>0
 * （与前台可见性「上传即可见」同语义）：待审即点亮收集格、参与最好成绩评比；
 * 单独屏蔽（0）仍不计入，封禁连坐盘（0 且本人未封）按 2026-10-16 口径保留。
 * ⚠️ 仅收集墙（分子）放宽；BV 收集榜 fetchBvCollection 与分母 level_3bv_range
 *    仍只认过审（区间只扩不缩，防假纪录盘污染格子墙范围，见 review.ts 扩边）。
 * 2026-10-27 张老师改「3BV / PB」：每格除录像数外，还要给**该 3BV 最好成绩的录像**
 * （real_time 最小，同分取 id 小者）+ 它的**时间评级**（格子底色按评级渲染）。
 * 气泡里保留「共X个录像，点击查看」（2026-10-20 张老师要求）；点击仍进定向列表
 * /video?author=..&level=..&3bv=..&order=time。
 * 2026-10-14 张老师：按现行排行规则收敛——低于 LEVEL_MIN_3BV（初 2 / 中 30 / 高 100）
 * 的 3BV 不计入收集（CASE 按级别取下限，与 BV 榜 fetchBvCollection 同口径）。
 * 走 video 表 (user, level) 索引 + video_info/user 主键 join，全站最重用户（5k+ 盘）毫秒级。
 *
 * ⚠️ 评级坑（2026-10-27）：初级 3BV=2..9 的收集格虽然计入完成度，但 3BV 低于
 *    MIN_3BV_FOR_3BVS（初 10 / 中 4 / 高 4）成绩不被承认（列表显示删除线），
 *    若照算 bvs 会被 0.09s 的极短局顶成 SSS；这些格评级一律给 "?"。
 */
export async function getUser3bvCollection(
  userId: number
): Promise<Record<VideoLevel, Map<number, BbvCell>>> {
  // 窗口函数一次取齐：每 (级别, 3BV) 的行数 + 该组最快那行（rn=1）
  const rows = await prisma.$queryRaw<
    { level: string; b3bv: number; n: bigint; rt: number; vid: bigint; noflag: number }[]
  >`
    SELECT t.level, t.b3bv, t.n, t.rt, t.vid, t.noflag FROM (
      SELECT v.level, vi.board_3bv AS b3bv, vi.real_time AS rt, v.id AS vid, vi.noflag AS noflag,
             COUNT(*) OVER (PARTITION BY v.level, vi.board_3bv) AS n,
             ROW_NUMBER() OVER (PARTITION BY v.level, vi.board_3bv
                                ORDER BY vi.real_time ASC, v.id ASC) AS rn
      FROM video v JOIN video_info vi ON vi.id = v.id
        JOIN \`user\` u ON u.id = v.user
      WHERE v.user = ${BigInt(userId)}
        -- 收集口径（2026-10-28 张老师）：待审 10 也算收集——<>0 与前台可见性同语义；
        -- 封禁连坐盘（0 且本人未封）按 2026-10-16 口径保留（审核通过的合法历史成绩）
        AND (v.status <> ${VIDEO_STATUS.BANNED} OR (v.status = ${VIDEO_STATUS.BANNED} AND u.status <> 0))
        AND vi.board_3bv >= CASE v.level
          WHEN 'beg' THEN ${LEVEL_MIN_3BV.beg}
          WHEN 'int' THEN ${LEVEL_MIN_3BV.int}
          ELSE ${LEVEL_MIN_3BV.exp} END
    ) t
    WHERE t.rn = 1`;

  // 分位基准：级别 × 模式 全组行（bucket=-1），bvs 的 9 档边界
  const distRows = await prisma.videoMetricDist.findMany({
    where: { bucket: DIST_BUCKET_ALL },
    select: { level: true, noflag: true, size: true, bvs: true },
  });
  const dists = new Map<string, number[]>();
  for (const d of distRows) {
    if (d.size < MIN_DIST_SIZE) continue;
    dists.set(
      `${d.level}:${d.noflag ? 1 : 0}`,
      d.bvs.split(",").filter((s) => s !== "").map(Number)
    );
  }

  const out: Record<VideoLevel, Map<number, BbvCell>> = {
    beg: new Map(),
    int: new Map(),
    exp: new Map(),
  };
  for (const r of rows) {
    const level = r.level as VideoLevel;
    if (!out[level]) continue;
    const scoreable = r.b3bv >= MIN_3BV_FOR_3BVS[level];
    const dist = dists.get(`${level}:${r.noflag ? 1 : 0}`) ?? [];
    // 3BV/s 与 video_metrics.bvs 同公式（r3(solved / 秒)），保证评级与录像页速度轴一致
    const bvs = r.rt > 0 ? Math.round(((r.b3bv * 1000) / r.rt) * 1000) / 1000 : 0;
    out[level].set(r.b3bv, {
      n: N(r.n),
      bestTime: N(r.rt),
      bestVideo: N(r.vid),
      grade: scoreable && bvs > 0 && dist.length ? gradeOf(bvs, dist, true) : "?",
    });
  }
  return out;
}

// ---------- BV 收集榜（2026-10-13 张老师需求：排行榜 NF 后新增 BV 榜，设计稿 design/ranking-bv.html v3） ----------

/** BV 榜条目：一名玩家的三级收集数 + 高级时间（军衔评定用） */
export interface BvRankingEntry {
  id: number;
  chineseName: string;
  /** 当前页渲染时补入（气泡用）；全量收集缓存不携带 */
  englishName?: string;
  sex: number;
  /** 当前页渲染时补入；全量收集缓存不携带 */
  avatar?: string;
  beg: number;
  int: number;
  exp: number;
  total: number;
  expTime: number;
}

export interface BvRankingRow extends BvRankingEntry {
  rank: number;
  /** 活跃度等级（1~6，lib/activity.ts；当前页渲染时补入，全量缓存不携带） */
  act?: number;
  /** 活跃度 hover 气泡第二行文案（括号内文字，颜色与 act 对应） */
  actTip?: string;
}

export interface BvRankingResult {
  rows: BvRankingRow[];
  total: number;
  pageSize: number;
  /** 各级别分母（level_3bv_range 实际上下限跨度）与总计分母 */
  den: Record<VideoLevel, number>;
  totalDen: number;
  /** 各级别区间（表头小字「2 – 51」用） */
  ranges: Partial<Record<VideoLevel, { min: number; max: number }>>;
}

// 全量收集聚合 1 小时缓存：40 万行级聚合并发会 P1017（铁律），
// 缓存后页面渲染/加载更多只是对万级小数组排序切片，DB 每小时最多被打一次。
// 注意改查询逻辑必须升缓存键版本号（unstable_cache 文件持久化，dev 重启不清）。
// 2026-12-15 P1（张老师拍板落盘 + 每日化）：聚合退役，改读 user_bv_collection
// 落盘表（~1 万行紧凑数字行，写入点四处置于 lib/userbvcollection.ts 注）——
// 1h 读缓存保留（响应形态/内存切片逻辑零变化），载荷远低于 2MB 判例线。
// 表空自愈回退（同 user_stnb_best 判例）：首次部署/异常清空窗口期回退实时聚合，
// 页面不空；重建后自然回到表读。
const fetchBvCollectionLiveFallback = async (nf: boolean): Promise<BvRankingEntry[]> => {
  const rows = await prisma.$queryRaw<
    {
      id: bigint;
      chinese_name: string;
      sex: number;
      exp_time: number | null;
      beg: number;
      inter: number;
      exp: number;
    }[]
  >`
    SELECT u.id, u.chinese_name, u.sex, us.exp_time,
      SUM(CASE WHEN t.level = 'beg' THEN t.n ELSE 0 END) AS beg,
      SUM(CASE WHEN t.level = 'int' THEN t.n ELSE 0 END) AS inter,
      SUM(CASE WHEN t.level = 'exp' THEN t.n ELSE 0 END) AS exp
    FROM (
      SELECT v.user, v.level, COUNT(DISTINCT vi.board_3bv) AS n
      FROM video v FORCE INDEX (video_user_level_idx) JOIN video_info vi ON vi.id = v.id
      WHERE v.status = ${VIDEO_STATUS.REVIEWED}
        ${nf ? Prisma.sql`AND vi.noflag = 1` : Prisma.empty}
        AND vi.board_3bv >= CASE v.level
          WHEN 'beg' THEN ${LEVEL_MIN_3BV.beg}
          WHEN 'int' THEN ${LEVEL_MIN_3BV.int}
          ELSE ${LEVEL_MIN_3BV.exp} END
      GROUP BY v.user, v.level
    ) t
    JOIN user u ON u.id = t.user AND u.status = 0
    LEFT JOIN user_scores us ON us.id = t.user
    GROUP BY u.id, u.chinese_name, u.sex, us.exp_time`;
  return rows.map((r) => {
    const beg = N(r.beg);
    const inter = N(r.inter);
    const exp = N(r.exp);
    return {
      id: N(r.id),
      chineseName: r.chinese_name,
      sex: r.sex,
      beg,
      int: inter,
      exp,
      total: beg + inter + exp,
      expTime: N(r.exp_time),
    };
  });
};

const fetchBvCollection = unstable_cache(
  async (nf: boolean = false): Promise<BvRankingEntry[]> => {
    const rows = await prisma.$queryRaw<
      {
        id: bigint;
        chinese_name: string;
        sex: number;
        exp_time: bigint;
        beg: number;
        inter: number;
        exp: number;
      }[]
    >`
      SELECT u.id, u.chinese_name, u.sex, b.exp_time, b.beg, b.inter, b.exp
      FROM user_bv_collection b
      JOIN user u ON u.id = b.user AND u.status = 0
      WHERE b.nf = ${nf ? 1 : 0}
    `;
    if (!rows.length) return fetchBvCollectionLiveFallback(nf);
    return rows.map((r) => {
      const beg = N(r.beg);
      const inter = N(r.inter);
      const exp = N(r.exp);
      return {
        id: N(r.id),
        chineseName: r.chinese_name,
        sex: r.sex,
        beg,
        int: inter,
        exp,
        total: beg + inter + exp,
        expTime: N(r.exp_time),
      };
    });
  },
  ["bv-collection-v7"], // v7（2026-12-15）：改读 user_bv_collection 落盘表（键升版防旧聚合缓存）
  { revalidate: 3600, tags: ["bv-collection"] }
);

/**
 * BV 收集聚合 single-flight（2026-12-11 慢 SQL 巡检）：unstable_cache 只缓存结果、
 * 不做并发去重，缓存 miss/失效时 N 个并发请求会各自执行 30 万行级聚合互抢 CPU
 * ——12-10 15:10 曾 12 秒内 8 并发把单条从 ~2.4s 拉到 26.1s（正落 14-17 高峰窗），
 * 而 rE 恒定 86,320 / Lock=0 说明计划没坏，纯属同键重复重建。
 * 按 nf 两套键做进程内去重：同键只放行一个 fetchBvCollection，其余共享同一 Promise；
 * 成功或失败都立刻删键（不缓存错误，失败后下一请求可重试）。
 * 用 globalThis 挂载而非模块级变量：Next.js 会把 lib 打进多个 server chunk，
 * 模块级 Map 会各持一份，globalThis 才能保证同进程内唯一。
 */
const gBv = globalThis as typeof globalThis & {
  __bvCollectionInFlight?: Map<string, Promise<BvRankingEntry[]>>;
};
const bvCollectionInFlight =
  gBv.__bvCollectionInFlight ?? (gBv.__bvCollectionInFlight = new Map<string, Promise<BvRankingEntry[]>>());

function getBvCollection(nf: boolean = false): Promise<BvRankingEntry[]> {
  const key = nf ? "nf" : "all";
  const hit = bvCollectionInFlight.get(key);
  if (hit) return hit;
  const p = fetchBvCollection(nf).finally(() => {
    bvCollectionInFlight.delete(key);
  });
  bvCollectionInFlight.set(key, p);
  return p;
}

/** 排序口径（页面 / 名次查询 / 下拉增强三处共用）：所选列降序，同数用户 ID 小在前（2026-10-13 张老师定） */
function sortBv(all: BvRankingEntry[], by: BvRankingBy): BvRankingEntry[] {
  return [...all].sort((a, b) => b[by] - a[by] || a.id - b.id);
}

/** 分母 = 区间内**可达** 3BV 值个数（2026-10-22 张老师：初级 50/52/53 数学不可达，
 *  不做收集目标——跨度 53 扣 3 个 = 50）。分子（fetchBvCollection 的 COUNT DISTINCT）
 *  天然只数真实存在的值，分子分母口径自洽。 */
function bvDenoms(ranges: Partial<Record<VideoLevel, { min: number; max: number }>>): {
  den: Record<VideoLevel, number>;
  totalDen: number;
} {
  const den: Record<VideoLevel, number> = { beg: 0, int: 0, exp: 0 };
  for (const l of VIDEO_LEVELS) {
    const r = ranges[l];
    if (!r) continue;
    const span = r.max - r.min + 1;
    const miss = (UNREACHABLE_3BV[l] ?? []).filter((v) => v >= r.min && v <= r.max).length;
    den[l] = span - miss;
  }
  return { den, totalDen: den.beg + den.int + den.exp };
}

/** BV 收集榜一页。 */
/** BV 榜（2026-12-17 张老师扩展）：第一页（非「加载更多」批量）走 home_board 快照，
 *  行龄 10min 后台串行重算（重活 getBvCollection 本身另有 1h 全量缓存，页组装层
 *  rankingUserExtras/activityInfo 随快照冻结——活跃度徽标最多旧 10 分钟）。 */
export async function getBvRanking(by: BvRankingBy, page: number, take?: number, nf = false): Promise<BvRankingResult> {
  if (page === 1 && take === undefined) {
    return boardSnapshot(`rk-bv:${by}:${nf}`, () => getBvRankingImpl(by, 1, undefined, nf));
  }
  return getBvRankingImpl(by, page, take, nf);
}

async function getBvRankingImpl(by: BvRankingBy, page: number, take?: number, nf = false): Promise<BvRankingResult> {
  const [all, ranges] = await Promise.all([getBvCollection(nf), getLevel3bvRanges()]);
  const { den, totalDen } = bvDenoms(ranges);
  const sorted = sortBv(all, by);
  const size = take ?? RANKING_PAGESIZE;
  const pageRows = sorted.slice((page - 1) * RANKING_PAGESIZE, (page - 1) * RANKING_PAGESIZE + size);
  const users = await rankingUserExtras(pageRows.map((e) => e.id));
  // 活跃度（2026-11-04 张老师需求）：随当页实时算，不进 1h 全量缓存
  const acts = await activityInfo(pageRows.map((e) => e.id));
  const rows = pageRows.map((e, i) => ({
    ...e,
    avatar: users.get(e.id)?.avatar ?? "",
    englishName: users.get(e.id)?.englishName ?? "",
    rank: (page - 1) * RANKING_PAGESIZE + i + 1,
    act: acts.get(e.id)?.act,
    actTip: acts.get(e.id)?.tip,
  }));
  return { rows, total: sorted.length, pageSize: RANKING_PAGESIZE, den, totalDen, ranges };
}

/** BV 榜「用户 → 名次 + 总计收集数」索引（2026-10-14 搜索定位/下拉增强）：
 *  一次内存排序构建 Map，不在 Map 里即「未加入 BV 排行」。零 DB 重活（只有 3 行的 ranges 小表）。 */
export async function getBvBoardIndex(by: BvRankingBy, nf = false): Promise<{
  index: Map<number, { rank: number; collected: number }>;
  total: number;
  totalDen: number;
}> {
  const [all, ranges] = await Promise.all([getBvCollection(nf), getLevel3bvRanges()]);
  const { totalDen } = bvDenoms(ranges);
  const sorted = sortBv(all, by);
  const index = new Map<number, { rank: number; collected: number }>();
  sorted.forEach((e, i) => index.set(e.id, { rank: i + 1, collected: e.total }));
  return { index, total: sorted.length, totalDen };
}

/**
 * BV 榜内求某人的名次与页码（2026-10-14 搜索定位，「BV 版我在哪里」）。
 * 走 1 小时缓存的全量数组做内存查找，零 DB 查询——比雷界榜 getRankingPageOfUser（打库分页循环）轻得多。
 * 不在榜（没有已通过审核的录像）返回 null。
 */
export async function getBvRankOfUser(
  id: number,
  by: BvRankingBy,
  nf = false
): Promise<{ rank: number; page: number; collected: number; total: number; totalDen: number } | null> {
  const { index, total, totalDen } = await getBvBoardIndex(by, nf);
  const hit = index.get(id);
  if (!hit) return null;
  return { rank: hit.rank, page: Math.floor((hit.rank - 1) / RANKING_PAGESIZE) + 1, collected: hit.collected, total, totalDen };
}

// ---------- STNB 榜（2026-10-20 张老师需求：筛选器 BV 右侧新增 STNB 榜，展示类似 BV 榜） ----------

/** STNB 榜条目：一名玩家的三级历史最高 STNB + 高级时间（军衔评定用）。
 *  列值 0 = 该级无有效成绩；total 仅在三级齐全时为三者之和，否则 0（按总计排序时不上榜）。
 *  best.<level> = 该级最优盘（成绩点击跳转 + hover 气泡「高级 xx.xx 秒 NF 3月前」用）。 */
export interface StnbBestVideo {
  /** 录像 id（点击跳转 /video/<id>） */
  vid: number;
  /** 用时 Unix 毫秒（气泡显示 xx.xx 秒） */
  timeMs: number;
  /** NF 标记（气泡显示 NF） */
  nf: boolean;
  /** 上传时间 Unix 秒（气泡显示相对时间） */
  ct: number;
}

export interface StnbRankingEntry {
  id: number;
  chineseName: string;
  /** 当前页渲染时补入（气泡用）；紧凑全量缓存不携带，守住 2MB 载荷上限 */
  englishName?: string;
  sex: number;
  /** 当前页渲染时补入；紧凑全量缓存不携带，守住 2MB 载荷上限 */
  avatar?: string;
  beg: number;
  int: number;
  exp: number;
  total: number;
  expTime: number;
  best: Record<VideoLevel, StnbBestVideo | null>;
}

export interface StnbRankingRow extends StnbRankingEntry {
  rank: number;
  /** 活跃度等级（1~6，lib/activity.ts；当前页渲染时补入，全量缓存不携带） */
  act?: number;
  /** 活跃度 hover 气泡第二行文案（括号内文字，颜色与 act 对应） */
  actTip?: string;
}

export interface StnbRankingResult {
  rows: StnbRankingRow[];
  total: number;
  pageSize: number;
  /** 各级别全站最高 STNB（进度条分母，2026-10-20 张老师定：渲染方式与 BV 榜一致，
   *  分母=该级别全站最高记录）与总计分母（三级最高之和） */
  den: Record<VideoLevel, number>;
  totalDen: number;
}

// STNB 榜全量聚合：口径 + 缓存形态说明。
// 口径（2026-10-20）：
//   · 录像须已通过审核（v.status=20 胜局）+ 用户正常（u.status=0），与 BV 榜同口径
//   · 每级取历史最高 STNB（video_metrics.stnb，与录像评级「判雷」轴同源）
//   · 运气盘限界 MIN_3BV_FOR_STNB（2026-12-23 张老师定统一 10——3BV<10 的图 STNB
//     不算；原与 3BV/s 同款初 10/中 4/高 4，中高级上传下限 30/100 本就高于限界，
//     生产无 3BV 4~9 过审盘，改 10 零行为变化。不限则 3BV=2 的 0.09s 秒开盘
//     STNB 4316 会霸榜，实测限界内 top 为 473.7）
//   · 默认混合统计；nf=true 时仅取 noflag=1，并使用独立缓存/落盘表
//   · 每级最优盘（成绩点击跳对应录像 + hover 气泡）：GROUP_CONCAT 组内按
//     stnb DESC, id ASC 排序取第一个（同分取注册序影像 id 较小者，与排序口径一致）。
//     注：窗口函数版实测 55s（全表 filesort），GROUP_CONCAT 组内排序 4.2s（本地）/
//     6.2s（生产，buffer pool 128M）——缓存必须命中，否则页面恒慢。
// ⚠️ 缓存载荷必须走紧凑元组形态（2026-10-20 线上 STNB 榜 7~12s 根因修复）：
// unstable_cache 落盘走 fetch-cache，**单条上限 2MB**（next 源码 incremental-cache：
// 超限 production 只 console.warn 后静默丢弃，不落盘）。对象形态 9851 用户序列化
// 3.05MB 恒超限（pm2 日志 "items over 2MB can not be cached (3048519 bytes)"），
// 缓存永远写不进 → 每个请求都现场重跑 6s 聚合 SQL。紧凑元组 + best 存原串后
// 1.14MB（Next 包装系数实测 ~1.14，落盘 ~1.3MB），余量 38%。
// 注意：①改查询逻辑必须升缓存键版本号（unstable_cache 文件持久化）；
// ②用户数涨到 ~1.6 万时将再触线，届时可退化为 TSV 整串（0.93MB，实测）。
type StnbCompactRow = [
  number, // id
  string, // chineseName
  number, // sex
  number, // beg
  number, // int
  number, // exp
  number, // total
  number, // expTime
  [string | null, string | null, string | null] // best 三级原串 "vid:realTime:noflag:createTime"
];

/** best 串 "vid:real_time(ms):noflag:create_time"——noflag 在 video_info 是 tinyint，
 *  CONCAT 时 0/1 仍按数值拼（MySQL 隐式转换），安全解析。 */
function parseStnbBest(raw: string | null): StnbBestVideo | null {
  if (!raw) return null;
  const [vid, rt, nf, ct] = raw.split(":");
  const v = parseInt(vid, 10);
  const timeMs = parseInt(rt, 10);
  const ctv = parseInt(ct, 10);
  if (!Number.isFinite(v) || !Number.isFinite(timeMs)) return null;
  return { vid: v, timeMs, nf: nf === "1", ct: Number.isFinite(ctv) ? ctv : 0 };
}

/** 紧凑元组 → StnbRankingEntry（出缓存后 inflate，9851 条 map 微秒级） */
function inflateStnbRow(c: StnbCompactRow): StnbRankingEntry {
  return {
    id: c[0],
    chineseName: c[1],
    sex: c[2],
    beg: c[3],
    int: c[4],
    exp: c[5],
    total: c[6],
    expTime: c[7],
    best: { beg: parseStnbBest(c[8][0]), int: parseStnbBest(c[8][1]), exp: parseStnbBest(c[8][2]) },
  };
}

// STNB 榜数据源（2026-10-20 落盘改版，张老师拍板）：
//   主源 = user_stnb_best 落盘表（~2.4 万行，全表读 ~0.1s；写入点见 lib/userstnb.ts）
//   回退 = 原实时聚合（表空时自愈窗口：首次部署回填前页面不空）
// 口径不变（与落盘表写入完全同源）：
//   · 录像须已通过审核（v.status=20 胜局）+ 用户正常（u.status=0），与 BV 榜同口径
//   · 每级取历史最高 STNB（video_metrics.stnb，与录像评级「判雷」轴同源）
//   · 运气盘限界 MIN_3BV_FOR_STNB（2026-12-23 张老师定统一 10——3BV<10 的图 STNB
//     不算；原与 3BV/s 同款初 10/中 4/高 4，中高级上传下限 30/100 本就高于限界，
//     生产无 3BV 4~9 过审盘，改 10 零行为变化。不限则 3BV=2 的 0.09s 秒开盘
//     STNB 4316 会霸榜，实测限界内 top 为 473.7）
//   · 默认混合统计；nf=true 时仅取 noflag=1，并使用独立缓存/落盘表
//   · 每级最优盘（成绩点击跳对应录像 + hover 气泡）：组内 stnb DESC, id ASC
//     排序取第一个（同分取注册序影像 id 较小者，与排序口径一致）。
// ⚠️ 缓存载荷仍走紧凑元组形态（2026-10-20 线上 STNB 榜 7~12s 根因教训）：
// unstable_cache 落盘走 fetch-cache，**单条上限 2MB**（next 源码 incremental-cache：
// 超限 production 只 console.warn 后静默丢弃，不落盘）。落盘表读回后组装的元组
// 形态实测 1.14MB 安全；保持紧凑形态是防未来膨胀的保险（2.4 万行全对象形态会到 ~3MB）。
// 缓存 60s（原 1h）：读表很快，重建成本低，破纪录上榜时效从最迟 1h 收敛到 1min 内。
// 注意：①改查询逻辑必须升缓存键版本号（unstable_cache 文件持久化）。

const fetchStnbFromTable = unstable_cache(
  async (nf: boolean = false): Promise<StnbCompactRow[] | null> => {
    // 落盘表 join user/user_scores 组装（榜行需要姓名/性别/军衔时间）。
    // 行数 ~2.4 万，全部走索引，实测亚秒级。
    const rows = await prisma.$queryRaw<
      {
        id: bigint;
        chinese_name: string;
        sex: number;
        exp_time: number | null;
        beg: number | null;
        inter: number | null;
        exp: number | null;
        best_beg: string | null;
        best_int: string | null;
        best_exp: string | null;
      }[]
    >`
      SELECT u.id, u.chinese_name, u.sex, us.exp_time,
        MAX(CASE WHEN b.level = 'beg' THEN b.stnb END) AS beg,
        MAX(CASE WHEN b.level = 'int' THEN b.stnb END) AS inter,
        MAX(CASE WHEN b.level = 'exp' THEN b.stnb END) AS exp,
        MAX(CASE WHEN b.level = 'beg' THEN CONCAT_WS(':', b.best_video, b.best_time, b.best_nf, b.best_ct) END) AS best_beg,
        MAX(CASE WHEN b.level = 'int' THEN CONCAT_WS(':', b.best_video, b.best_time, b.best_nf, b.best_ct) END) AS best_int,
        MAX(CASE WHEN b.level = 'exp' THEN CONCAT_WS(':', b.best_video, b.best_time, b.best_nf, b.best_ct) END) AS best_exp
      FROM ${Prisma.raw(nf ? "user_stnb_best_nf" : "user_stnb_best")} b
        JOIN user u ON u.id = b.user AND u.status = 0
        LEFT JOIN user_scores us ON us.id = b.user
      GROUP BY u.id, u.chinese_name, u.sex, us.exp_time`;
    if (!rows.length) return null; // 空表 → 回退实时聚合（首次部署自愈窗口）
    return rows.map((r) => {
      const beg = r.beg == null ? 0 : Math.round(N(r.beg) * 10) / 10;
      const inter = r.inter == null ? 0 : Math.round(N(r.inter) * 10) / 10;
      const exp = r.exp == null ? 0 : Math.round(N(r.exp) * 10) / 10;
      return [
        N(r.id),
        r.chinese_name,
        r.sex,
        beg,
        inter,
        exp,
        beg > 0 && inter > 0 && exp > 0 ? Math.round((beg + inter + exp) * 10) / 10 : 0,
        N(r.exp_time),
        [r.best_beg, r.best_int, r.best_exp],
      ] satisfies StnbCompactRow;
    });
  },
  ["stnb-table-v2"],
  { revalidate: 60, tags: ["stnb-collection"] }
);

// 原实时聚合（回退源，逻辑保持 v3 形态不动；表回填后此路径仅首次部署窗口/对账时走）
const fetchStnbCompact = unstable_cache(
  async (nf: boolean = false): Promise<StnbCompactRow[]> => {
    const rows = await prisma.$queryRaw<
      {
        id: bigint;
        chinese_name: string;
        sex: number;
        exp_time: number | null;
        beg: number;
        inter: number;
        exp: number;
        best_beg: string;
        best_int: string;
        best_exp: string;
      }[]
    >`
      SELECT u.id, u.chinese_name, u.sex, us.exp_time,
        SUM(CASE WHEN t.level = 'beg' THEN t.n ELSE 0 END) AS beg,
        SUM(CASE WHEN t.level = 'int' THEN t.n ELSE 0 END) AS inter,
        SUM(CASE WHEN t.level = 'exp' THEN t.n ELSE 0 END) AS exp,
        MAX(CASE WHEN t.level = 'beg' THEN t.best END) AS best_beg,
        MAX(CASE WHEN t.level = 'int' THEN t.best END) AS best_int,
        MAX(CASE WHEN t.level = 'exp' THEN t.best END) AS best_exp
      FROM (
        SELECT v.user, v.level, MAX(m.stnb) AS n,
          SUBSTRING_INDEX(GROUP_CONCAT(
            CONCAT_WS(':', m.id, vi.real_time, vi.noflag, v.create_time)
            ORDER BY m.stnb DESC, m.id ASC SEPARATOR ','), ',', 1) AS best
        FROM video_metrics m
          JOIN video v ON v.id = m.id
          JOIN video_info vi ON vi.id = m.id
        WHERE v.status = ${VIDEO_STATUS.REVIEWED} AND m.stnb > 0 AND vi.no_record = 0
          ${nf ? Prisma.sql`AND vi.noflag = 1` : Prisma.empty}
          AND vi.board_3bv >= ${MIN_3BV_FOR_STNB}
        GROUP BY v.user, v.level
      ) t
      JOIN user u ON u.id = t.user AND u.status = 0
      LEFT JOIN user_scores us ON us.id = t.user
      GROUP BY u.id, u.chinese_name, u.sex, us.exp_time`;
    return rows.map((r) => {
      // MAX/SUM 走 float 会带精度尾差（4316.399902…），统一回 1 位小数（stnb 落库即 1 位）
      const beg = Math.round(N(r.beg) * 10) / 10;
      const inter = Math.round(N(r.inter) * 10) / 10;
      const exp = Math.round(N(r.exp) * 10) / 10;
      return [
        N(r.id),
        r.chinese_name,
        r.sex,
        beg,
        inter,
        exp,
        // 总计与成绩榜同语义：三级都有有效成绩才算（缺级不上总计榜）
        beg > 0 && inter > 0 && exp > 0 ? Math.round((beg + inter + exp) * 10) / 10 : 0,
        N(r.exp_time),
        [r.best_beg, r.best_int, r.best_exp],
      ] satisfies StnbCompactRow;
    });
  },
  ["stnb-collection-v5"],
  { revalidate: 3600, tags: ["stnb-collection"] }
);

/** STNB 榜全量数据入口：落盘表（60s 缓存）优先，空表回退实时聚合（1h 缓存）。
 *  出缓存后 inflate 成对象形态；调用方（getStnbRanking / getStnbBoardIndex /
 *  getStnbRankOfUser）零改动。 */
async function fetchStnbCollection(nf = false): Promise<StnbRankingEntry[]> {
  const fromTable = await fetchStnbFromTable(nf).catch(() => null);
  const compact = fromTable ?? (await fetchStnbCompact(nf));
  return compact.map(inflateStnbRow);
}

/** 指定用户的三级 STNB + 总 STNB（2026-11-10 22:02 张老师：PK 页纪录板块
 *  新增「初级/中级/高级 STNB」三行；战前预估仍用总计列）。
 *  口径＝STNB 榜 beg/int/exp/total 四列：beg/int/exp 为该级历史最高 STNB（0＝无有效
 *  成绩），total 仅在三级齐全时为三者之和、否则 0（与 inflateStnbRow 同源，绝不另算）。
 *  复用 STNB 榜 60s 缓存全量数据，一次读取同时供「战前预估 + 三行 STNB」使用，
 *  零新增 SQL / 零新增缓存条目。
 *  2026-11-11 张老师：PK 页纪录行 STNB 成绩要能点进对应录像页——补 videos 字段
 *  （各级历史最高 STNB 的 bestVideo，0=无），直接按主键前缀查 user_stnb_best
 *  （2 用户 ≤3 行，亚毫秒级；落盘表本就有此列，缓存全量数组为省内存未带）。 */
export interface StnbProfile {
  beg: number;
  int: number;
  exp: number;
  total: number;
  /** 各级历史最高 STNB 对应的录像 id（0=无有效成绩/无录像） */
  videos: { beg: number; int: number; exp: number };
}
export async function getStnbProfiles(ids: number[]): Promise<Map<number, StnbProfile>> {
  const wanted = new Set(ids);
  const all = await fetchStnbCollection();
  const out = new Map<number, StnbProfile>();
  for (const e of all) {
    if (wanted.has(e.id)) out.set(e.id, { beg: e.beg, int: e.int, exp: e.exp, total: e.total, videos: { beg: 0, int: 0, exp: 0 } });
  }
  // 最优盘录像 id：与上方数值同一张 user_stnb_best 落盘表（缓存数值 60s 内可能
  // 略滞后于本实时查询，仅影响极新纪录刷新瞬间，可接受）
  const bests = await prisma.userStnbBest.findMany({
    where: { user: { in: ids.map((i) => BigInt(i)) } },
    select: { user: true, level: true, bestVideo: true },
  });
  for (const b of bests) {
    const p = out.get(Number(b.user));
    if (!p) continue;
    const lv = b.level as VideoLevel;
    if (lv in p.videos) p.videos[lv] = Number(b.bestVideo);
  }

  return out;
}

/** 榜人口随排序列变化（与成绩榜同语义，异于 BV 榜恒定人口）：
 *  按总计 = 三级齐全；按级别 = 该级有有效成绩。STNB/IOE 榜共用（行结构同构）。 */
function boardPopulation(all: StnbRankingEntry[], by: BvRankingBy): StnbRankingEntry[] {
  return all.filter((e) => e[by] > 0);
}

/** 排序口径（与 BV 榜一致）：所选列降序，同分用户 ID 小在前 */
function boardSort(list: StnbRankingEntry[], by: BvRankingBy): StnbRankingEntry[] {
  return [...list].sort((a, b) => b[by] - a[by] || a.id - b.id);
}

/** 各级别全站最高指标（进度条分母）：从全量数组内存取 max，零额外查询。
 *  与 BV 榜 den（3BV 区间跨度）不同——STNB/IOE 榜分母=该级别全站最高记录（张老师 2026-10-20 定）。
 *  totalDen 精度按指标落库精度取（STNB 1 位小数 / IOE 3 位小数）。 */
function boardDenoms(
  all: StnbRankingEntry[],
  digits: number = 1
): { den: Record<VideoLevel, number>; totalDen: number } {
  const p = Math.pow(10, digits);
  const den: Record<VideoLevel, number> = { beg: 0, int: 0, exp: 0 };
  for (const e of all) {
    if (e.beg > den.beg) den.beg = e.beg;
    if (e.int > den.int) den.int = e.int;
    if (e.exp > den.exp) den.exp = e.exp;
  }
  return { den, totalDen: Math.round((den.beg + den.int + den.exp) * p) / p };
}

/** STNB 榜一页（by 复用 BvRankingBy：total/beg/int/exp 同构）。 */
/** STNB 榜（2026-12-17 张老师扩展）：第一页快照同 BV 榜口径。 */
export async function getStnbRanking(by: BvRankingBy, page: number, take?: number, nf = false): Promise<StnbRankingResult> {
  if (page === 1 && take === undefined) {
    return boardSnapshot(`rk-stnb-v2:${by}:${nf}`, () => getStnbRankingImpl(by, 1, undefined, nf));
  }
  return getStnbRankingImpl(by, page, take, nf);
}

async function getStnbRankingImpl(by: BvRankingBy, page: number, take?: number, nf = false): Promise<StnbRankingResult> {
  const all = await fetchStnbCollection(nf);
  const sorted = boardSort(boardPopulation(all, by), by);
  const { den: den1, totalDen: totalDen1 } = boardDenoms(all);
  const size = take ?? RANKING_PAGESIZE;
  const pageRows = sorted.slice((page - 1) * RANKING_PAGESIZE, (page - 1) * RANKING_PAGESIZE + size);
  const users = await rankingUserExtras(pageRows.map((e) => e.id));
  // 活跃度（2026-11-04 张老师需求）：随当页实时算，不进 1h/60s 全量缓存
  const acts = await activityInfo(pageRows.map((e) => e.id));

  // 精确 3 位小数 STNB 展示（2026-12-27 张老师定）：落库 stnb 本身只存 1 位小数，
  // 直接 toFixed(3) 会得到假尾零；这里对当页行与进度条分母的最优盘，按 bestVideo
  // 主键批量补 board_3bv，再用 best.timeMs 走未舍入公式 stnbExactOf 现算。
  // 排序、名次、人口、缓存池与 PK 页口径仍用原 1 位小数数组，完全不变。
  const denRep: Record<VideoLevel, StnbRankingEntry | undefined> = { beg: undefined, int: undefined, exp: undefined };
  for (const e of all) {
    if (!denRep.beg && e.beg === den1.beg && e.best.beg) denRep.beg = e;
    if (!denRep.int && e.int === den1.int && e.best.int) denRep.int = e;
    if (!denRep.exp && e.exp === den1.exp && e.best.exp) denRep.exp = e;
    if (denRep.beg && denRep.int && denRep.exp) break;
  }
  const vidSet = new Set<bigint>();
  for (const e of [...pageRows, denRep.beg, denRep.int, denRep.exp]) {
    if (!e) continue;
    for (const lv of ["beg", "int", "exp"] as const) {
      const b = e.best[lv];
      if (b && b.vid > 0 && b.timeMs > 0) vidSet.add(BigInt(b.vid));
    }
  }
  const b3Map = new Map<number, number>();
  if (vidSet.size > 0) {
    const infos = await prisma.videoInfo.findMany({
      where: { id: { in: [...vidSet] } },
      select: { id: true, board3bv: true },
    });
    for (const r of infos) b3Map.set(Number(r.id), r.board3bv);
  }
  const exactBest = (lv: VideoLevel, b: StnbBestVideo | null, fallback: number): number => {
    if (!b || b.timeMs <= 0) return fallback;
    const b3 = b3Map.get(b.vid);
    if (!b3 || b3 <= 0) return fallback;
    const ex = stnbExactOf(lv, b3, b.timeMs);
    return ex > 0 ? ex : fallback;
  };
  const rows = pageRows.map((e, i) => {
    const beg = exactBest("beg", e.best.beg, e.beg);
    const int = exactBest("int", e.best.int, e.int);
    const exp = exactBest("exp", e.best.exp, e.exp);
    return {
      ...e,
      beg,
      int,
      exp,
      total: beg > 0 && int > 0 && exp > 0 ? beg + int + exp : e.total,
      avatar: users.get(e.id)?.avatar ?? "",
      englishName: users.get(e.id)?.englishName ?? "",
      rank: (page - 1) * RANKING_PAGESIZE + i + 1,
      act: acts.get(e.id)?.act,
      actTip: acts.get(e.id)?.tip,
    };
  });
  const den: Record<VideoLevel, number> = {
    beg: denRep.beg ? exactBest("beg", denRep.beg.best.beg, den1.beg) : den1.beg,
    int: denRep.int ? exactBest("int", denRep.int.best.int, den1.int) : den1.int,
    exp: denRep.exp ? exactBest("exp", denRep.exp.best.exp, den1.exp) : den1.exp,
  };
  const totalDen = den.beg > 0 && den.int > 0 && den.exp > 0 ? den.beg + den.int + den.exp : totalDen1;
  return { rows, total: sorted.length, pageSize: RANKING_PAGESIZE, den, totalDen };
}

/** STNB 榜「用户 → 名次」索引（搜索下拉增强用）：一次内存排序构建 Map，零 DB 重活。 */
export async function getStnbBoardIndex(by: BvRankingBy, nf = false): Promise<{
  index: Map<number, number>;
  total: number;
}> {
  const all = await fetchStnbCollection(nf);
  const sorted = boardSort(boardPopulation(all, by), by);
  const index = new Map<number, number>();
  sorted.forEach((e, i) => index.set(e.id, i + 1));
  return { index, total: sorted.length };
}

/**
 * STNB 榜内求某人的名次与页码（「STNB 版我在哪里」，走 1 小时缓存全量数组，零 DB）。
 * 不在榜（无有效 STNB 成绩 / 当前列缺级）返回 null。
 */
export async function getStnbRankOfUser(
  id: number,
  by: BvRankingBy,
  nf = false
): Promise<{ rank: number; page: number } | null> {
  const { index } = await getStnbBoardIndex(by, nf);
  const rank = index.get(id);
  if (!rank) return null;
  return { rank, page: Math.floor((rank - 1) / RANKING_PAGESIZE) + 1 };
}

// ---------- IOE 榜（2026-12-11 张老师需求：排在 STNB 榜后，展示形态参考 STNB 榜） ----------
// 口径与 STNB 榜完全同构，仅指标列换成 video_metrics.ioe（效率=3BV/点击数，落库 3 位小数）：
//   · 录像须已通过审核（v.status=20 胜局）+ 用户正常（u.status=0），与 BV/STNB 榜同口径
//   · 每级取历史最高 IOE
//   · 运气盘限界与 3BV/s/STNB 成绩同款（MIN_3BV_FOR_3BVS：初 10 / 中 4 / 高 4）——
//     小盘点击少、IOE 天然偏高，与 STNB 榜同限界保持全套指标榜口径一致
//   · 默认混合统计；nf=true 时仅取 noflag=1（独立缓存键）
//   · 每级最优盘：GROUP_CONCAT 组内按 ioe DESC, id ASC 取第一个（同分取影像 id 较小者）
//   · 总计 = 三级历史最高 IOE 之和（三级齐全才计，缺级不上总计榜，与 STNB 榜同语义）
// 数据源：IOE 无玩家维度落盘表（user_stnb_best 只落 STNB），走实时聚合 + 1h 缓存
// （与 fetchStnbCompact 回退源同形态；聚合 SQL 本地实测 ~4s，缓存命中后零成本）。
// 缓存载荷复用 STNB 紧凑元组形态与 inflateStnbRow（⚠️ 2MB 上限，见 STNB 块注释）。
// 注意：改查询逻辑必须升缓存键版本号（unstable_cache 文件持久化）。
const fetchIoeCompact = unstable_cache(
  async (nf: boolean = false): Promise<StnbCompactRow[]> => {
    const rows = await prisma.$queryRaw<
      {
        id: bigint;
        chinese_name: string;
        sex: number;
        exp_time: number | null;
        beg: number;
        inter: number;
        exp: number;
        best_beg: string;
        best_int: string;
        best_exp: string;
      }[]
    >`
      SELECT u.id, u.chinese_name, u.sex, us.exp_time,
        SUM(CASE WHEN t.level = 'beg' THEN t.n ELSE 0 END) AS beg,
        SUM(CASE WHEN t.level = 'int' THEN t.n ELSE 0 END) AS inter,
        SUM(CASE WHEN t.level = 'exp' THEN t.n ELSE 0 END) AS exp,
        MAX(CASE WHEN t.level = 'beg' THEN t.best END) AS best_beg,
        MAX(CASE WHEN t.level = 'int' THEN t.best END) AS best_int,
        MAX(CASE WHEN t.level = 'exp' THEN t.best END) AS best_exp
      FROM (
        SELECT v.user, v.level, MAX(m.ioe) AS n,
          SUBSTRING_INDEX(GROUP_CONCAT(
            CONCAT_WS(':', m.id, vi.real_time, vi.noflag, v.create_time)
            ORDER BY m.ioe DESC, m.id ASC SEPARATOR ','), ',', 1) AS best
        FROM video_metrics m
          JOIN video v ON v.id = m.id
          JOIN video_info vi ON vi.id = m.id
        WHERE v.status = ${VIDEO_STATUS.REVIEWED} AND m.ioe > 0 AND vi.no_record = 0
          ${nf ? Prisma.sql`AND vi.noflag = 1` : Prisma.empty}
          AND vi.board_3bv >= ${MIN_3BV_FOR_STNB}
        GROUP BY v.user, v.level
      ) t
      JOIN user u ON u.id = t.user AND u.status = 0
      LEFT JOIN user_scores us ON us.id = t.user
      GROUP BY u.id, u.chinese_name, u.sex, us.exp_time`;
    return rows.map((r) => {
      // ioe 落库即 3 位小数，MAX/SUM 走 float 会带精度尾差，统一回 3 位小数
      const r3 = (v: number) => Math.round(N(v) * 1000) / 1000;
      const beg = r3(r.beg);
      const inter = r3(r.inter);
      const exp = r3(r.exp);
      return [
        N(r.id),
        r.chinese_name,
        r.sex,
        beg,
        inter,
        exp,
        // 总计与 STNB 榜同语义：三级都有有效成绩才算（缺级不上总计榜）
        beg > 0 && inter > 0 && exp > 0 ? Math.round((beg + inter + exp) * 1000) / 1000 : 0,
        N(r.exp_time),
        [r.best_beg, r.best_int, r.best_exp],
      ] satisfies StnbCompactRow;
    });
  },
  ["ioe-collection-v1"],
  { revalidate: 3600, tags: ["ioe-collection"] }
);

/** IOE 榜全量数据入口：实时聚合出缓存后 inflate 成对象形态（行结构与 STNB 榜同构，
 *  复用 StnbRankingEntry 系类型与 inflateStnbRow）。 */
async function fetchIoeCollection(nf = false): Promise<StnbRankingEntry[]> {
  const compact = await fetchIoeCompact(nf);
  return compact.map(inflateStnbRow);
}

/** IOE 榜一页（by 复用 BvRankingBy：total/beg/int/exp 同构，与 STNB 榜完全同构）。 */
/** IOE 榜（2026-12-17 张老师扩展）：第一页快照同 BV/STNB 榜口径。 */
export async function getIoeRanking(by: BvRankingBy, page: number, take?: number, nf = false): Promise<StnbRankingResult> {
  if (page === 1 && take === undefined) {
    return boardSnapshot(`rk-ioe:${by}:${nf}`, () => getIoeRankingImpl(by, 1, undefined, nf));
  }
  return getIoeRankingImpl(by, page, take, nf);
}

async function getIoeRankingImpl(by: BvRankingBy, page: number, take?: number, nf = false): Promise<StnbRankingResult> {
  const all = await fetchIoeCollection(nf);
  const sorted = boardSort(boardPopulation(all, by), by);
  const { den, totalDen } = boardDenoms(all, 3);
  const size = take ?? RANKING_PAGESIZE;
  const pageRows = sorted.slice((page - 1) * RANKING_PAGESIZE, (page - 1) * RANKING_PAGESIZE + size);
  const users = await rankingUserExtras(pageRows.map((e) => e.id));
  // 活跃度（同 STNB 榜口径）：随当页实时算，不进 1h 全量缓存
  const acts = await activityInfo(pageRows.map((e) => e.id));
  const rows = pageRows.map((e, i) => ({
    ...e,
    avatar: users.get(e.id)?.avatar ?? "",
    englishName: users.get(e.id)?.englishName ?? "",
    rank: (page - 1) * RANKING_PAGESIZE + i + 1,
    act: acts.get(e.id)?.act,
    actTip: acts.get(e.id)?.tip,
  }));
  return { rows, total: sorted.length, pageSize: RANKING_PAGESIZE, den, totalDen };
}

/** IOE 榜「用户 → 名次」索引（搜索下拉增强用）：一次内存排序构建 Map，零 DB 重活。 */
export async function getIoeBoardIndex(by: BvRankingBy, nf = false): Promise<{
  index: Map<number, number>;
  total: number;
}> {
  const all = await fetchIoeCollection(nf);
  const sorted = boardSort(boardPopulation(all, by), by);
  const index = new Map<number, number>();
  sorted.forEach((e, i) => index.set(e.id, i + 1));
  return { index, total: sorted.length };
}

/**
 * IOE 榜内求某人的名次与页码（「IOE 版我在哪里」，走 1 小时缓存全量数组，零 DB）。
 * 不在榜（无有效 IOE 成绩 / 当前列缺级）返回 null。
 */
export async function getIoeRankOfUser(
  id: number,
  by: BvRankingBy,
  nf = false
): Promise<{ rank: number; page: number } | null> {
  const { index } = await getIoeBoardIndex(by, nf);
  const rank = index.get(id);
  if (!rank) return null;
  return { rank, page: Math.floor((rank - 1) / RANKING_PAGESIZE) + 1 };
}

/**
 * 在线玩结算雷达的分位基准（2026-10-14 五期）：读取 video_metric_dist 全表，
 * 组织成 OnlinePlay 需要的 { `${level}${nf?"_nf":""}`: { bucket: { 指标: number[] } } }。
 * 2026-10-29 起含 3BV 桶行；2026-10-30 五轴改版起含全网池行（level='all'，key 'all'/
 * 'all_nf'——竞技水准/移动速度/操作效率/有效点击四轴的全网评级边界 time/ces/cps）。
 * 表不存在/空表时返回空对象（前端不显示雷达，只显示按钮）。
 */
export async function getOnlineMetricDists(): Promise<
  Record<string, Record<string, Record<string, number[]>>>
> {
  try {
    const rows = await prisma.videoMetricDist.findMany();
    const parse = (raw: string | null | undefined): number[] =>
      raw ? raw.split(",").filter((s) => s !== "").map(Number) : [];
    const out: Record<string, Record<string, Record<string, number[]>>> = {};
    for (const r of rows) {
      const key = r.level + (r.noflag ? "_nf" : "");
      if (!out[key]) out[key] = {};
      out[key][String(r.bucket)] = {
        bvs: parse(r.bvs),
        ioe: parse(r.ioe),
        thrp: parse(r.thrp),
        corr: parse(r.corr),
        cls: parse(r.cls),
        ppc: parse(r.ppc),
        bpp: parse(r.bpp),
        stnb: parse(r.stnb),
        // 2026-10-30 五轴改版：全网池行的专用列（普通行为空数组，不消费）
        time: parse(r.time),
        ces: parse(r.ces),
        cps: parse(r.cps),
      };
    }
    return out;
  } catch {
    return {};
  }
}
