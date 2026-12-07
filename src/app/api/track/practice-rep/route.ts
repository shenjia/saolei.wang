// 非排行练习局录像备查·接收（2026-12-07 张老师定：非排行练习模式也要存录像备查）。
// 客户端在练习局局终把 EVF（buildSettlementEvf 产物）POST 上来；本路由：
//   ① 仅登录用户（uid 取 session，不信任请求体）；未登录直接 204（不落盘、不报错——
//      游客练习是合法行为，客户端无需分支）；
//   ② 字节上限 PRACTICE_REP_MAX_BYTES、事件数上限（见 lib/practice-rep）；
//   ③ 服务端重放校验（checkPracticeEvf）：与客户端声明的 won / 用时比对，
//      不符**照样落盘**但 meta.check.ok=false（后台标红）；解析失败才拒（400）；
//   ④ 排行局不收（排行局由权威进程落盘，客户端权威性更高；body.ranked=true 或
//      EVF 带站内排名 Program 的也不该走到这里——收了会造成同一局两份记录）；
//   ⑤ 幂等：同一局重复上报（beacon 重发/用户连点）按 finishedAt+uid 在短窗口去重。
// 信任边界见 lib/practice-rep.ts 头注：全部客户端自报，仅供管理员回看，绝不入 video 表。
// 失败一律静默（对玩家零打扰）——备查是旁路功能，不能影响练习。

import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { getClientIp } from "@/lib/ip2area";
import { checkPracticeEvf, PRACTICE_REP_MAX_BYTES, PRACTICE_REP_SOFTWARE, savePracticeRep } from "@/lib/practice-rep";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 同一局重复上报去重窗口：key＝uid:finishedAt，窗口内同 key 只落第一份 */
const DEDUP_MS = 30_000;
type DedupGlobal = { __practiceRepDedup?: Map<string, number> };
const g = globalThis as typeof globalThis & DedupGlobal;
const dedup: Map<string, number> = g.__practiceRepDedup ?? (g.__practiceRepDedup = new Map());

/** 全局并发闸：重放校验是纯 CPU（单局 <10ms），但恶意/异常客户端可刷；同时最多 4 个在跑，
 *  超出的直接 503（客户端静默放弃）——保护事件循环，不与页面请求抢 CPU */
let inflight = 0;
const MAX_INFLIGHT = 4;

export async function POST(req: NextRequest) {
  const session = await getSession().catch(() => null);
  if (!session) return new NextResponse(null, { status: 204 });
  const uid = Number(session.uid);
  if (!Number.isInteger(uid) || uid <= 0) return new NextResponse(null, { status: 204 });

  let body: { won?: unknown; ranked?: unknown; finishedAt?: unknown; level?: unknown; nf?: unknown };
  let evf: Uint8Array;
  try {
    const form = await req.formData();
    const file = form.get("evf");
    if (!(file instanceof Blob)) return new NextResponse(null, { status: 400 });
    if (file.size > PRACTICE_REP_MAX_BYTES) return new NextResponse(null, { status: 413 });
    const metaRaw = String(form.get("meta") ?? "{}");
    body = JSON.parse(metaRaw.slice(0, 2048)) as typeof body;
    evf = new Uint8Array(await file.arrayBuffer());
  } catch {
    return new NextResponse(null, { status: 400 });
  }

  /* 排行局不收：客户端 ranked 态 或 EVF 头 Program 是排名软件名（防旧/异常客户端把排行局
     也发过来造成双记录）。本路由只服务非排行练习局 */
  if (body.ranked === true) return new NextResponse(null, { status: 204 });

  const finishedAt = Number(body.finishedAt);
  const declaredWon = body.won === true;
  const level = typeof body.level === "string" && ["beg", "int", "exp", "cus"].includes(body.level) ? body.level : "cus";

  /* 去重：uid + 局终时刻（客户端 Date.now()）作 key。
   * ⚠️ key 必须是字符串：首版写成 `uid * 1e13 + floor(ts/1000)`，uid≥1 时乘积远超
   * Number.MAX_SAFE_INTEGER（9.9e18 vs 9.0e15），不同局的 key 全部溢出成同一个
   * 不精确的大数——同一玩家 30s 窗内的第二局起被当重复全丢（e2e 抓出） */
  if (Number.isFinite(finishedAt) && finishedAt > 0) {
    const key = `${uid}:${Math.floor(finishedAt / 1000)}`;
    const now = Date.now();
    const last = dedup.get(key);
    if (last !== undefined && now - last < DEDUP_MS) return new NextResponse(null, { status: 204 });
    dedup.set(key, now);
    if (dedup.size > 5000) {
      for (const [k, t] of dedup) { if (now - t >= DEDUP_MS) dedup.delete(k); }
    }
  }

  if (inflight >= MAX_INFLIGHT) return new NextResponse(null, { status: 503 });
  inflight++;
  try {
    const check = checkPracticeEvf(evf, declaredWon);
    if (!check) return new NextResponse(null, { status: 400 });
    /* 只认练习录像标识：软件名不是 PRACTICE_REP_SOFTWARE 的一律不收——排行局/
       比赛局/外部录像误发到这里都不该落盘（排行局由权威进程落盘，收了会双记录）。
       ⚠️ 练习与排行 EVF 的软件名原本相同，这个标识是客户端 12-07 起才写的；
       旧 bundle 发来的（软件名 "Saolei.wang"）自然被拒——旧版本来也不会调本接口 */
    /* ⚠️ EVF Software 字段是 "<软件名> <客户端版本>" 拼出来的（parseEvf 读回
       * "Saolei.wang Practice 0.5"），须按**前缀**判——全等比较永远不等（e2e 抓出：
       * 204 却零落盘） */
    if (!check.header.software.startsWith(`${PRACTICE_REP_SOFTWARE} `)) return new NextResponse(null, { status: 204 });
    const h = check.header;
    savePracticeRep({
      uid,
      level,
      width: h.width, height: h.height, mines: h.mines, nf: h.nf,
      won: declaredWon,
      bbbv: check.bbbv,
      solvedBv: check.solvedBv,
      scoreMs: check.scoreMs,
      finishedAt: Number.isFinite(finishedAt) && finishedAt > 0 ? finishedAt : Date.now(),
      check,
      ip: getClientIp(req),
    }, evf);
    return new NextResponse(null, { status: 204 });
  } catch (e) {
    console.error("[practice-rep] 落盘失败", e);
    return new NextResponse(null, { status: 500 });
  } finally {
    inflight--;
  }
}
