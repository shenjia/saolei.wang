// 旁观练习时长上报（2026-11-30 张老师定：旁观也和看录像一样记活跃值，但需要去重——
// 同时开 3 个直播一分钟也只记 1 点）。
// body: { minute: number, host: number }  minute = 全局分钟序号 floor(unix_sec/60)；host = 被旁观玩家 uid
// 去重口径（两层，任一层失效另一层仍兜得住）：
// · 客户端：旁观播放中每满 1 分钟，先把该分钟序号写进 localStorage 的「已记分钟」集合
//   （键 live_watch_min_<uid>，只保留最近 3 个），已存在＝别的标签页/本页已记过 → 不上报
// · 服务端：user_live_watch_minute 以 (user_id, minute) 为主键，INSERT IGNORE 幂等——
//   即便客户端被绕过/多设备同账号，同一用户同一分钟永远只落 1 行
// **自己旁观自己不计**（2026-11-30 张老师定）：客户端闸为主（旁观页 host===本人根本不挂计时器），
// 服务端 host===session.uid 同样拒记兜底（客户端传的 host 不可信，但诚实客户端必传）
// **每日封顶**（2026-11-30 张老师定，防挂机刷）：当日已记 ≥ LIVE_WATCH_DAILY_CAP（300）→ `{capped:true}`
// 拒记；计分权威在聚合层每日 LEAST 封顶（lib/livewatch.ts 单一来源），本闸只是省存储前置
// 其他：
// · 只认登录态（getSession），未登录不计（与录像观看同口径）
// · minute 只接受 ±10 分钟内的值（防伪造历史/未来分钟批量刷点）；
//   跨零点边界按服务端收到时刻切天（+08:00，与 practice_daily 同口径）
// · 落库失败静默（尽力而为的统计，不拖累旁观页）
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { LIVE_WATCH_DAILY_CAP, getLiveWatchTodayCount } from "@/lib/livewatch";

export const dynamic = "force-dynamic";

const MAX_SKEW_SEC = 10 * 60;

export async function POST(request: NextRequest) {
  let body: { minute?: number; host?: number };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "bad request" }, { status: 400 });
  }
  const minute = Number(body.minute);
  if (!Number.isSafeInteger(minute) || minute <= 0) {
    return NextResponse.json({ ok: true, skipped: true });
  }

  const session = await getSession().catch(() => null);
  if (!session) {
    // 未登录不计（活跃值只激励注册用户，与录像观看同口径）
    return NextResponse.json({ ok: true, skipped: true, anon: true });
  }
  const uid = session.uid;

  // 自己旁观自己不计（2026-11-30 张老师定）。客户端闸为主，此处兜底
  const host = Number(body.host);
  if (Number.isSafeInteger(host) && host > 0 && host === uid) {
    return NextResponse.json({ ok: true, skipped: true, self: true });
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const nowMinute = Math.floor(nowSec / 60);
  // 只接受当前分钟 ±10 分钟（客户端时钟偏差容忍；超出＝伪造，拒记）
  if (Math.abs(minute - nowMinute) * 60 > MAX_SKEW_SEC) {
    return NextResponse.json({ ok: true, skipped: true, skew: true });
  }

  // 跨零点边界按服务端收到时刻切天（+08:00，与 practice_daily / user_watch_daily 同口径）
  const day = Math.floor((nowSec + 28800) / 86400);

  // 每日封顶（2026-11-30 张老师定：每天最多靠旁观获得 LIVE_WATCH_DAILY_CAP 点，防挂机刷）。
  // 前置闸省存储；计分权威在聚合层（每日 LEAST 封顶），即便并发绕过本闸多落行也不多计分
  const todayCount = await getLiveWatchTodayCount(uid, day).catch(() => 0);
  if (todayCount >= LIVE_WATCH_DAILY_CAP) {
    return NextResponse.json({ ok: true, skipped: true, capped: true, cap: LIVE_WATCH_DAILY_CAP });
  }

  try {
    const affected = await prisma.$executeRawUnsafe(
      `INSERT IGNORE INTO user_live_watch_minute (user_id, minute, day, create_time)
       VALUES (?, ?, ?, ?)`,
      BigInt(uid),
      BigInt(minute),
      day,
      nowSec,
    );
    return NextResponse.json({ ok: true, inserted: affected > 0, today: todayCount + (affected > 0 ? 1 : 0) });
  } catch {
    // 落库失败静默（尽力而为的统计，不值得重试拖累请求）
    return NextResponse.json({ ok: true, failed: true });
  }
}
