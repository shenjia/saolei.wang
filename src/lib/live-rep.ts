/**
 * 排行局「旁观」rep 落盘与下发（2026-11-27 张老师需求）。
 *
 * 形态：服务端按 gameId 存每局 EVF（含踩雷/重开的未完成局），观众端轮询拿
 * 已封口的局自动连播——旁观形态，无进度条、无「回放/上一局」字样。局级 rep
 * 天然消除了实时观战的场外报点作弊，也绕开长连接扇出/时钟同步的成本。
 *
 * 落盘结构（data/live-rep/<uid>/，已 gitignore；⚠️ 必须放在 public 之外——
 * pending 是进行中局的完整快照（含全部雷位），public 下会被静态直下、
 * 破坏「局级 rep 消除报点作弊」的设计前提；下发一律走 /api/watch/rep 粉丝闸）：
 *   state.json              { gameId, lastAt, level, sessionId } 当前活跃局（心跳保活）
 *   pending/<gameId>.evf    本局最新快照（每次心跳原子覆盖，绝不对客户端下发）
 *   reps/<gameId>.evf       已封口局（观众经 /api/watch/rep 鉴权拉取）
 *   index.json              { uid, reps: [...] } 已封口局队列（≤20 条 / 24h）
 *
 * **旁观会话 sessionId（2026-11-28 张老师定）**：玩家从未旁观 → 开始即开一场
 * 新会话，state 与该场封口的每条 rep 都打上同一 sessionId。feed **只下发当前
 * 这一场的 rep**：玩家停止后不再下发录像；开新一场只下发新录像（上一场的
 * 旧 rep 仍在 index 里做 24h 滚动清理，但永不再下发）。
 * 「开新会话」判定：state 不存在（从未旁观；2026-12-02 方案B 起 sealIfStale
 * 超时封口后**不再摘 state**）、或**换局**且心跳已超 LIVE_STALE_MS（停了又
 * 开新局）、或旧 state 无 sessionId（部署遗留）。
 * 同局卡顿超时后恢复**沿用**——不是停止，否则同局被切成两场。
 *
 * 封口时机：换局（重开/切级别/新局）、局终 final 心跳、观众轮询发现的超时局。
 * 封口优先用 pending 文件——即便权威已清内存（30min TTL）或败局没落盘，
 * 最后 3 秒的快照仍在，重开/断线的局不会丢。
 *
 * 安全：gameId 硬校验（路径穿越防护）；EVF 只供观看，绝不入 video 表、
 * 绝不参与排行判定；观看权由 feed 路由的粉丝闸+黑名单控制，本模块不鉴权。
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { buildRankedEvf } from "./evfwrite";
import { parseEvf } from "./evf";
import { prisma } from "./db";
import { hotGet, hotSet } from "./hotcache";
import { dualTitles } from "./title-system";
import { authorityAuthHeaders, authorityBaseFor } from "@/core/src/lib/authority-endpoint";
import { BOARD_SIZE, type VideoLevel } from "./config";

const ROOT = path.join(process.cwd(), "data", "live-rep");
const KEEP_COUNT = 20;
const KEEP_MS = 24 * 60 * 60 * 1000;
/** state 超过此时时长未心跳＝玩家已断线，观众轮询时触发封口（3s 心跳 × 4 倍余量） */
export const LIVE_STALE_MS = 12_000;

/** 客户端上传来源（/api/watch/upload，2026-12-12 张老师需求）判停窗口：客户端按
 *  完整局粒度上传（无 3s 心跳），一局高级远超 12s——「5 分钟没收到新录像即从
 *  在线练习列表移除」单独定窗 */
export const LIVE_API_STALE_MS = 5 * 60_000;

/** 判停窗口按来源取值：src="api"（客户端上传）＝5 分钟，网页心跳＝12s */
export function staleMsFor(s?: { src?: string } | null): number {
  return s?.src === "api" ? LIVE_API_STALE_MS : LIVE_STALE_MS;
}

/** 列表宽限（2026-12-02 方案A 张老师定）：心跳停后此时间内、且本场/最近一场有
 *  封口 rep 的玩家保留在「正在练习」列表，灰点标「上一局已结束」、点击不跳转
 *  ——治局间空档（重开→新局首格前心跳停发）造成的列表人数 1↔0 闪烁（郭维兵
 *  判例：高级连刷局间盯盘 >12s 即反复进出名单）。60s＝覆盖典型「重开后看盘
 *  思考」空档；挂机局另由客户端心跳封顶（方案B）兜住，不会永挂 */
export const LIVE_GRACE_MS = 60_000;

/** 无观众快照降频间隔（2026-11-30 旁观快照减负方案①）：零观众是常态，原实现
 *  每 3s 全量拉快照——事件流含鼠标轨迹随局长膨胀到 MB 级，权威端 sort+stringify
 *  阻塞单线程事件循环、跨地域走公网占带宽，玩家反馈「开旁观后右键/双击延迟严重」
 *  （11-30 排查结论：权威进程的快照导出尖峰把 WS 输入 patch 顶到秒级）。
 *  有观众或 final 心跳不降频；零观众时距上次成功快照不足此间隔的心跳只轻量刷
 *  state（判活），跳过拉取 */
const SNAP_IDLE_INTERVAL_MS = 30_000;

/** 增量快照缓存（2026-11-30 方案③）：key=`<uid>:<gameId>`，lastSeq=已拿到的
 *  服务端事件流末端 seq，events=本局全量事件流（无 seq，保持 seq 序）。下个
 *  心跳带 sinceSeq=lastSeq 只拉新增；衔接校验（新增每条 seq > lastSeq）通过
 *  后按序追加——权威端只导出增量，不再每 3s 全量 sort+stringify。缓存条目
 *  挂 globalThis（Turbopack dev 多 bundle 实例化，同 __liveViewers 口径）；
 *  封口/换局/超时摘除时清理（dropSnapCache），上限 200 条防膨胀（活跃条目≈
 *  有观众的玩家数，现实远小于上限） */
type LiveSnapEvent = { mouse: number; x: number; y: number; sec: number; hun: number; ms?: number };
type SnapCacheEntry = { lastSeq: number; events: LiveSnapEvent[] };
type SnapCacheGlobal = { __liveSnapCache?: Map<string, SnapCacheEntry> };
const snapG = globalThis as typeof globalThis & SnapCacheGlobal;
const snapCache: Map<string, SnapCacheEntry> = snapG.__liveSnapCache ?? (snapG.__liveSnapCache = new Map());

function setSnapCache(key: string, entry: SnapCacheEntry) {
  while (snapCache.size >= 200) {
    const first = snapCache.keys().next().value;
    if (first === undefined) break;
    snapCache.delete(first);
  }
  snapCache.set(key, entry);
}

/** 封口/换局/超时摘除时清增量缓存：局已终，缓存留着只会被换局后的新 gameId
 *  挤掉，主动删防 Map 膨胀 */
function dropSnapCache(uid: number, gameId: string) {
  snapCache.delete(`${uid}:${gameId}`);
}

/* ---- 观众计数（2026-11-27 14:12 张老师需求）----
 * feed 路由每次被粉丝拉取时上报（feedViewerTouch）；心跳响应带回
 * viewers（练习页「自定义」tab 变「x人旁观」）。内存单例（dev 单进程
 * 足够，不落盘）：key＝`<被旁观玩家uid>:<观众uid>` → { first, last }，
 * 超过 VIEWER_TTL_MS 的对子视为离场；离场后宽限 VIEWER_GRACE_MS 内回来
 * 沿用原 first（气泡「真实旁观时长」，2026-11-30），超宽限才清档；
 * 对外展示的名单/人数统一走 displayedViewerSessions（见下方对局保留层）。
 * ⚠️ 单例必须挂 globalThis（2026-11-27 15:15 实证）：Turbopack dev 下
 * page bundle 与 API route bundle 各自实例化本模块，模块级变量不互通
 * （feed touch 写入、user page SSR 读到 0）——globalThis 强制跨 bundle
 * 共享同一 Map。 */
/* 判活 TTL＝75s（2026-12-30 由 15s 上调）：Chrome 对隐藏 >5min 的后台标签页做
 * 密集定时器节流，把旁观页 setInterval(3000) 的 feed 轮询压成 60s 一跳（实测生产
 * 日志间隔精确 59–62s 且对齐每分钟固定秒数）。15s TTL 会把一直开着的后台观众
 * 每 60s 误判成「进场 15s → 离场 45s」循环弹「XX来了」。75s 大于节流周期并留余量，
 * 后台挂着的观众不再误掉线；真关页的人由对局保留层在局终统一摘除。 */
const VIEWER_TTL_MS = 75_000;
/** 断档宽限（2026-11-30 张老师定「气泡改成真实旁观时长」）：心跳断档超 VIEWER_TTL_MS
 *  即离场（名单/人数不再含他，判活口径不变），但**宽限期内回来沿用原 first**——
 *  网络抖动、短暂离开页面都不算「重新旁观」，气泡里的「已旁观 N 分钟」不归 1 重走；
 *  断档超宽限才真正清档，再看算新一轮 */
const VIEWER_GRACE_MS = 5 * 60_000;
/** 观众在场记录：last＝最近一次拉 feed 的时刻（TTL 判活），first＝本轮连续
 *  在场的起始时刻（旁观时长口径，2026-11-28 张老师定）。离场超 TTL 即出名单，
 *  宽限期内回来沿用 first（2026-11-30「真实旁观时长」）；超宽限对子才被清掉，
 *  再看算新一轮——时长从重新进入起算 */
type LiveViewerSeen = { first: number; last: number };
type LiveViewerGlobal = { __liveViewers?: Map<string, LiveViewerSeen>; __liveViewersSweep?: number };
const viewerG = globalThis as typeof globalThis & LiveViewerGlobal;
const viewerLastSeen: Map<string, LiveViewerSeen> =
  viewerG.__liveViewers ?? (viewerG.__liveViewers = new Map<string, LiveViewerSeen>());
const lastSweepBox = { get: () => viewerG.__liveViewersSweep ?? 0, set: (v: number) => { viewerG.__liveViewersSweep = v; } };

/** 观众拉 feed 时记录在场（feed 路由调用；被旁观玩家本人不算观众） */
export function feedViewerTouch(streamerUid: number, viewerUid: number): void {
  const now = Date.now();
  const key = `${streamerUid}:${viewerUid}`;
  const prev = viewerLastSeen.get(key);
  /* 在册（含宽限期内断档的）只刷新 last，first 保持首次进入时刻；宽限期内回来
     沿用原计时（2026-11-30「真实旁观时长」），超宽限才算新一轮 */
  viewerLastSeen.set(
    key,
    prev && now - prev.last <= VIEWER_GRACE_MS ? { first: prev.first, last: now } : { first: now, last: now },
  );
  /* 惰性清理：整表 15s 扫一次，断档超宽限的对子才真正离场清档 */
  if (now - lastSweepBox.get() < VIEWER_TTL_MS) return;
  lastSweepBox.set(now);
  for (const [k, v] of viewerLastSeen) {
    if (now - v.last <= VIEWER_GRACE_MS) continue;
    viewerLastSeen.delete(k);
  }
}

/** 当前活跃观众 uid（被旁观玩家侧名单气泡用）——与 viewerCount 共用同一展示名单、同一 TTL，
 *  不在线观众不会出现在名单里；数组按 uid 升序，最终展示顺序由名单接口按军衔排。 */
export function activeViewerIds(streamerUid: number): number[] {
  return displayedViewerSessions(streamerUid).map((s) => s.uid);
}

/** 当前活跃观众及其连续在场起始时刻（名单气泡「旁观 N 分钟」用）——与 activeViewerIds
 *  同一判活口径（15s 内拉过 feed），first 即本轮首次进入时刻 */
export function activeViewerSessions(streamerUid: number): { uid: number; firstAt: number }[] {
  const prefix = `${streamerUid}:`;
  const now = Date.now();
  const out: { uid: number; firstAt: number }[] = [];
  for (const [key, v] of viewerLastSeen) {
    if (!key.startsWith(prefix) || now - v.last > VIEWER_TTL_MS) continue;
    const uid = Number(key.slice(prefix.length));
    if (Number.isInteger(uid) && uid > 0) out.push({ uid, firstAt: v.first });
  }
  return out.sort((a, b) => a.uid - b.uid);
}

/** 当前观众数（被旁观玩家侧：心跳响应带回）——与展示名单 displayedViewerSessions 同一口径 */
export function viewerCount(streamerUid: number): number {
  return syncViewerDisplay(streamerUid, false).size;
}

/* ---- 展示名单对局保留层（2026-12-30 张老师定）----
 * 张老师原话：「新观众可以及时显示，观众离开，就算真的检测到了，也应该等到这一局完了
 * 后再显示，不要在对局过程中减少观众人数」。
 * 口径：
 *  1) 新观众（在 75s 活跃表内）合并进展示名单即刻生效——所有读路径（心跳、feed、
 *     hover 名单、在线练习列表人数）共享同一张 displayed 表，天然一致；
 *  2) 对局进行中（心跳带 inGame=true）只增不减：离场者保留在展示名单里（firstAt 也
 *     沿用首次进入时刻，回来不归零）；非心跳读路径只合并不删（唯一天然释放条件是
 *     心跳报告本局已结束，或下方安全兜底）；
 *  3) 局终/结算期心跳（inGame=false，含 final 心跳与结算面板前 3 分钟每 3s 心跳）到达时
 *     立即把展示名单清除到当前活跃名单——本局内累积的真实离场统一在这一刻释放；
 *  4) 安全兜底：①某观众持续缺席超 VIEWER_HOLD_MAX_MS（15min）强制清除；②玩家自身
 *     心跳停发超 VIEWER_HOLD_STREAMER_OFF_MS（30s，关页/掉线/结算挂 3 分钟后停发）→
 *     展示名单自动对齐活跃表，防玩家关页后残留名单永久僵死。
 *  兼容旧 bundle：旧客户端心跳不带 inGame → 路由按 inGame=false 处理（每次心跳都清除），
 *  行为退化为旧即时口径（叠加 75s TTL 后后台观众本就不再闪）。 */
const VIEWER_HOLD_MAX_MS = 15 * 60_000;
const VIEWER_HOLD_STREAMER_OFF_MS = 30_000;
type ViewerDisplayState = {
  viewers: Map<number, number>;
  lastHeartbeatAt: number;
  absentSince: Map<number, number>;
};
const displayG = globalThis as typeof globalThis & { __liveViewerDisplay?: Map<number, ViewerDisplayState> };
const viewerDisplayMap: Map<number, ViewerDisplayState> =
  displayG.__liveViewerDisplay ?? (displayG.__liveViewerDisplay = new Map<number, ViewerDisplayState>());

function ensureViewerDisplay(streamerUid: number): ViewerDisplayState {
  let st = viewerDisplayMap.get(streamerUid);
  if (!st) {
    st = { viewers: new Map(), lastHeartbeatAt: 0, absentSince: new Map() };
    viewerDisplayMap.set(streamerUid, st);
  }
  return st;
}

function syncViewerDisplay(streamerUid: number, pruneDepartures: boolean): Map<number, number> {
  const now = Date.now();
  const st = ensureViewerDisplay(streamerUid);
  const active = activeViewerSessions(streamerUid);
  const activeIds = new Set(active.map((a) => a.uid));
  for (const a of active) {
    const prev = st.viewers.get(a.uid);
    st.viewers.set(a.uid, prev !== undefined ? Math.min(prev, a.firstAt) : a.firstAt);
    st.absentSince.delete(a.uid);
  }
  const streamerOffline = st.lastHeartbeatAt > 0 && now - st.lastHeartbeatAt > VIEWER_HOLD_STREAMER_OFF_MS;
  if (pruneDepartures || streamerOffline) {
    for (const uid of [...st.viewers.keys()]) {
      if (!activeIds.has(uid)) st.viewers.delete(uid);
    }
    st.absentSince.clear();
  } else {
    for (const [uid] of st.viewers) {
      if (activeIds.has(uid)) continue;
      const since = st.absentSince.get(uid) ?? now;
      st.absentSince.set(uid, since);
      if (now - since > VIEWER_HOLD_MAX_MS) {
        st.viewers.delete(uid);
        st.absentSince.delete(uid);
      }
    }
  }
  return st.viewers;
}

/** 练习者心跳上报对局进行中标记：inGame=true 对局中只增不减；inGame=false 局终/结算即清离场 */
export function touchStreamerViewerDisplay(streamerUid: number, inGame: boolean): void {
  const st = ensureViewerDisplay(streamerUid);
  st.lastHeartbeatAt = Date.now();
  syncViewerDisplay(streamerUid, !inGame);
}

/** 展示中观众及其连续旁观起始时刻（心跳/feed 的 viewerList、hover 名单、viewerCount 同源） */
export function displayedViewerSessions(streamerUid: number): { uid: number; firstAt: number }[] {
  const map = syncViewerDisplay(streamerUid, false);
  return [...map.entries()]
    .map(([uid, firstAt]) => ({ uid, firstAt }))
    .sort((a, b) => a.uid - b.uid);
}

/** 心跳/feed 响应下发的观众行（2026-11-30「xx来了」用）：uid + 姓名 + 军衔
 *  （title：2026-11-30 张老师需求「『XX来了』文案在名字后加军衔徽章」——徽章按**军衔名**
 *  渲染，客户端按观看者体系决定显不显示（人神界体系不加））。
 *  en（2026-12-10 英文站名单显示英文名）：english_name，为空串＝无英文名，客户端回落中文
 *  min（2026-12-12 客户端 API「watchers」需求）：本轮连续旁观分钟数——按 firstAt
 *  （本轮首次进入时刻，宽限期内回来沿用原计时）起算向下取整，与练习页气泡
 *  「已旁观 N 分钟」同一口径 */
export type LiveViewerRow = { uid: number; name: string; en: string; title: string; min: number };

/* 观众姓名短缓存（2026-11-30）：心跳每 3s 一次，不能每次都打库——uid→{name, title, at}，
 * TTL 内直接复用；与观众 Map 同样挂 globalThis（Turbopack dev 下 API route bundle
 * 多实例化，模块级变量不互通，见上方 __liveViewers 注）。用户改名后最多
 * VIEWER_NAME_TTL_MS 内生效，对「xx来了」这类瞬时提示足够。
 * title＝军衔名（2026-11-30 徽章需求）：与 /api/watch/viewers、/api/watch/online 同口径
 * ——按**当前**高级成绩 exp_time 经 dualTitles 评定（预备役＝无高级成绩）。与两接口的
 * 差别仅在于这里走 TTL 缓存（成绩变动后最多 5 分钟徽章才更新，瞬时提示可接受） */
const VIEWER_NAME_TTL_MS = 5 * 60_000;
type ViewerNameGlobal = { __liveViewerNames?: Map<number, { name: string; en: string; title: string; at: number }> };
const viewerNameG = globalThis as typeof globalThis & ViewerNameGlobal;
const viewerNameCache: Map<number, { name: string; en: string; title: string; at: number }> =
  viewerNameG.__liveViewerNames ?? (viewerNameG.__liveViewerNames = new Map());

/** 活跃观众名单 + 姓名 + 军衔（心跳/feed 响应 viewerList）：与 viewerCount / displayedViewerSessions
 *  同一展示名单口径（局内只增不减），姓名/军衔走短缓存——未命中/过期的 uid 合并一次 findMany 回填（user 与
 *  user_scores 两条查询并行，总司令阈值走 unstable_cache 不打库）。查不到的 uid（已注销）
 *  姓名落空串，客户端不显示该行。 */
export async function activeViewersWithNames(streamerUid: number): Promise<LiveViewerRow[]> {
  const rows = displayedViewerSessions(streamerUid);
  if (!rows.length) return [];
  const now = Date.now();
  const missing = rows
    .map((r) => r.uid)
    .filter((uid) => {
      const c = viewerNameCache.get(uid);
      return !c || now - c.at > VIEWER_NAME_TTL_MS;
    });
  if (missing.length) {
    const bigIds = missing.map((uid) => BigInt(uid));
    /* user 与 user_scores 并行查（与 /api/watch/viewers 同两条查询） */
    const [users, scores] = await Promise.all([
      prisma.user.findMany({
        where: { id: { in: bigIds } },
        select: { id: true, chineseName: true, englishName: true, sex: true, status: true },
      }),
      prisma.userScores.findMany({
        where: { id: { in: bigIds } },
        select: { id: true, expTime: true },
      }),
    ]);
    const scoreMap = new Map(scores.map((s) => [Number(s.id), Number(s.expTime ?? 0)]));
    /* 军衔评定输入：与 /api/watch/viewers 逐字段同口径——ranked＝status=0 且有高级成绩
     * （军衔制本就不看 ranked，只有旧版称号判布衣用；这里一并算好备用） */
    const titleRows = users.map((u) => {
      const uid = Number(u.id);
      const expTime = scoreMap.get(uid) ?? 0;
      return { userId: uid, expTime, ranked: u.status === 0 && expTime > 0, sex: u.sex };
    });
    /* dualTitles 返回与传入行序严格对齐的数组（title-system.ts 注），按下标取 */
    const titles = await dualTitles(titleRows);
    const got = new Map(users.map((u, i) => [Number(u.id), { name: u.chineseName, en: u.englishName ?? "", title: titles[i].m }]));
    for (const uid of missing) {
      const g = got.get(uid);
      /* 查不到也落缓存（空名）：避免已注销 uid 每 3s 重复打库。注销 uid 无军衔落预备役
       * （客户端见空名即整行不显示，title 不会被用到） */
      viewerNameCache.set(uid, {
        name: typeof g?.name === "string" ? g.name : "",
        en: typeof g?.en === "string" ? g.en : "",
        title: g?.title || "预备役",
        at: now,
      });
    }
    /* 缓存清理：超过 2000 条时清掉过期项，防长期运行膨胀 */
    if (viewerNameCache.size > 2000) {
      for (const [k, v] of viewerNameCache) if (now - v.at > VIEWER_NAME_TTL_MS) viewerNameCache.delete(k);
    }
  }
  return rows.map((r) => {
    const c = viewerNameCache.get(r.uid);
    /* min：本轮连续旁观分钟数（firstAt 起算向下取整，与气泡「已旁观 N 分钟」同口径） */
    const min = Math.max(0, Math.floor((Date.now() - r.firstAt) / 60_000));
    return { uid: r.uid, name: c?.name ?? "", en: c?.en ?? "", title: c?.title || "预备役", min };
  });
}

/** 与权威 isSafeGameId 同口径：<slot>-<uuid> / <region>-<slot>-<uuid> */
function isSafeGameId(id: unknown): id is string {
  return typeof id === "string" && id.length >= 8 && id.length <= 80
    && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(id);
}

export interface LiveRepState {
  gameId: string;
  lastAt: number;
  level: VideoLevel;
  /** 旁观会话 id（2026-11-28 张老师定）：本次「开始 → 停止」一轮的唯一标识，
   *  由 heartbeat 在开新会话时生成；封口时写进 LiveRepMeta——feed 据此只下发
   *  当前这一场的 rep。旧 state 无此字段＝部署前遗留，下一次心跳按新会话处理 */
  sessionId?: string;
  /** 允许旁观（2026-11-27 张老师定，玩家开关，缺省 true）：false＝玩家关掉了
   * 旁观（或旧 state 无此字段默认允许） */
  allow?: boolean;
  /** 当前局胜负（2026-11-27 18:54 张老师定：观众端优先放已完成局）——
   *  取自最近一次成功快照的 won；取数失败缺省 undefined（封口按未完成算） */
  won?: boolean;
  /** 当前局完成百分比（2026-11-27 19:21 张老师定）：已开安全格 ÷ 总安全格，
   *  0-100 整数；权威快照自带格态数组，无额外开销。取数失败缺省 undefined */
  progress?: number;
  /** 当前局时长毫秒（2026-11-27 19:31 张老师定：服务端选局「时长最长」
   *  的依据）——快照 scoreMs（事件流末端）；取数失败缺省 undefined */
  scoreMs?: number;
  /** 比赛模式（2026-11-27 20:30 张老师定）：本局属于比赛时存比赛 id + 全称
   *  （心跳从练习页 comp 参数带上；非比赛局心跳不带字段自动清空）——
   *  观众端提醒/主页标记/旁观页「正在参加xxx」显示用 */
  compId?: number;
  compName?: string;
  /** 比赛倒计时终点（Unix 秒，2026-11-27 21:25 张老师定：旁观页比赛名后
   *  剩余时间括号显示）——窗口赛=个人窗口结束、集体赛=比赛结束（练习页
   *  comp.end 原值透传） */
  compEnd?: number;
  /** 上次成功快照时刻（2026-11-30 无观众降频用）：换局即作废（按 gameId 采信）；
   *  0/缺省＝本局尚未拉过快照（下一心跳立即拉） */
  snapAt?: number;
  /** 状态来源（2026-12-12 客户端上传 API）：缺省＝网页心跳（12s 判停）；
   *  "api"＝客户端完整局上传（/api/watch/upload，5 分钟判停，见 staleMsFor） */
  src?: string;
}

export interface LiveRepMeta {
  gameId: string;
  level: VideoLevel;
  w: number;
  h: number;
  bbbv: number;
  scoreMs: number;
  won: boolean;
  at: number;
  /** 所属旁观会话（2026-11-28 张老师定）：封口时从 state 抄来。feed 只下发
   *  与当前 state.sessionId 相符的 rep；旧 index 条目无此字段＝永不匹配 */
  sessionId?: string;
  /** 玩家放弃的局（2026-11-29 22:50 张老师报「玩家开局后又重新开始，旁观页会
   *  一直卡在之前的进度里」）：换局封口（重开/切级别，**未发 final**）＝true；
   *  final 心跳封口（正常打完，含踩雷局）/ 超时兜底封口（断线）＝false/缺省。
   *  观众端据此决定：被放弃的残局观众**不必看完**——玩家一开新局立即跳过，
   *  弹「玩家已重新开始，对局中（xx%）」；正常打完的局照常播完（连播语义不变）。
   *  旧 index 条目无此字段＝按 false（向后兼容） */
  abandoned?: boolean;
}

export interface LiveRepIndex {
  uid: number;
  reps: LiveRepMeta[];
}

const uidDir = (uid: number) => path.join(ROOT, String(uid));
const stateFile = (uid: number) => path.join(uidDir(uid), "state.json");
const indexFile = (uid: number) => path.join(uidDir(uid), "index.json");
const pendingFile = (uid: number, gameId: string) => path.join(uidDir(uid), "pending", `${gameId}.evf`);
const repFile = (uid: number, gameId: string) => path.join(uidDir(uid), "reps", `${gameId}.evf`);

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

function atomicWrite(file: string, data: string | Uint8Array) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, file);
}

export function getState(uid: number): LiveRepState | null {
  const s = readJson<LiveRepState>(stateFile(uid));
  return s && isSafeGameId(s.gameId) && typeof s.lastAt === "number" ? s : null;
}

/** 新旁观会话 id：时间戳前缀（可读、单调）+ 随机后缀（同一毫秒开始不撞） */
function newSessionId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function getIndex(uid: number): LiveRepIndex {
  const idx = readJson<LiveRepIndex>(indexFile(uid));
  return idx && Array.isArray(idx.reps) ? idx : { uid, reps: [] };
}

/**
 * 当前旁观会话的已封口 rep（2026-11-28 张老师定，feed 唯一选局数据源）。
 *
 * 口径：玩家**未在练习** → 恒空（停止后 feed 不再下发录像；刷新旁观页也不会
 * 拿到上一场的录像）。进行中 → 只返回 state.sessionId 相符的 rep（开新一场只下
 * 新录像）；部署前遗留的无 sessionId 旧条目永不匹配。
 *
 * ⚠️ 调用前必须已执行 sealIfStale——玩家断线未发 final 的最后一局要先封口
 *    进队列，否则本函数读到的是 state 已摘（＝已停止）→ 最后一局不下发。
 *    现有调用序（feed 路由）：sealIfStale → 本函数，已满足。
 */
export function currentSessionReps(uid: number): LiveRepMeta[] {
  const s = getState(uid);
  if (!s || !s.sessionId || s.allow === false) return [];
  if (Date.now() - s.lastAt >= staleMsFor(s)) return [];
  return getIndex(uid).reps.filter((r) => r.sessionId === s.sessionId);
}

/** 玩家是否「正在练习」（可被旁观）：有活跃 state 且心跳在判停窗口内（按来源
 *  取 staleMsFor：网页心跳 12s / 客户端上传 5 分钟）且未关旁观 */
export function isLiveNow(uid: number): boolean {
  const s = getState(uid);
  return !!s && Date.now() - s.lastAt < staleMsFor(s) && s.allow !== false;
}

/** 玩家名缓存（2026-11-27 20:11 张老师定：EVF 玩家标识与排行模式一致「#id 玩家名」，
 *  不再是「#8x8」尺寸）——主键查询虽轻，但心跳 3s 一次，加 5min TTL 缓存免无谓打表；
 *  改名最长 5min 后反映进新局 EVF（观看标识非敏感场景可接受）。 */
const nameCache = new Map<number, { name: string; at: number }>();
async function playerLabel(uid: number): Promise<string> {
  const c = nameCache.get(uid);
  if (c && Date.now() - c.at < 300_000) return c.name;
  let name = "";
  try {
    const u = await prisma.user.findUnique({ where: { id: BigInt(uid) }, select: { chineseName: true } });
    name = u?.chineseName ?? "";
  } catch { /* 查库失败：留空名，snapshotToEvf 兜底旧尺寸标识 */ }
  nameCache.set(uid, { name, at: Date.now() });
  return name;
}

/** 权威快照 → EVF。快照字段口径与 report 路由的反作弊凭据同源。
 *  player 标识（2026-11-27 20:11 张老师定）：与排行模式同口径「#uid 玩家名」；
 *  查不到名（刚注册即开始练习等极端情况）兜底旧「#宽x高」尺寸标识。 */
function snapshotToEvf(g: {
  width: number; height: number; mines: number; board: number[];
  bbbv: number; scoreCsec: number; scoreMs?: number;
  nf: boolean; questionMarks: boolean;
  startedAt?: number; overAt?: number; won?: boolean;
  events: { mouse: number; x: number; y: number; sec: number; hun: number; ms?: number }[];
}, label: string): Uint8Array {
  return buildRankedEvf({
    width: g.width,
    height: g.height,
    mines: g.mines,
    board: Uint8Array.from(g.board),
    questionMarks: g.questionMarks,
    nf: g.nf,
    bbbv: g.bbbv,
    scoreCsec: g.scoreCsec,
    scoreMs: g.scoreMs,
    won: false, // 观看用途恒按未完成局导出；胜负只进 meta 供展示，不参与排行
    events: g.events,
    player: label || `#${g.width}x${g.height}`,
    startedAtMs: g.startedAt && g.startedAt > 0 ? g.startedAt : undefined,
    endedAtMs: g.overAt && g.overAt > 0 ? g.overAt : undefined,
  });
}

export interface HeartbeatResult {
  ok: boolean;
  error?: string;
  sealed?: string[];
}

/* 比赛全称缓存（2026-11-27 20:30 张老师定）：比赛名不可变，命中即永缓存；
 * 查库失败不缓存（下个心跳重试）。心跳 3s 一次不能每次打表 */
const compNameCache = new Map<number, string>();
async function compNameOf(compId: number): Promise<string | undefined> {
  const hit = compNameCache.get(compId);
  if (hit) return hit;
  try {
    const t = await prisma.tournament.findUnique({ where: { id: BigInt(compId) }, select: { name: true } });
    if (t?.name) {
      compNameCache.set(compId, t.name);
      return t.name;
    }
  } catch { /* 下个心跳重试 */ }
  return undefined;
}

/** 比赛终点兜底缓存（2026-11-27 21:40）：客户端旧 bundle 不带 compEnd 时
 *  服务端查 Tournament.endTime（比赛终点不可变，命中永缓存）。窗口赛的
 *  个人窗口终点可能与比赛终点不同——仅作旧客户端兜底，新客户端以心跳
 *  传来的 sess.endTime 为准 */
const compEndCache = new Map<number, number>();
async function compEndOf(compId: number): Promise<number | undefined> {
  const hit = compEndCache.get(compId);
  if (hit) return hit;
  try {
    const t = await prisma.tournament.findUnique({ where: { id: BigInt(compId) }, select: { endTime: true } });
    if (t?.endTime) {
      const endN = Number(t.endTime);
      if (Number.isFinite(endN) && endN > 0) {
        compEndCache.set(compId, endN);
        return endN;
      }
    }
  } catch { /* 下个心跳重试 */ }
  return undefined;
}

/**
 * 心跳：换局先封口旧局 → 拉权威快照写 pending → 更新 state → final 时封口本局。
 * @param final 局终心跳（finish 消息到达后客户端补发），立即封口本局
 * @param allow 允许旁观（2026-11-27 张老师定）：false 落进 state——观众端判停；
 *   final 心跳照常封口（本局 rep 不丢）
 * @param compId 比赛模式（2026-11-27 20:30 张老师定）：>0＝本局属该比赛
 *   （练习页 comp.id）——state 带 compId/compName 供观众端展示；非比赛局
 *   心跳不带字段，state 自动清空（退出比赛模式旁观标记即时切回练习）
 * @param compEnd 比赛倒计时终点（Unix 秒，21:25 张老师定）：随 compId 落
 *   state，旁观页比赛名后剩余时间括号显示 */
export async function heartbeat(uid: number, gameId: string, level: VideoLevel, final: boolean, allow = true, compId?: number, compEnd?: number): Promise<HeartbeatResult> {
  if (!isSafeGameId(gameId)) return { ok: false, error: "gameId 非法" };
  const sealed: string[] = [];
  const prev = getState(uid);
  if (prev && prev.gameId !== gameId) {
    /* 换局封口＝玩家放弃（重开/切级别，未发 final）→ abandoned=true */
    const done = seal(uid, prev.gameId, true);
    if (done) sealed.push(prev.gameId);
    dropSnapCache(uid, prev.gameId); // 旧局增量缓存作废（防 Map 膨胀）
  }
  /* 旁观会话（2026-11-28 张老师定「停止后 feed 不应再下发录像，开新一场只下
   * 新录像」）——开新会话的判据，三条任一成立：
   *   ① state 不存在（从未旁观。2026-12-02 方案B 起 sealIfStale 超时封口后
   *      **不再摘 state**——挂机恢复同局时读到旧 state＝会话沿用，见下方 ⚠️）
   *   ② **换局** 且 state 心跳已超时（玩家停了又回来开新局——没人轮询时 state
   *      残留，这是「上一场结束」的权威边界）
   *   ③ 旧 state 无 sessionId（部署前遗留，下一次心跳按新会话处理）
   * 其余一律沿用（同一场内 3s 心跳保活 / 换局 / **同局卡顿 >12s 后恢复** /
   * **2026-12-02 挂机（心跳封顶）后恢复同局**——state 保留，同局沿用会话）。
   * ⚠️ 同局超时**必须沿用**（11-28 02:11 沙箱实测踩到）：只看「心跳超时」会把
   *    卡顿（切标签页 / 休眠恢复 / 网络抖动 / 挂机后回来）误判成停止——同局被
   *    切成两场，前半场的 rep 永不再下发，观众眼前录像凭空消失。原实现靠
   *    sealIfStale 摘 state 兜出「停止→新局」边界；2026-12-02 起改为「封口不
   *    摘 state」+ 判据②的「换局」条件独立兜边界（停止后开新局必换 gameId），
   *    挂机恢复同局从此天然沿用。
   * ⚠️ 必须在上方「换局封口」**之后**判定：seal() 抄的是 state 里的 sessionId，
   *    旧局要归到上一场——先封口再换会话，旧 rep 才不会被错标进新场。 */
  const now = Date.now();
  const stale = !!prev && now - prev.lastAt >= staleMsFor(prev);
  const switched = !!prev && prev.gameId !== gameId;
  const newSession = !prev || (switched && stale) || !prev.sessionId;
  const sessionId = newSession ? newSessionId() : (prev!.sessionId as string);

  /* 权威快照：/snapshot 不要求 over/won，进行中局可取（反作弊举报同通道）。
     失败不覆盖 pending——保留上一次成功快照，断线/首击前也不会丢。
     won（2026-11-27 18:54 张老师定）：随手记进 state——封口时 meta 用来
     让观众端优先放已完成局。

     快照减负三件套（2026-11-30，玩家反馈「开旁观右键/双击延迟严重」排查后落地）：
     ① 无观众降频——viewerCount==0 且非 final 的心跳，距上次成功快照不足
        SNAP_IDLE_INTERVAL_MS 的只轻量刷 state（判活），跳过拉取；跳过时
        won/progress/scoreMs 沿用本局上次值（换局则为空）。final 心跳永远拉
        （封口完整性优先，成本一局一次可忽略）。
     ② 传输 gzip——权威端按 Accept-Encoding 压缩响应，本侧 undici fetch 自动
        解压（见 server.mjs sendJson）。
     ③ 增量拉取——本模块缓存本局已拿到的全量事件流（snapCache），请求带
        sinceSeq 只让权威导出新增事件；衔接校验不过即丢缓存放弃本次，下个
        心跳不带 sinceSeq 重拉全量自愈。旧权威不识 sinceSeq 回全量且无 lastSeq
        ＝恒走全量分支（部署时差双向兼容） */
  const sameGame = !!prev && prev.gameId === gameId;
  const hasViewers = allow && viewerCount(uid) > 0;
  const prevSnapAt = sameGame ? prev!.snapAt ?? 0 : 0;
  const snapDue = hasViewers || final || now - prevSnapAt >= SNAP_IDLE_INTERVAL_MS;
  let snapWon: boolean | undefined = sameGame ? prev!.won : undefined;
  let snapProgress: number | undefined = sameGame ? prev!.progress : undefined;
  let snapScoreMs: number | undefined = sameGame ? prev!.scoreMs : undefined;
  let snapAt = prevSnapAt;
  const label = await playerLabel(uid); // EVF 玩家标识（见 snapshotToEvf 注释），自带缓存
  if (snapDue) {
    const cacheKey = `${uid}:${gameId}`;
    const cached = snapCache.get(cacheKey);
    try {
      const res = await fetch(`${authorityBaseFor(gameId)}/snapshot`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authorityAuthHeaders(gameId) },
        body: JSON.stringify(cached ? { uid, gameId, sinceSeq: cached.lastSeq } : { uid, gameId }),
        signal: AbortSignal.timeout(3000),
      });
      if (res.ok) {
        const g = await res.json() as {
          incremental?: boolean;
          width: number; height: number; mines: number; board: number[];
          bbbv: number; scoreCsec: number; scoreMs?: number;
          nf: boolean; questionMarks: boolean; startedAt?: number; overAt?: number; won?: boolean;
          state?: number[];
          lastSeq?: number;
          events: { seq?: number; mouse: number; x: number; y: number; sec: number; hun: number; ms?: number }[];
        };
        const shapeOk = Number.isInteger(g.width) && Number.isInteger(g.height)
          && g.width > 0 && g.height > 0 && g.width <= 40 && g.height <= 40
          && Array.isArray(g.board) && g.board.length === g.width * g.height
          && Array.isArray(g.events);
        let fullEvents: LiveSnapEvent[] | null = null;
        if (shapeOk && g.incremental === true) {
          /* 增量形态：必须有缓存、lastSeq 单调不回退、且新增事件全部晚于缓存
             末端 seq 才可衔接——任一不满足即丢缓存放弃本次（下个心跳不带
             sinceSeq 全量自愈），绝不带着缺口拼 EVF（丢事件＝录像断头） */
          if (!cached || !Number.isInteger(g.lastSeq) || (g.lastSeq as number) < cached.lastSeq
            || !g.events.every((e) => Number.isInteger(e.seq) && (e.seq as number) > cached.lastSeq)) {
            dropSnapCache(uid, gameId);
          } else {
            const incSorted = g.events.slice().sort((a, b) => (a.seq as number) - (b.seq as number));
            /* 缓存内 events 本就保持 seq 序、新增 seq 恒大于缓存末端——顺序拼接
               即全量，无需整体重排 */
            fullEvents = [...cached.events, ...incSorted.map(({ seq: _seq, ...rest }) => rest as LiveSnapEvent)];
            setSnapCache(cacheKey, { lastSeq: g.lastSeq as number, events: fullEvents });
          }
        } else if (shapeOk) {
          /* 全量形态：响应带 lastSeq（新权威）才建增量缓存——旧权威/磁盘回退
             无此字段＝不建缓存恒全量（兼容） */
          fullEvents = g.events as LiveSnapEvent[];
          if (Number.isInteger(g.lastSeq) && (g.lastSeq as number) >= 0) {
            setSnapCache(cacheKey, { lastSeq: g.lastSeq as number, events: fullEvents });
          }
        }
        if (shapeOk && fullEvents) {
          snapWon = g.won === true;
          snapScoreMs = typeof g.scoreMs === "number" && g.scoreMs >= 0 ? g.scoreMs : undefined;
          /* 完成百分比（2026-11-27 19:21 张老师定；22:11 张老师定终稿＝盘面进度）：
             已开安全格 ÷ 总安全格——权威快照 state 数组（0=未开 1=已开 2/3=旗/问号）
             单遍可算。曾试改 3BV 口径（opening+孤岛数字现算），张老师拍板撤销：
             心跳 3s 一次每次 flood fill 太慢，回到盘面进度 */
          if (Array.isArray(g.state) && g.state.length === g.width * g.height) {
            const safeTotal = g.width * g.height - g.mines;
            if (safeTotal > 0) {
              let opened = 0;
              for (const v of g.state) { if (v === 1) opened++; }
              snapProgress = Math.min(100, Math.max(0, Math.round((opened / safeTotal) * 100)));
            }
          }
          const evf = snapshotToEvf({
            width: g.width, height: g.height, mines: g.mines, board: g.board,
            bbbv: g.bbbv, scoreCsec: g.scoreCsec, scoreMs: g.scoreMs,
            nf: g.nf, questionMarks: g.questionMarks,
            startedAt: g.startedAt, overAt: g.overAt, won: g.won,
            events: fullEvents,
          }, label);
          if (evf.length > 0 && evf.length <= 500_000) atomicWrite(pendingFile(uid, gameId), evf);
          snapAt = Date.now();
        }
      }
    } catch {
      /* 权威取数失败：保留旧 pending（若有）；snapAt 不前移——下个心跳按
         降频窗口外重试（首拉未成功时 prevSnapAt=0，恒 3s 重试不受降频影响） */
    }
  }

  const compIdN = Number.isInteger(compId) && (compId as number) > 0 ? (compId as number) : undefined;
  const compName = compIdN ? await compNameOf(compIdN) : undefined;
  /* compEnd：客户端带值优先（窗口赛=个人窗口终点）；旧 bundle 不带 → 兜底查比赛终点 */
  const compEndN = compIdN && Number.isInteger(compEnd) && (compEnd as number) > 0
    ? (compEnd as number)
    : compIdN
      ? await compEndOf(compIdN)
      : undefined;
  atomicWrite(stateFile(uid), JSON.stringify({
    gameId, lastAt: Date.now(), level, allow, sessionId,
    won: snapWon, progress: snapProgress, scoreMs: snapScoreMs, snapAt,
    /* 比赛字段（20:30 张老师定）：非比赛局心跳不带 compId → 不写（state 清空）；
       compName 查库失败时只存 id（观众端降级显示「正在比赛」无链接）；
       compEnd 倒计时终点（21:25 张老师定） */
    ...(compIdN ? { compId: compIdN, ...(compName ? { compName } : {}), ...(compEndN ? { compEnd: compEndN } : {}) } : {}),
  } satisfies LiveRepState));
  if (final) {
    const done = seal(uid, gameId);
    if (done) sealed.push(gameId);
    dropSnapCache(uid, gameId); // 局终封口：增量缓存随局作废（新局新缓存）
  }
  return { ok: true, sealed };
}

export interface ClientLiveUploadResult {
  ok: boolean;
  error?: string;
  /** 本局胜负（重放校验的判定值，由路由传入——服务端不信任客户端声明） */
  won: boolean;
  /** 本次是否封口成功（同 gameId 二传＝原位替换，也算封口） */
  sealed: boolean;
  /** 是否重复上传（index 已有同 gameId）——路由据此跳过活跃值，防客户端重试双计 */
  existed: boolean;
  sessionId?: string;
}

/**
 * 客户端完整局上传落盘（/api/watch/upload，2026-12-12 张老师需求）：
 * 桌面客户端每打完一局（含踩雷败局）上传完整 EVF，替代网页心跳的「拉权威快照」
 * 一环——落盘/封口/在线练习列表/旁观 feed 全部复用本模块既有机制，列表侧零改动。
 *
 * 会话语义与 heartbeat 同款：有活跃 state（判停窗口内——客户端来源按
 * staleMsFor 取 5 分钟）→ 沿用会话；超时/从未旁观/无会话 → 开新一场。
 * 完整局即时封口进 reps；state 标 src:"api" + allow:true（＝用户在排行模式玩
 * 且开启旁观——2026-12-12 张老师口径），lastAt 每次上传刷新即 5 分钟滑动窗口。
 */
export function clientLiveUpload(
  uid: number,
  gameId: string,
  level: VideoLevel,
  evf: Uint8Array,
  meta: { won: boolean; scoreMs: number },
): ClientLiveUploadResult {
  if (!isSafeGameId(gameId)) {
    return { ok: false, error: "gameId 非法", won: false, sealed: false, existed: false };
  }
  const idx = getIndex(uid);
  const existed = idx.reps.some((r) => r.gameId === gameId);
  const prev = getState(uid);
  const now = Date.now();
  const stale = !!prev && now - prev.lastAt >= staleMsFor(prev);
  const switched = !!prev && prev.gameId !== gameId;
  const newSession = !prev || !prev.sessionId || (switched && stale);
  const sessionId = newSession ? newSessionId() : (prev!.sessionId as string);
  atomicWrite(stateFile(uid), JSON.stringify({
    gameId,
    lastAt: now,
    level,
    allow: true, // 相当于「允许旁观」开启；under16 由路由年龄闸拦截，不会走到这
    sessionId,
    won: meta.won,
    progress: 100, // 完整局恒 100
    scoreMs: meta.scoreMs,
    src: "api",
  } satisfies LiveRepState));
  atomicWrite(pendingFile(uid, gameId), evf);
  const sealed = seal(uid, gameId);
  return { ok: true, won: meta.won, sealed, existed, sessionId };
}

/** 封口：pending → reps，加入 index（去重、限量、过期间缀清理）。返回是否新封口。
 *  @param abandoned 玩家放弃的局（换局封口，未发 final）——见 LiveRepMeta.abandoned */
function seal(uid: number, gameId: string, abandoned = false): boolean {
  const pending = pendingFile(uid, gameId);
  if (!existsSync(pending)) return false;
  const idx = getIndex(uid);
  const dup = idx.reps.find((r) => r.gameId === gameId);
  if (dup) {
    /* 同局二次封口（2026-12-02 方案B 配套）：观众轮询 sealIfStale 兜底封的半局
     * 快照（挂机/断线期间）之后，玩家恢复同局并打完，final 心跳带着完整 pending
     * 再封一次。会话未断（state 还是本局且 sessionId 相符——封口不摘 state 后
     * 挂机恢复必然如此）→ 用完整版**原子替换**半局并刷新 meta，观众端 feed
     * 下发的就是完整录像；会话已断（sessionId 不符/缺失）＝旧口径：丢弃
     * pending，不重复入队 */
    const stNow = getState(uid);
    if (stNow && stNow.gameId === gameId && stNow.sessionId && dup.sessionId === stNow.sessionId) {
      try {
        const st = statSync(pending);
        /* 空壳局（无任何事件）不替换——EVF 解析会失败，观众端白等 */
        if (st.size < 64) { try { unlinkSync(pending); } catch { /* 幂等 */ } return false; }
        const rep = repFile(uid, gameId);
        mkdirSync(path.dirname(rep), { recursive: true });
        renameSync(pending, rep); // 同目录原子覆盖
        /* meta 尺寸重解析（失败保留旧值）；won/scoreMs 从 state 刷新——
           封口时 state 仍是本局（同 gameId 才走到这） */
        try {
          const v = parseEvf(new Uint8Array(readFileSync(rep)));
          if (v.width > 0) dup.w = v.width;
          if (v.height > 0) dup.h = v.height;
        } catch { /* 回退旧尺寸 */ }
        dup.won = stNow.won === true;
        dup.scoreMs = stNow.scoreMs ?? dup.scoreMs;
        dup.at = Date.now();
        if (abandoned) dup.abandoned = true;
        atomicWrite(indexFile(uid), JSON.stringify(idx));
        return true;
      } catch {
        return false;
      }
    }
    try { unlinkSync(pending); } catch { /* 幂等 */ }
    return false;
  }
  try {
    const st = statSync(pending);
    /* 空壳局（无任何事件）不封口——EVF 解析会失败，观众端白等 */
    if (st.size < 64) { unlinkSync(pending); return false; }
    const rep = repFile(uid, gameId);
    mkdirSync(path.dirname(rep), { recursive: true }); // reps/ 目录首次封口时可能尚不存在
    renameSync(pending, rep);
    /* meta 从 EVF 正解析（v4 头布局不固定）；解析失败退回标准盘尺寸——
       观看页只用 w/h 定棋盘尺寸，bbbv/胜负只留作后台排查（观看不参与排行） */
    let w = 9, h = 9;
    try {
      const v = parseEvf(new Uint8Array(readFileSync(rep)));
      w = v.width; h = v.height;
    } catch { /* 回退标准尺寸 */ }
    const level = getState(uid)?.level ?? "beg";
    const sz = BOARD_SIZE[level] ?? BOARD_SIZE.beg;
    /* won（2026-11-27 18:54 张老师定）：state 记的当前局胜负——换局封口时
       state 还是旧局的（gameId 相符才采信）；final 心跳封口时 state 已带
       最后快照的 won。取不到按未完成（false），只影响观众端选局优先级 */
    const stNow = getState(uid);
    const won = stNow && stNow.gameId === gameId ? stNow.won === true : false;
    /* scoreMs（19:31 张老师定）：state 记的当前局时长——服务端选局用 */
    const scoreMs = stNow && stNow.gameId === gameId ? stNow.scoreMs ?? 0 : 0;
    /* sessionId（2026-11-28 张老师定）：同样只在 state 还是本局时采信——换局
     * 封口时 heartbeat 尚未覆盖 state（旧局归上一场）；超时封口 sealIfStale
     * 时 state 亦未动。state 已不是本局（极端并发）则不带＝永不匹配、不下发 */
    const sessionId = stNow && stNow.gameId === gameId ? stNow.sessionId : undefined;
    idx.reps.push({
      gameId,
      level,
      w: w > 0 ? w : sz.x,
      h: h > 0 ? h : sz.y,
      bbbv: 0,
      scoreMs,
      won,
      at: Date.now(),
      ...(sessionId ? { sessionId } : {}),
      ...(abandoned ? { abandoned: true } : {}),
    });
  } catch {
    return false;
  }
  prune(uid, idx);
  atomicWrite(indexFile(uid), JSON.stringify(idx));
  return true;
}

/** 观众轮询时兜底封口超时局（玩家关页/断线/挂机停发心跳、没人发 final 的场景）。
 * 2026-11-27 张老师定：玩家关掉「允许旁观」时**不摘 state**——allow=false
 * 留在 state 里，feed 据此区分「主动关闭旁观」与「超时离线」两种停止态。
 * 2026-12-02 方案B：超时封口后**也不再摘 state**（原 unlinkSync 撤销）——
 * 判活/名单/feed 全按 lastAt 超时判停（口径零变），摘与不摘只差「下次心跳
 * 是否开新会话」：留 state＝挂机恢复**同局**时会话沿用，半局 rep 归属本场、
 * final 完整版可替换下发；摘 state 会把恢复误判成新会话，本局 rep 永不下发
 * （11-30「整局隐身」的放大版）。停止→开新局的会话边界由 heartbeat 判据②
 * 「换局且超时」独立兜住，不依赖摘 state */
export function sealIfStale(uid: number): boolean {
  const s = getState(uid);
  if (!s || s.allow === false) return false; // 关掉旁观：state 保留（feed 判停口径）
  if (Date.now() - s.lastAt < staleMsFor(s)) return false;
  if (seal(uid, s.gameId)) {
    dropSnapCache(uid, s.gameId); // 局已超时封口：增量缓存随局作废
    return true;
  }
  return false;
}

function prune(uid: number, idx: LiveRepIndex) {
  const now = Date.now();
  const keep = idx.reps.filter((r) => now - r.at < KEEP_MS).slice(-KEEP_COUNT);
  const gone = idx.reps.filter((r) => !keep.includes(r));
  idx.reps = keep;
  for (const r of gone) {
    try { unlinkSync(repFile(uid, r.gameId)); } catch { /* 过期文件可能已不在 */ }
  }
}

/** 已封口 rep 的下发 URL——走 /api/watch/rep 鉴权路由（2026-11-27 15:30 安全
 *  收口：不再给 public 静态路径，pending/reps 均不对未登录暴露） */
export function repUrl(uid: number, gameId: string): string {
  return isSafeGameId(gameId) ? `/api/watch/rep?uid=${uid}&gameId=${gameId}` : "";
}

/** 观看端读取已封口 rep（/api/watch/rep 路由调用）。gameId 硬校验（路径穿越
 *  防护）；**只读 reps/**——pending 是进行中局快照、含完整雷位，绝不下发 */
export function readSealedRep(uid: number, gameId: string): Uint8Array | null {
  if (!isSafeGameId(gameId)) return null;
  try {
    return new Uint8Array(readFileSync(repFile(uid, gameId)));
  } catch {
    return null;
  }
}

/** 正在练习的玩家摘要（2026-11-29 20:45 张老师定「未开旁观的玩家也应该出现在列表中并计数」；
 *  2026-11-30 张老师两轮收紧：①「点开局才算正在练习」——客户端心跳只在局中发，
 *  闲逛页不再每 3s 刷 state（OnlinePlay sendLiveHeartbeat 同批改）；②「至少玩完
 *  一局（爆了也算）才出现在正在练习列表」——本函数按**本场（当前 sessionId）已
 *  封口 rep ≥1** 判定，不再看 24h 窗口总量。理由：feed 只下发本场录像
 *  （currentSessionReps 按 sessionId 过滤），早练过、现在进页闲逛的人按旧口径
 *  会出现在名单里，旁观者点进来却啥也看不到。名单口径与 feed 可下发内容对齐；
 *  **不论 allow**：allow 随行下发，由调用方决定要不要可旁观这一前提。全表扫
 *  state.json（玩家数有限，每个一次 readJson，量级 <100）。
 *  2026-12-02 方案A 张老师定「列表宽限」：心跳停后 LIVE_GRACE_MS 内、本场/最近
 *  一场有封口 rep 的玩家保留在列表（stale=true，客户端灰点标「上一局已结束」、
 *  点击不跳转）——治局间空档（重开→新局首格前心跳停发）造成的 1↔0 闪烁；
 *  挂机局由客户端心跳封顶（方案B）兜住，宽限到期自然退场，不会永挂 */
export interface LivePracticer {
  uid: number;
  /** 本场（当前旁观会话）已封口局数（活跃行 ≥1 才算；宽限行＝所展示场次的封口数） */
  reps: number;
  /** 允许旁观（false＝玩家关了「允许旁观」或年龄闸强制关闭） */
  allow: boolean;
  /** 宽限行（2026-12-02 方案A）：true＝心跳已停或本场尚无封口，按上一场刚结束
   *  的宽限口径进列表——客户端灰点标「上一局已结束」、点击不跳转（feed 此时
   *  恒空，跳转落空）。通知不受影响：liveStreamers 剔除宽限行 */
  stale: boolean;
}

/** 正在练习（可被旁观）的玩家摘要——livePracticers() 的可旁观子集（供粉丝端
 *  「XXX正在练习」通知：通知只推看得了的人）。与 livePracticers 共用同一份短 TTL 缓存 */
export interface LiveStreamer {
  uid: number;
  /** 本场已封口局数（≥1 才通知，与 LivePracticer.reps 同口径） */
  reps: number;
}

/** index 里最近一场（按最后封口时刻；reps 为 push 序 ≈ 时间序，prune 保序）
 *  会话的统计——宽限展示用：宽限行展示的就是这一场（或当前场次）的封口数 */
function lastSessionStats(idx: LiveRepIndex): { sid: string; count: number; lastAt: number } | null {
  const last = idx.reps[idx.reps.length - 1];
  if (!last) return null;
  const sid = last.sessionId ?? "";
  if (!sid) return { sid: "", count: 1, lastAt: last.at }; // 部署遗留无 sessionId：按单条算
  const group = idx.reps.filter((r) => r.sessionId === sid);
  return { sid, count: group.length, lastAt: group[group.length - 1]!.at };
}

export async function livePracticers(): Promise<LivePracticer[]> {
  /* Redis L1（2026-12-17 张老师「在练练习列表也进 redis 缓存」）：3s TTL 跨进程/跨槽
   *  共享，miss 落本地扫盘并回填；Redis 挂/未配置自动降级本地缓存（语义不变）。
   *  本地 3s 微缓存保留——省 notify 轮询窗口内的 Redis RTT */
  type LSCache = { __livePracticersCache?: { at: number; data: LivePracticer[] } };
  const g = globalThis as typeof globalThis & LSCache;
  const c = g.__livePracticersCache;
  if (c && Date.now() - c.at < 3_000) return c.data;
  const hot = await hotGet("live:practicers");
  if (hot) {
    try {
      const data = JSON.parse(hot.v) as LivePracticer[];
      g.__livePracticersCache = { at: Date.now(), data };
      return data;
    } catch {
      /* 信封损坏：落扫盘 */
    }
  }
  try {
    const now = Date.now();
    const out: LivePracticer[] = [];
    for (const name of readdirSync(ROOT)) {
      const uid = Number(name);
      if (!Number.isInteger(uid) || uid <= 0) continue;
      const s = getState(uid);
      const idx = getIndex(uid);
      const sid = s?.sessionId;
      const allow = s?.allow !== false;
      /* 本场（当前 sessionId）封口数。旧条目无 sessionId（部署遗留）＝永不匹配；
         state 无 sessionId（理论不可达，防御）按 0 算 */
      const sessionReps = sid ? idx.reps.filter((r) => r.sessionId === sid).length : 0;
      /* 活跃行（2026-11-30 口径不变）：判停窗口内（网页心跳 12s / 客户端上传
         5 分钟，staleMsFor）且本场封口 ≥1 */
      if (s && now - s.lastAt < staleMsFor(s)) {
        if (sessionReps >= 1) {
          out.push({ uid, reps: sessionReps, allow, stale: false });
          continue;
        }
        /* 活跃但本场尚无封口（超时停练后开新一场 / 从未封口）：若最近一场在
           宽限期内刚结束（方案A）→ 宽限灰点保留（治换场瞬间的 1↔0 闪烁）；
           否则维持「至少玩完一局才进列表」（闲逛者不进） */
        const ls = lastSessionStats(idx);
        if (ls && now - ls.lastAt < LIVE_GRACE_MS) {
          out.push({ uid, reps: ls.count, allow, stale: true });
        }
        continue;
      }
      /* 心跳已停（局间空档/挂机/退出，state 保留或缺失）：宽限口径——最近一次
         活跃（心跳时刻与所展示场次最后封口时刻取大者——观众轮询兜底封口晚于
         最后一次心跳）在 LIVE_GRACE_MS 内且有可展示场次 → 宽限灰点保留。
         展示场次：本场有封口用本场；否则退最近一场（须非本场）。
         ⚠️ 客户端上传来源（src="api"）不进宽限：张老师 2026-12-12 定「5 分钟
         没收到新录像即从列表移除」——到点准时退场，无 60s 灰点缓冲 */
      if (s?.src === "api") continue;
      const ls = lastSessionStats(idx);
      const cur = sid && sessionReps >= 1
        ? { count: sessionReps, lastAt: idx.reps.filter((r) => r.sessionId === sid).slice(-1)[0]!.at }
        : ls && ls.sid !== sid ? ls : null;
      if (!cur) continue;
      if (now - Math.max(s?.lastAt ?? 0, cur.lastAt) >= LIVE_GRACE_MS) continue;
      out.push({ uid, reps: cur.count, allow, stale: true });
    }
    g.__livePracticersCache = { at: now, data: out };
    // TTL 3s 与本地微缓存同口径（名单时效性强，跨槽共享也只允许 3s 陈旧）
    void hotSet("live:practicers", { v: JSON.stringify(out), wm: "", t: Math.floor(now / 1000) }, 3);
    return out;
  } catch {
    return [];
  }
}

export async function liveStreamers(): Promise<LiveStreamer[]> {
  /* 宽限行不进通知（2026-12-02 方案A）：「XXX正在练习」推的是正在练的人，
     刚打完停在宽限里的人推出来语义不对 */
  return (await livePracticers()).filter((p) => p.allow && !p.stale).map(({ uid, reps }) => ({ uid, reps }));
}
