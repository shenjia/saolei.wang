// 旁观「看完一局」采集（2026-11-30 张老师定：后台仪表盘「今日旁观」KPI「X局 / Y人观看」）
// 旁观页 LiveWatch 引擎 onEnd（录像真正播完）时 sendBeacon 上报；uid 服务端从 session 取，
// 不信任客户端。写入 watch_daily：当日当观众一行 UPSERT（plays+1）。
// 口径（2026-11-30 张老师定）：
// · X＝看完局数——起播/AFK 切局/跳播/中途刷新都不计，与「看完三局弹关注引导」同一信号
// · Y＝当日去重观众数（按观众去重，与「今日练习 N 人参与」同构）
// · 登录态才落库（feed 闸本就要求登录，未登录到不了 onEnd）
// · 同 60s 内同 观众×局 去重（防 StrictMode 双执行/组件重挂刷量）：进程内 Map 节流，
//   正常连播一局 ≥ 数十秒，不会误杀
// · 落库失败静默（尽力而为的统计，不拖累旁观页）
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getSession } from "@/lib/auth";

export const runtime = "nodejs";

const DEDUPE_MS = 60 * 1000;

// 进程内节流：uid|gameId -> 上次落库 wall clock（ms）
const lastReport = new Map<string, number>();

/** 清理节流 Map 防膨胀（每 1000 条整表清一次，误杀窗口 60s 可接受） */
function maybePrune() {
  if (lastReport.size < 1000) return;
  const now = Date.now();
  for (const [k, t] of lastReport) {
    if (now - t > DEDUPE_MS) lastReport.delete(k);
  }
}

export async function POST(request: NextRequest) {
  let body: { gameId?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "bad request" }, { status: 400 });
  }
  // gameId 走 feed 已硬校验的权威值（isSafeGameId 同口径），此处只做粗校验防脏行
  const gameId = typeof body.gameId === "string" ? body.gameId : "";
  if (!gameId || gameId.length > 80) {
    return NextResponse.json({ ok: true, skipped: true });
  }

  const session = await getSession().catch(() => null);
  if (!session) {
    return NextResponse.json({ ok: true, skipped: true, anon: true });
  }
  const uid = session.uid;

  const now = Date.now();
  const key = `${uid}|${gameId}`;
  if (now - (lastReport.get(key) ?? 0) < DEDUPE_MS) {
    return NextResponse.json({ ok: true, deduped: true });
  }
  lastReport.set(key, now);
  maybePrune();

  const nowSec = Math.floor(now / 1000);
  const day = Math.floor((nowSec + 28800) / 86400); // +08:00 切天序号（同 practice_daily）
  try {
    await prisma.$executeRaw`
      INSERT INTO watch_daily (day, user_id, plays, create_time, update_time)
      VALUES (${day}, ${BigInt(uid)}, 1, ${nowSec}, ${nowSec})
      ON DUPLICATE KEY UPDATE plays = plays + 1, update_time = ${nowSec}
    `;
  } catch {
    // 落库失败静默（尽力而为的统计，不值得重试拖累请求）
  }
  return NextResponse.json({ ok: true });
}
