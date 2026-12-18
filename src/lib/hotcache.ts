// ---------- 首页热路径 Redis L1（2026-12-17 张老师拍板） ----------
//
// 背景：home_board/home_metric 快照读端虽然已是毫秒级，但仍走 Prisma 连接池——
// 池被重任务（他页重查询/管理操作/突发并发）占满时，快照读同样排队。本层把
// 热路径读从 MySQL 彻底剥离：
//   L1 = Redis（纯缓存，无持久化，可随时丢弃）——GET 命中即返，不碰连接池
//   L2 = MySQL home_board / home_metric（持久层，语义权威）
//   L3 = 直算（双 miss 仅冷启动首跑）
// · Redis 挂/未配置 → 全部操作静默返回 null/false，调用方自动落 L2，语义零变化
// · 信封 {v, wm, t}：v=serializeMetric 产出的行集 JSON，wm/watermark、t=update_time 秒
//   ——信封忠实镜像 L2 行，读端语义（水位比对/标脏/超龄）在两层完全一致
// · 每次写 L2（泵换新/首跑自愈）同步写 L1，Redis 永不比 MySQL 旧
// · ⚠️ queries.ts 会被客户端 bundle 引到（videoScores 值引用），ioredis 绝不能进
//   客户端图——用 eval("require") 逃逸打包器静态分析（E394 同源陷阱判例），且仅
//   server 侧（REDIS_URL 配置时）才会真正加载
// · 客户端挂 globalThis：同模块多 server chunk 各持一份连接的判例同 home_metric

type HotClient = {
  status: string;
  connect(): Promise<unknown>;
  get(key: string): Promise<string | null>;
  set(key: string, val: string, mode: "EX", ttl: number): Promise<unknown>;
  scan(
    cursor: number,
    ...args: (string | number)[]
  ): Promise<[string, string[]]>;
  del(...keys: string[]): Promise<unknown>;
  on(ev: string, cb: (...a: unknown[]) => void): void;
};

type HotState = { client?: HotClient; failed?: boolean; lastFail?: number };
const hotG = globalThis as typeof globalThis & { __saoleiHotCacheV1?: HotState };
const hotState = (hotG.__saoleiHotCacheV1 ??= {});

/** 信封 TTL（秒）：≥ 各 job TTL 上限场景由泵写回覆盖，过期仅多一次 L2 回填 */
const HOT_TTL = 900;

/** Redis 侧重启自愈：连接耗尽终结后隔 RETRY_INTERVAL 允许重建一次（应用进程不重启） */
const RETRY_INTERVAL = 5_000;

function logOnce(msg: string): void {
  if (hotState.failed) return;
  hotState.failed = true;
  hotState.lastFail = Date.now();
  console.error(`[hot-cache] ${msg}（此后静默，走 L2）`);
}

/** 懒加载单例连接。未配 REDIS_URL / 客户端 / 非服务端 → null（L2 直落）。 */
async function client(): Promise<HotClient | null> {
  const url = process.env.REDIS_URL;
  if (!url || typeof window !== "undefined") return null;
  // 节流：连接失败后 RETRY_INTERVAL 内不再尝试（防每请求握手空转）
  if (hotState.lastFail && Date.now() - hotState.lastFail < RETRY_INTERVAL) return null;
  if (hotState.client) {
    // 连接已终结（Redis 重启/网络断）：丢弃旧实例允许重建（自愈）
    if (hotState.client.status === "end") {
      hotState.client = undefined;
      hotState.failed = false;
    } else {
      return hotState.client;
    }
  }
  try {
    const req = eval("require") as (m: string) => new (...a: unknown[]) => HotClient;
    const Redis = req("ioredis");
    const c = new Redis(url, {
      lazyConnect: true,
      connectTimeout: 800,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      retryStrategy: (times: number) => (times > 3 ? null : 500),
    });
    c.on("error", () => {}); // 挂全局监听防 unhandled error 事件炸进程
    await c.connect(); // 失败抛出 → 降级 L2，节流后重试
    hotState.client = c;
    hotState.failed = false;
    return c;
  } catch (e) {
    hotState.client = undefined;
    logOnce(`Redis 连接失败: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}

/** 共享连接出口（2026-12-18 录像详情缓存复用同一 Redis 连接，不多建连接）：
 *  语义与内部 client() 完全一致（未配置/挂掉返回 null，调用方自降级）。 */
export async function sharedRedisClient(): Promise<HotClient | null> {
  return client();
}

/** 读信封。任何异常/未命中 → null（调用方落 L2）。 */
export async function hotGet(key: string): Promise<{ v: string; wm: string; t: number } | null> {
  const c = await client();
  if (!c) return null;
  try {
    const raw = await c.get(key);
    if (!raw) return null;
    const env = JSON.parse(raw) as { v: string; wm: string; t: number };
    if (typeof env.v !== "string") return null;
    return env;
  } catch (e) {
    logOnce(`GET ${key} 失败: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}

/** 写信封（EX 过期）。失败静默——L2 是权威，下次读自动回填。
 *  ttlSec：板块快照用默认 HOT_TTL；秒级时效数据（在练名单）显式传短 TTL。 */
export async function hotSet(
  key: string,
  env: { v: string; wm: string; t: number },
  ttlSec = HOT_TTL
): Promise<void> {
  const c = await client();
  if (!c) return;
  try {
    await c.set(key, JSON.stringify(env), "EX", ttlSec);
  } catch (e) {
    logOnce(`SET ${key} 失败: ${e instanceof Error ? e.message : e}`);
  }
}

/** 按前缀删键（标脏收口用；键空间几十个，SCAN 一轮即完）。失败静默。 */
export async function hotDelPrefix(prefix: string): Promise<void> {
  const c = await client();
  if (!c) return;
  try {
    let cursor = 0;
    do {
      const [next, keys] = await c.scan(cursor, "MATCH", `${prefix}*`, "COUNT", 100);
      if (keys.length) await c.del(...keys);
      cursor = Number(next);
    } while (cursor !== 0);
  } catch (e) {
    logOnce(`DEL ${prefix}* 失败: ${e instanceof Error ? e.message : e}`);
  }
}
