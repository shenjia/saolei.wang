// ---------- 录像详情 Redis 缓存（2026-12-18 张老师定） ----------
//
// getVideoDetail 每次渲染 7+ 条 SQL（video/info/stat/作者/审核者/metrics/外站来源/
// 比赛归属 join + dualTitles 称号快照），详情页是外链高频落点。本层把详情读剥离：
//   L1 = Redis（纯缓存，可随时丢弃）——命中即返
//   L2 = MySQL（持久层，语义权威）——miss/降级直落，语义零变化
// · Redis 挂/未配置 REDIS_URL → 静默降级（复用 hotcache 同一连接，不多建）
// · TTL 300s 兜底；写路径在关键变更点调 invalidateVideoDetailCache 收口
//   （下载/评论增删/审核状态/删除/棋盘与指标回写/比赛归属重扫，见各调用点）
// · 浏览计数（clicks）不入缓存：getVideoDetail 命中后补一次 video_stat 点查
//   （PK 0.1ms）保持展示值实时——每浏览写库+失效会让缓存形同虚设
// · ⚠️ queries.ts 会被客户端 bundle 引到（videoScores 值引用），ioredis 绝不能进
//   客户端图——本模块与 hotcache 同源：零静态 ioredis import，仅 server 侧由
//   hotcache 的 eval("require") 加载，未配置时连模块求值都不碰 Redis
import type { VideoDetail } from "./queries";
import { sharedRedisClient } from "./hotcache";

const VD_KEY_PREFIX = "vd:";
/** 详情缓存 TTL（秒）：收口漏网的变更点最多陈旧 5 分钟自愈 */
const VD_TTL = 300;

/** 读详情缓存。未命中/未配置/异常 → null（调用方直落 MySQL）。 */
export async function videoDetailCacheGet(id: number): Promise<VideoDetail | null> {
  const c = await sharedRedisClient();
  if (!c) return null;
  try {
    const raw = await c.get(VD_KEY_PREFIX + id);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as VideoDetail;
    if (parsed?.id !== id) return null;
    return parsed;
  } catch {
    return null; // 缓存层任何异常都不影响主流程
  }
}

/** 写详情缓存（EX 过期）。失败静默——下次读自动回填。 */
export async function videoDetailCacheSet(id: number, detail: VideoDetail): Promise<void> {
  const c = await sharedRedisClient();
  if (!c) return;
  try {
    await c.set(VD_KEY_PREFIX + id, JSON.stringify(detail), "EX", VD_TTL);
  } catch {
    /* 静默降级 */
  }
}

/** 详情缓存失效（写路径收口）：可传多个 id（重扫/批量变更场景）。失败静默。 */
export async function invalidateVideoDetailCache(...ids: number[]): Promise<void> {
  const c = await sharedRedisClient();
  if (!c || !ids.length) return;
  try {
    await c.del(...ids.map((id) => VD_KEY_PREFIX + id));
  } catch {
    /* 静默降级 */
  }
}
