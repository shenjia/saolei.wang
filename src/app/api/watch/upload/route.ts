// 客户端练习录像上传 API「watch/upload」（2026-12-12 张老师需求建；
// 2026-12-13 由 /api/upload/live 改名归入 /api/watch/* 家族，与 feed/viewers
// 等旁观族接口同命名空间）：
// 桌面客户端每打完一局（含踩雷败局）POST 一份完整 EVF，服务端**暂存不入库**
// ——灌进 live-rep 既有存储（data/live-rep/<uid>/，24h 轮转 / 每人 ≤20 条），
// 在线练习列表 / 旁观 feed / 正在练习通知全部复用既有机制，零额外改动：
//   · 收到新录像＝用户在排行模式玩且开启旁观（state.allow=true + 新会话/沿用
//     语义与网页心跳同款，见 lib/live-rep clientLiveUpload）；
//   · 计入「正在练习」人数并在在线练习列表显示（livePracticers）；
//   · 胜局计活跃值：初级 1 / 中级 4 / 高级 10（张老师定，仅胜局+标准级别；
//     踩雷败局照常上传可旁观但不计点）——UPSERT 进 practice_daily
//     act_points + pts_beg/int/exp（活跃雷达/地区活跃指数同源列）；
//   · 5 分钟没收到新录像即从在线练习列表移除（LIVE_API_STALE_MS，
//     state.src="api" 判停窗口，不进 60s 网页宽限，到点准时退场）。
//
// 协议：POST /api/watch/upload?gameId=<id>，body＝EVF 原始字节
//（Content-Type: application/octet-stream）。成功响应含录像 ID（gameId）与
// 鉴权拉取路径（url=/api/watch/rep?uid=&gameId=，2026-12-13 张老师需求）。
// 鉴权（2026-12-13 扩展）：桌面客户端（元扫雷插件）走
// Authorization: Bearer <90 天用户 token>（/connect 授权页签发，见
// lib/usertoken requireUserToken——封禁检查同站内口径）；无 Bearer 头时
// 回落 cookie session（网页端不变，两条链路互不影响）。
// 胜负/级别/用时全部由服务端重放推导（checkPracticeEvf 缺省声明模式——
// 重放判定即权威），不信任客户端声明。防重试双计：同 gameId 重复上传
// 原位替换录像字节但活跃值只计一次（index 已有即 existed，跳过计点）。
//
// 闸口：LIVE_ENABLED 紧急开关（与其他 /api/watch/* 一致）→ 登录（Bearer
// 或 cookie）→ 封禁拦截 → under16 年龄闸（不公开发布练习状态，与心跳
// 同口径，403 age_gate）。
// 信任边界与练习落盘备查一致：服务端只能验「事件流与盘面自洽」，不能证明
// 盘面没被伪造——绝不入 video 表、绝不参与排行；活跃值接受此信任模型。

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { requireUserToken } from "@/lib/usertoken";
import { clientLiveUpload, repUrl } from "@/lib/live-rep";
import { checkPracticeEvf, PRACTICE_REP_MAX_BYTES } from "@/lib/practice-rep";
import { liveUnder16Of } from "@/lib/live-age";
import type { VideoLevel } from "@/lib/config";

export const runtime = "nodejs";

function liveEnabled(): boolean {
  return process.env.LIVE_ENABLED !== "0";
}

/** 活跃值口径（2026-12-12 张老师定）：仅胜局 + 标准级别，初级 1 / 中级 4 / 高级 10 */
const LIVE_POINTS: Record<string, number> = { beg: 1, int: 4, exp: 10 };

/** 尺寸定级别：9x9/16x16/30x16 → beg/int/exp；其余（自定义盘）返回 null
 *  ——列表展示回落 beg（与心跳对非标准盘回落 beg 同口径），活跃值不计 */
function levelFromSize(w: number, h: number): VideoLevel | null {
  if (w === 9 && h === 9) return "beg";
  if (w === 16 && h === 16) return "int";
  if (w === 30 && h === 16) return "exp";
  return null;
}

function fail(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}

export async function POST(req: Request) {
  if (!liveEnabled()) return fail("Not Found", 404);
  // Bearer 优先（桌面客户端用户 token），无 Bearer 头回落 cookie session
  const bearer = await requireUserToken(req);
  const session = bearer ? { uid: bearer.uid } : await getSession();
  if (!session) return fail("请先登录", 401);
  // 封禁拦截（与 /api/video/upload 同口径）：被封玩家不得上传、不得计活跃值
  const me = await prisma.user.findUnique({ where: { id: BigInt(session.uid) }, select: { status: true } });
  if (me?.status === -1) return fail("账号已被封禁", 403);
  // 年龄闸（与心跳同口径）：未满 16 周岁不公开发布练习状态——本接口全是
  // 公开发布语义（进在线练习列表、可被旁观），一律 403
  if (await liveUnder16Of(session.uid)) {
    return NextResponse.json({ error: "age_gate", state: "under16" }, { status: 403 });
  }

  const gameId = new URL(req.url).searchParams.get("gameId") ?? "";
  const buf = new Uint8Array(await req.arrayBuffer());
  if (!buf.length || buf.length > PRACTICE_REP_MAX_BYTES) {
    return fail("录像字节为空或超出大小上限");
  }

  // 重放校验：解析失败/畸形直接拒收；胜负由重放判定（缺省声明模式）
  const chk = checkPracticeEvf(buf, undefined);
  if (!chk) return fail("EVF 解析失败或格式不支持");
  if (chk.outcome === "incomplete") return fail("未完成局，本接口只收完整局（含踩雷败局）");
  const won = chk.outcome === "win";
  const lv = levelFromSize(chk.header.width, chk.header.height);
  const level: VideoLevel = lv ?? "beg";

  const r = clientLiveUpload(session.uid, gameId, level, buf, { won, scoreMs: chk.scoreMs });
  if (!r.ok) return fail(r.error || "上传失败");

  // 活跃值：仅胜局 + 标准级别（初级 1 / 中级 4 / 高级 10）；重复上传（同
  // gameId 重试）跳过计点，防网络重发双计。自定义盘不计。
  let points = 0;
  if (won && lv && !r.existed) {
    points = LIVE_POINTS[lv] ?? 0;
    if (points > 0) {
      const now = Math.floor(Date.now() / 1000);
      const day = Math.floor((now + 28800) / 86400); // +08:00 切天序号（与全站日聚合口径一致）
      const uid = BigInt(session.uid);
      const ptsBeg = lv === "beg" ? points : 0;
      const ptsInt = lv === "int" ? points : 0;
      const ptsExp = lv === "exp" ? points : 0;
      // 原子 UPSERT（与 /api/track/practice 同款）：只动活跃值三列，plays/wins
      // 等计数列不碰（客户端练习统计口径独立，本接口只计活跃值——张老师 12-12 需求）
      await prisma.$executeRaw`
        INSERT INTO practice_daily (day, user_id, plays, wins, act_points, pts_beg, pts_int, pts_exp, create_time, update_time)
        VALUES (${day}, ${uid}, 0, 0, ${points}, ${ptsBeg}, ${ptsInt}, ${ptsExp}, ${now}, ${now})
        ON DUPLICATE KEY UPDATE
          act_points = act_points + ${points},
          pts_beg = pts_beg + ${ptsBeg},
          pts_int = pts_int + ${ptsInt},
          pts_exp = pts_exp + ${ptsExp},
          update_time = ${now}`;
    }
  }

  // 录像 ID + 鉴权拉取路径（2026-12-13 张老师需求）：客户端据此可直接回放本局
  // ——定位口径与 feed 下发一致（uid + gameId，经 /api/watch/rep 鉴权路由）；
  // 重复上传（duplicate）也回同一 ID，原位替换后仍指向最新字节
  return NextResponse.json({
    ok: true,
    won,
    level,
    sealed: r.sealed,
    duplicate: r.existed,
    points,
    gameId,
    url: repUrl(Number(session.uid), gameId),
  });
}
