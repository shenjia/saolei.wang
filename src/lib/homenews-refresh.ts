// 首页全板块缓存「先算后换」刷新（2026-12-17 张老师需求）：
// 审核通过后自动重算首页**所有板块**缓存并更新，但在计算一个板块前**不废弃**其缓存
// ——重算期间旧值继续服务其他用户请求，任何访客都不撞 miss 阻塞重建。
//
// ⚠️ 独立成文件的原因：queries.ts 会被客户端 bundle 引到（BbsFeed → bbs.ts →
// queries.ts 的 videoScores re-export），revalidateTag 顶层 import 会炸
// Pages/Client 编译（dev 实证 500，E394）。本模块只允许服务端链路 import。
//
// ═══ 语义演进（三代）═══
// · 一代（2026-11-06）：revalidateTag { expire: 0 } 立即过期 + kickPreheat 后台重建。
//   「审完即新」靠访客渲染阻塞重建实现——收口后到重建完成前，撞上 miss 的访客
//   要等完整重建（新闻流 ~2s、头条 ~2-4s），首个访客承担成本。
// · 二代（2026-12-14）：一键过分批滚动，批内不打缓存、整池清空才收口一次。
// · 三代（本版，2026-12-17）：收口改「先算后换」——
//   1) revalidateTag(tag, "max")：SWR 标脏语义（源码实证：tagsManifest.stale=now、
//      expired 写到 68 年后），条目**不废弃**，渲染请求撞 stale 条目立即返回旧值
//      并各自触发后台重建——访客零阻塞、零 miss，重算期间体验无感。
//      （一代的 { expire: 0 } 立即过期会让条目 miss → 渲染阻塞重建，正是本次要
//       根治的「影响其他用户请求」；"max" 在 Server Action/route handler 均可用，
//       tournament.ts 生产判例。）
//   2) 串行重算全部板块访客键（无请求上下文调 unstable_cache 包装函数 →
//      __incrementalCache 兜底分支：stale 条目 → 执行回调 → await cacheNewResult
//      原子落盘换新值，TTL 随之重置）。同参并发调用由 singleFlight 共享执行，
//      与 preheat tick 撞车不双跑。
//   3) 完成后 bump 完成水位（globalThis started/done 计数），客户端（首页一键过
//      ReviewEntry）轮询 /api/admin/home-recompute-status，done ≥ seq 后才
//      router.refresh —— 刷新拿到的**全部板块都是新值**（一代方案 refresh 后新闻流
//      key 不变不重挂载、屏幕旧动态的 2026-11-09 判例即源于「刷早了」）。
//
// 覆盖板块（访客键，与 preheat 注册同参零漂移）：
// · tag "home-news"：新闻总数（news-count-v16，物化表）、新兵（home-newbies-live-v1）、
//   稀有地图（rare-videos-v3，1h 缓存）。
//   头条/新闻流默认档（live 行）2026-12-17 起改读 home_board 快照表（tag 标脏由
//   markHomeBoardsStale + refreshStaleBoards 接管，本链步骤 await 换新保证水位语义；
//   stage 六档行标脏后留给读端惰性重算——张老师定「只重算首页默认栏目」）。
// · tag "home-video-feed"：发现流 id 集（feed-dedup-v7）、发现流总数、录像总数
//   （video-count-v5）——屏蔽改变流成员/总数，必须随审核即时换新。
// · tag "home-boards"（2026-12-17 新增）：热门录像（hot-videos-v12）、站点统计
//   （site-stats-v4）——原先无 tag（revalidateTag 摸不到），但审核确实改变二者内容
//   （新过审录像进热门候选池；录像总数等统计随 status 变化），故挂 tag 随收口换新。
//   挂 tag 不改行集，但升键版本：让部署后首审即可命中带 tag 的新条目（旧条目元数据
//   无此 tag，标脏摸不到，最长 5 分钟不换新）。
// 物化表（home_metric）：markHomeMetricsStale 全表置 update_time=0（保留旧值），
//   news-count / rare-videos 前缀在本链内 await refreshStaleMetrics 后再重算对应板块
//   （与 preheat 注册 run 同款步骤，防重算把旧表值烘进 5 分钟缓存）；其余前缀由
//   15min 的 home-metrics 周期 job 兜底，访客恒吃表值。
// reviewVideo 可能被脚本/单测在无请求上下文直调——revalidateTag/缓存调用抛错时吞掉，
// 水位照常推进，功能不劣化。

import { revalidateTag } from "next/cache";
import {
  markHomeMetricsStale,
  markHomeBoardsStale,
  refreshStaleMetrics,
  refreshStaleBoards,
  getNewbies,
  getHomeNewsCount,
  getHomeVideoFeedPage,
  getHomeVideoFeedCount,
  getHotVideos,
  getRareVideos,
  getSiteStats,
} from "./queries";

/** 重算水位（globalThis：同一文件被多个服务端 bundle 加载时也共享一份）。
 *  started=已受理的收口次数（refreshHomeNewsCache 调用即 +1）；
 *  done=已完成全板块重算的收口序号；客户端 done ≥ 自己拿到的 seq 即可安全刷新。 */
type HomeRecomputeState = { started: number; done: number; chain: Promise<void> };
const g = globalThis as typeof globalThis & { __saoleiHomeRecomputeV1?: HomeRecomputeState };
const st = (g.__saoleiHomeRecomputeV1 ??= { started: 0, done: 0, chain: Promise.resolve() });

/** 全板块「先算后换」重算链（见文件头三代语义说明）。
 *  串行执行：单条重 SQL 最长 2~4s，串行避免多板块同刻打库（与 preheat 全局单飞同约定）；
 *  同参并发由 queries.ts 各 fetcher 的 singleFlight 共享执行，不与 preheat tick 双跑。 */
async function recomputeHomeBoards(): Promise<void> {
  // 1) SWR 标脏（"max"，条目不废弃）：此后到换新完成前，访客读 stale 条目立即返回
  //    旧值并各自触发后台重建（singleFlight 与本链共享执行），零阻塞零 miss
  try {
    revalidateTag("home-news", "max");
    revalidateTag("home-video-feed", "max");
    revalidateTag("home-boards", "max");
  } catch {
    // 非请求上下文（脚本直调 reviewVideo）无 work store，忽略
  }
  // 2) 物化表标脏：保留旧 value 只置 update_time=0（读端恒吃表值，零成本）
  try {
    await markHomeMetricsStale();
  } catch {
    /* 表空/无库上下文：no-op */
  }
  // 2.5) 板块快照表标脏（2026-12-17 home_board 改造）：home-news / home-headlines
  //      两族板块已改读快照表（读端旧值零阻塞），标脏后由下方步骤主动换新
  try {
    await markHomeBoardsStale();
  } catch {
    /* 表空/无库上下文：no-op */
  }
  // 3) 逐板块换新（无请求上下文 → __incrementalCache 兜底分支：stale → 重算 + 原子落盘）
  //    顺序＝文件头板块清单；news-count / rare-videos 前缀先刷物化表再重算（防旧表值烘进缓存）
  //    home-news 默认档（live 行）+ home-headlines 为快照表板块：refreshStaleBoards 按前缀换新
  //    （2026-12-17 张老师定：stage 六档行**不在收口链重算**——占链 ~2/3 耗时且少有人看，
  //    标脏后留给读端惰性重算：访问该档 → 旧值即返 + 后台泵重算，语义同「先算后换」）
  const steps: [string, () => Promise<unknown>][] = [
    ["news-count", async () => {
      await refreshStaleMetrics("news-count:");
      return getHomeNewsCount();
    }],
    ["home-news-live", () => refreshStaleBoards("home-news-live")],
    ["home-newbies", () => getNewbies()],
    ["home-headlines", () => refreshStaleBoards("home-headlines")],
    ["video-feed-page1", () => getHomeVideoFeedPage()],
    ["video-feed-count", () => getHomeVideoFeedCount()],
    ["hot-videos", () => getHotVideos()],
    ["rare-videos", async () => {
      await refreshStaleMetrics("rare-videos");
      return getRareVideos();
    }],
    ["site-stats", () => getSiteStats()],
  ];
  const t0 = Date.now();
  for (const [name, run] of steps) {
    const s = Date.now();
    try {
      await run();
      console.log(`[homenews-refresh] ${name} ${(Date.now() - s) / 1000}s`);
    } catch (e) {
      // 单板块失败不拖垮其余板块（该板块由 5 分钟 TTL / preheat 自驱兜底）
      console.error(`[homenews-refresh] 板块重算失败（${name}）:`, e instanceof Error ? e.message : e);
    }
  }
  console.log(`[homenews-refresh] 全链完成 ${(Date.now() - t0) / 1000}s`);
}

/**
 * 审核收口：首页全板块「先算后换」刷新入口（reviewVideo 逐条路径与 ops 批量收口共用）。
 * 立即受理（bump started、挂串行链后台跑），不阻塞审核主流程；返回本次收口序号，
 * 供分批收口回传客户端做「重算完成 → 自动刷新」的水位轮询（调用方可忽略返回值）。
 */
export function refreshHomeNewsCache(): number {
  const seq = st.started + 1;
  st.started = seq;
  st.chain = st.chain
    .catch(() => {})
    .then(recomputeHomeBoards)
    .then(() => {
      if (seq > st.done) st.done = seq;
    })
    .catch((e: unknown) => {
      // 整链异常（如无 __incrementalCache 的脚本上下文）也推进水位，客户端轮询不挂死
      console.error("[homenews-refresh] 全板块重算链失败:", e instanceof Error ? e.message : e);
      if (seq > st.done) st.done = seq;
    });
  return seq;
}

/** 重算水位快照（/api/admin/home-recompute-status 读端，客户端轮询用） */
export function getHomeRecomputeStatus(): { started: number; done: number } {
  return { started: st.started, done: st.done };
}
