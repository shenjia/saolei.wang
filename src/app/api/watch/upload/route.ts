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
// 胜负/级别/用时全部由服务端重放推导（与 /api/video/upload 完全同源的
// 解析管线——evfToRawvf 内含 cellPixelSize→16px 像素折算、pf/cc 非标准码
// 消歧、负值修正，2026-12-13 改：原 checkPracticeEvf 的 exportedEventLines
// 直通管线只适用本站网页在线局 EVF（16px 口径），元扫雷 18px 录制坐标
// 不折算会坐标错位、把全部胜局误判 loss——张老师「练习完成不计活跃值」
// 排查结论），不信任客户端声明。防重试双计：同 gameId 重复上传
// 原位替换录像字节但活跃值只计一次（index 已有即 existed，跳过计点）。
//
// 练习计数（2026-12-13 张老师定「只要是完成的录像，也应该计完成值」）：
// 与网页 /api/track/practice 同口径写入 practice_daily——完整局 plays+1
// （胜败都记，含踩雷）、胜局 wins+1，级别列 plays_beg/int/exp 与
// wins_beg/int/exp/cus 同步自增（自定义盘只进总列与 wins_cus，活跃值
// 沿用 12-12 口径不计）；practice_hourly 24h 分布桶与 practice_area_daily
// 地区日汇总同步落行（后台 KPI/小时图/地区卡不漏客户端练习）。同 gameId
// 重试（duplicate）不重复计数。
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
import { evfToRawvf } from "@/lib/evf";
import { formatRawvf } from "@/lib/rawvf";
import { judgeVideoOutcome } from "@/lib/videowin";
import { PRACTICE_REP_MAX_BYTES } from "@/lib/practice-rep";
import { liveUnder16Of } from "@/lib/live-age";
import { getClientIp, ipToArea } from "@/lib/ip2area";
import { LEVEL_MIN_3BV, type VideoLevel } from "@/lib/config";

export const runtime = "nodejs";

function liveEnabled(): boolean {
  return process.env.LIVE_ENABLED !== "0";
}

/** 活跃值口径（2026-12-12 张老师定）：仅胜局 + 标准级别，初级 1 / 中级 4 / 高级 10 */
const LIVE_POINTS: Record<string, number> = { beg: 1, int: 4, exp: 10 };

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

  // 重放校验：解析失败/畸形直接拒收；胜负由重放判定。
  // 解析管线与 /api/video/upload 完全同源（evfToRawvf 折算 + formatRawvf）
  let parsed;
  try {
    parsed = formatRawvf(evfToRawvf(buf));
  } catch {
    return fail("EVF 解析失败或格式不支持");
  }
  if (parsed.mode !== "classic") return fail("只支持经典模式录像");
  const outcome = judgeVideoOutcome(parsed);
  if (outcome === "incomplete") return fail("未完成局，本接口只收完整局（含踩雷败局）");
  const won = outcome === "win";
  // 标准盘 beg/int/exp；自定义盘 lv=null（列表展示回落 beg，活跃值/级别列
  // 走 cus 口径，与 /api/track/practice 对齐）
  const stdLevel =
    parsed.level in LEVEL_MIN_3BV ? (parsed.level as VideoLevel) : null;
  const level: VideoLevel = stdLevel ?? "beg";
  const lvKey = stdLevel ?? "cus";

  const r = clientLiveUpload(session.uid, gameId, level, buf, { won, scoreMs: parsed.timeMs });
  if (!r.ok) return fail(r.error || "上传失败");

  const now = Math.floor(Date.now() / 1000);
  const day = Math.floor((now + 28800) / 86400); // +08:00 切天序号（与全站日聚合口径一致）
  const uid = BigInt(session.uid);
  const wonInt = won ? 1 : 0;
  // 级别列自增（对齐 /api/track/practice：beg/int/exp 各进各列，cus 只进总列）
  const begInc = lvKey === "beg" ? 1 : 0;
  const intInc = lvKey === "int" ? 1 : 0;
  const expInc = lvKey === "exp" ? 1 : 0;
  const winBegInc = won && lvKey === "beg" ? 1 : 0;
  const winIntInc = won && lvKey === "int" ? 1 : 0;
  const winExpInc = won && lvKey === "exp" ? 1 : 0;
  const winCusInc = won && lvKey === "cus" ? 1 : 0;
  // 重复上传（同 gameId 重试）整局计数跳过，防网络重发双计
  const countInc = r.existed ? 0 : 1;
  const winInc = r.existed ? 0 : wonInt;

  // 练习计数 + 活跃值原子 UPSERT（2026-12-13 张老师定「只要是完成的录像，
  // 也应该计完成值」：对齐 /api/track/practice 口径——完整局 plays+1
  // （胜败都记）、胜局 wins+1、级别列同步；活跃值沿用 12-12 口径仅胜局 +
  // 标准级别（初级 1 / 中级 4 / 高级 10），自定义盘不计活跃值）
  let points = 0;
  if (won && stdLevel && !r.existed) {
    points = LIVE_POINTS[stdLevel] ?? 0;
  }
  const ptsBeg = stdLevel === "beg" ? points : 0;
  const ptsInt = stdLevel === "int" ? points : 0;
  const ptsExp = stdLevel === "exp" ? points : 0;
  await prisma.$executeRaw`
    INSERT INTO practice_daily (day, user_id, plays, wins, plays_beg, plays_int, plays_exp,
      wins_beg, wins_int, wins_exp, wins_cus, act_points, pts_beg, pts_int, pts_exp,
      create_time, update_time)
    VALUES (${day}, ${uid}, ${countInc}, ${winInc}, ${countInc * begInc}, ${countInc * intInc}, ${countInc * expInc},
      ${winInc * winBegInc}, ${winInc * winIntInc}, ${winInc * winExpInc}, ${winInc * winCusInc},
      ${points}, ${ptsBeg}, ${ptsInt}, ${ptsExp}, ${now}, ${now})
    ON DUPLICATE KEY UPDATE
      plays = plays + ${countInc},
      wins = wins + ${winInc},
      plays_beg = plays_beg + ${countInc * begInc},
      plays_int = plays_int + ${countInc * intInc},
      plays_exp = plays_exp + ${countInc * expInc},
      wins_beg = wins_beg + ${winInc * winBegInc},
      wins_int = wins_int + ${winInc * winIntInc},
      wins_exp = wins_exp + ${winInc * winExpInc},
      wins_cus = wins_cus + ${winInc * winCusInc},
      act_points = act_points + ${points},
      pts_beg = pts_beg + ${ptsBeg},
      pts_int = pts_int + ${ptsInt},
      pts_exp = pts_exp + ${ptsExp},
      update_time = ${now}`;

  // 24h 分布桶（后台 /admin/practice 小时图；失败静默不阻断上传）
  try {
    const hour = Math.floor(((now + 28800) % 86400) / 3600);
    await prisma.$executeRaw`
      INSERT INTO practice_hourly (day, hour, plays, create_time, update_time)
      VALUES (${day}, ${hour}, ${countInc}, ${now}, ${now})
      ON DUPLICATE KEY UPDATE
        plays = plays + ${countInc},
        update_time = ${now}`;
  } catch { /* ignore */ }
  // 地区日汇总（按请求 IP 归属省；失败静默——地区卡缺行不影响主计数）
  try {
    const ipArea = (await ipToArea(getClientIp(req))) || "未知";
    await prisma.$executeRaw`
      INSERT INTO practice_area_daily (day, user_id, area, plays, wins, create_time, update_time)
      VALUES (${day}, ${uid}, ${ipArea}, ${countInc}, ${winInc}, ${now}, ${now})
      ON DUPLICATE KEY UPDATE
        plays = plays + ${countInc},
        wins = wins + ${winInc},
        update_time = ${now}`;
  } catch { /* ignore */ }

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
