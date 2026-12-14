// 缓存自驱动预热（2026-11-03 张老师提出：不等过期、TTL 前留 60s 主动重建，
// 访客永远不撞「条目缺失/过期」的阻塞重建——cron 预热本质仍靠 HTTP 访问触发，
// 本模块改为应用内自驱动，与访问解耦）。
//
// ⚠️ 仅活跃槽自驱（2026-12-13 张老师定）：备槽的缓存预热只在部署时进行
//   （server-release.sh / server-deploy.sh 切流前 bash scripts/preheat.sh <备槽端口>
//   的 HTTP 预热），不再定时自驱。原形态下备槽进程同样挂 ticker，每 4 分钟与活跃槽
//   各跑一整套重 fetcher（2026-12-13 22:2x 全站变慢实证：两槽同刻并发重建重 SQL，
//   首页回源 13~20s、心跳成片 30s 超时）。活跃槽由 nginx upstream 配置实时判定，
//   切槽后新活跃槽下一次 tick 自动开始自驱、旧槽自动停，无需重启进程。
//
// 原理（Next 16.3.6 unstable-cache.js 实证）：无请求上下文调用 unstable_cache 包装函数时
// 走 globalThis.__incrementalCache 兜底分支——条目新鲜则直接返回；过期/缺失则执行回调并
// await 落盘（cacheNewResult），**TTL 时钟随之重置**。所以只要保证每个条目在
// TTL-margin 内被成功调用一次，Next 自己的过期计时永远走不到头，访客永远命中热缓存。
//
// 调度：registerPreheat() 把固定参数的刷新闭包挂进注册表，每 15s 扫一遍，
// 凡「距上次成功刷新 > TTL − 60s」且不在跑的 job 就 fire-and-forget 重跑。
// · 单飞（busy 标志）防同条目并发重建；
// · 失败指数退避（15s×2^n 封顶 5min），成功即恢复；退避中访客请求照常兜底（撞过期
//   也只是 300s 档的一次重建，与本模块互不干扰）；
// · 进程刚起时 __incrementalCache 可能未挂、CI 构建期不应碰库——两种情况都不调度。
// · ⚠️ 状态必须挂 globalThis：Next 会把同一模块打进多个服务端 bundle，模块级 Map
//   不是进程单例（2026-11-08 生产实证同槽同任务出现 44～47 份注册表）。
//   所有副本共享同一份 jobs / ticker / kickTimers，杜绝重复预热打满 Next 与 MySQL。
//
// ⚠️ ttlSec 必须与底层 unstable_cache 的 revalidate 一致——约定两条都要引用
//    config.REVALIDATE_HOME_CACHE 同一常量（注册行紧跟查询定义处），禁止写字面量。
// 任务注册分散在查询定义处：queries.ts / title-system.ts / practice.ts 各自紧跟对应
// 缓存条目调用 registerPreheat()（src/instrumentation.ts 启动时 import 触发）。
//
// ⚠️ 全局单飞（2026-12-14 张老师「123 一起做」第③项）：原 tick 每轮把**所有到期**
//   job fire-and-forget 并发启动，多个重 fetcher 同刻打 DB（12-13/14 慢日志实证
//   pb 聚合 / news count / 稀有录像 / team 四条 1.5~5.6s 重 SQL 并列，全站卡顿）。
//   现自驱 tick 与事件 kick 共用同一串行泵：任意时刻最多 1 个 job 在跑，跑完立即
//   接队列里的下一个（不等下一次 15s tick），一轮 10 个任务连续串行约 20s 内跑完。
//
// kickPreheat（2026-11-06 张老师需求）：事件驱动的即时刷新——管理员批量审核完录像
// 后首页动态缓存应立刻失效+重建，不等 TTL（等 4 分钟自驱 = 批量过审的动态 4 分钟
// 不上首页）。与 registerPreheat 的定时自驱互补：
// · trailing 合并窗口（1s）：审核管线逐条 reviewVideo 反复触发时，只在最后一次
//   调用 1s 后重建一次，避免批量 100 条打 100 次重建；
// · 重建直接复用注册的 run 闭包（无请求上下文走 __incrementalCache 兜底分支），
//   成本由本次审核请求的后台任务承担，访客永远命中热缓存；
// · 与自驱 tick 撞车时由全局串行泵排队（2026-12-14），不再各起一路。

/** 活跃槽探针由 instrumentation.ts（仅服务端启动钩子）注入到 globalThis。
 *  ⚠️ 绝不在本模块静态 import node:fs（2026-12-14 CI 判例）：preheat.ts 被客户端
 *  组件链可达，Turbopack 打 /bbs/page 浏览器 bundle 时报「the chunking context
 *  does not support external modules (request: node:fs)」→ build 37s 即 failure。
 *  conf 读取改由 instrumentation.ts 的探针在服务端进程内完成，本模块零 node 依赖。 */
type ActiveSlotProbe = () => boolean | null; // null=环境无判据（dev/无 conf/无 NEXT_DIST_DIR）

/** 我是不是当前活跃槽？备槽不自驱定时预热，只吃部署时 preheat.sh 的 HTTP 预热。
 *  · 判据＝探针每次调用重读 ~/nginx-upstream/saolei-upstream.conf（15s tick 一次）；
 *  · 本地 dev / 无探针 / 无 conf → 默认 true，保持原行为；
 *  · SAOLEI_PREHEAT_ACTIVE=0|1 显式覆盖，供验证与应急。 */
function isActiveSlot(): boolean {
  const override = process.env.SAOLEI_PREHEAT_ACTIVE;
  if (override === "0") return false;
  if (override === "1") return true;
  const probe = (globalThis as typeof globalThis & { __saoleiActiveSlotProbe?: ActiveSlotProbe })
    .__saoleiActiveSlotProbe;
  if (!probe) return true;
  try {
    const r = probe();
    return r === null ? true : r;
  } catch {
    return true;
  }
}

type PreheatJob = {
  run: () => Promise<unknown>;
  ttlMs: number;
  /** 上次成功刷新时刻（epoch ms）；0=从未成功（首跑受 nextTry 错峰约束） */
  last: number;
  /** 最早可重试时刻：首跑错峰 + 失败退避 */
  nextTry: number;
  busy: boolean;
  fails: number;
};

type PreheatState = {
  jobs: Map<string, PreheatJob>;
  started: boolean;
  kickTimers: Map<string, ReturnType<typeof setTimeout>>;
  /** 全局单飞（2026-12-14）：当前在跑的 job 名；任意时刻最多 1 个 */
  active: string | null;
  /** 待跑 job 名（去重），pump 串行排空 */
  queue: string[];
};

// 用进程全局状态而不是模块状态：同一文件被不同服务端 bundle 各加载一次时也只有一个调度器。
const processState = globalThis as typeof globalThis & {
  __saoleiPreheatStateV1?: PreheatState;
};
const state = (processState.__saoleiPreheatStateV1 ??= {
  jobs: new Map<string, PreheatJob>(),
  started: false,
  kickTimers: new Map<string, ReturnType<typeof setTimeout>>(),
  active: null,
  queue: [],
});
// dev 热更新可能复用旧 globalThis 对象（无新字段），补齐避免 undefined
state.active ??= null;
state.queue ??= [];
const { jobs, kickTimers } = state;

const MARGIN_MS = 60_000; // 张老师口径：过期前 1 分钟刷新
const TICK_MS = 15_000;
const MAX_BACKOFF_MS = 5 * 60_000;
const FIRST_RUN_STAGGER_MS = 2500; // 首跑逐个错峰，避免启动瞬间 9 个任务同打连接池

export function registerPreheat(
  name: string,
  ttlSec: number,
  run: () => Promise<unknown>
): void {
  if (jobs.has(name)) return;
  jobs.set(name, {
    run,
    ttlMs: ttlSec * 1000,
    last: 0,
    // 首跑按注册顺序错峰（jobs.size 递增 → 每个任务晚 2.5s）
    nextTry: Date.now() + jobs.size * FIRST_RUN_STAGGER_MS,
    busy: false,
    fails: 0,
  });
  startTicker();
}

function startTicker(): void {
  if (state.started) return;
  state.started = true;
  const timer = setInterval(() => {
    void tick();
  }, TICK_MS);
  // 不阻止进程退出（CI 构建 / 误 import 场景也能干净结束）
  timer.unref?.();
}

// trailing 合并窗口的挂起定时器（同一任务多次 kick 只保留最后一个）
const KICK_DEBOUNCE_MS = 1000;

/** 就绪门：unstable_cache 无请求上下文时依赖 globalThis.__incrementalCache
 *  （缺失时调用会抛 E469）；构建期（next build）也不应碰库 */
function preheatReady(): boolean {
  return (
    process.env.NEXT_PHASE !== "phase-production-build" &&
    !!(globalThis as { __incrementalCache?: unknown }).__incrementalCache
  );
}

/** 全局串行泵（2026-12-14）：一次只跑一个 job，跑完立即接队列下一个。
 *  kick 与自驱 tick 共用本泵 → 审核收口即时刷新与周期重建永不同刻并发。 */
function pump(): void {
  if (state.active || state.queue.length === 0) return;
  const name = state.queue.shift() as string;
  const j = jobs.get(name);
  if (!j || j.busy) {
    // 极端竞态：交给下一次 tick 兜底，同时继续排空队列（微任务免同步递归）
    void Promise.resolve().then(pump);
    return;
  }
  if (!preheatReady()) {
    // 未就绪：清零 last/nextTry 交给就绪后的下一次 tick 兜底
    j.last = 0;
    j.nextTry = 0;
    void Promise.resolve().then(pump);
    return;
  }
  state.active = name;
  j.busy = true;
  void j
    .run()
    .then(() => {
      if (j.last === 0) {
        console.log(`[preheat] ${name} 首次刷新成功`);
      }
      j.last = Date.now();
      j.fails = 0;
      j.nextTry = 0;
    })
    .catch((e: unknown) => {
      j.fails += 1;
      const wait = Math.min(TICK_MS * 2 ** j.fails, MAX_BACKOFF_MS);
      j.nextTry = Date.now() + wait;
      console.error(
        `[preheat] ${name} 刷新失败（第 ${j.fails} 次，${Math.round(wait / 1000)}s 后重试）:`,
        e instanceof Error ? e.message : e
      );
    })
    .finally(() => {
      j.busy = false;
      state.active = null;
      pump();
    });
}

/** 入队（同名单飞去重）；tick 与 kick 都只经此入口，不再直接起 job */
function enqueue(name: string): void {
  if (state.active === name || state.queue.includes(name)) return;
  state.queue.push(name);
  pump();
}

/** 事件驱动即时刷新：标记对应预热任务在合并窗口后立刻重建一次（不等 TTL）。
 *  未注册同名任务时为 no-op；调用方通常配合 revalidateTag 先把条目标脏。 */
export function kickPreheat(name: string): void {
  const prev = kickTimers.get(name);
  if (prev) clearTimeout(prev);
  const timer = setTimeout(() => {
    kickTimers.delete(name);
    if (!jobs.has(name)) return;
    // 就绪门 / 撞车 / 失败退避全部由全局串行泵统一处理（2026-12-14）
    enqueue(name);
  }, KICK_DEBOUNCE_MS);
  timer.unref?.();
  kickTimers.set(name, timer);
}

/** 运维观察用快照（只读）：任务状态 + 挂起中的 kick */
export function preheatDebug(): {
  jobs: Record<string, { last: number; nextTry: number; busy: boolean; fails: number }>;
  pendingKicks: string[];
  active: string | null;
  queue: string[];
} {
  return {
    jobs: Object.fromEntries(
      [...jobs].map(([k, v]) => [k, { last: v.last, nextTry: v.nextTry, busy: v.busy, fails: v.fails }])
    ),
    pendingKicks: [...kickTimers.keys()],
    active: state.active,
    queue: [...state.queue],
  };
}

async function tick(): Promise<void> {
  // 备槽闸（2026-12-13 张老师定）：备槽只在部署时由 preheat.sh 预热，不定时自驱
  if (!isActiveSlot()) return;
  // 就绪门（同上）：构建期 / __incrementalCache 未挂时不调度
  if (!preheatReady()) return;
  const now = Date.now();
  for (const [name, j] of jobs) {
    if (j.busy || now < j.nextTry) continue;
    if (now - j.last < j.ttlMs - MARGIN_MS) continue;
    // 只入队：由全局串行泵决定何时跑，杜绝一轮多个重 fetcher 并发
    enqueue(name);
  }
}
