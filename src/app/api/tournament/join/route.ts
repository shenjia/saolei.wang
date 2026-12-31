// 比赛报名接口（POST /api/tournament/join，2026-11-13）
// 仅未开始的比赛可报名；一人一比赛一条（唯一索引防重）。
// 进行中/已结束的比赛返回明确错误——报名闸只认「未开始」。
// DELETE 同路径退赛（2026-11-13 五轮 20:13 张老师定：已报名 hover「退赛」，
// confirmDialog 确认后调本接口）；同样只认「未开始」，退赛不写动态
// （动态板块无退赛事件类型，张老师未要求）。

import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import {
  addTourEvent,
  TOUR_EVENT_PLAYER_JOIN,
  TOUR_JOIN_FORBIDDEN_ERROR,
  tourStatus,
  canJoinTournament,
} from "@/lib/tournament";
import { publishNews } from "@/lib/news";
import { NEWS_TYPE } from "@/lib/config";

export async function POST(req: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "请先登录后再报名" }, { status: 401 });
  }

  let body: { id?: unknown };
  try {
    body = (await req.json()) as { id?: unknown };
  } catch {
    return NextResponse.json({ ok: false, error: "参数错误" }, { status: 400 });
  }
  const id = parseInt(String(body.id ?? ""), 10);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ ok: false, error: "参数错误" }, { status: 400 });
  }

  const comp = await prisma.tournament.findUnique({ where: { id: BigInt(id) } });
  // 公开闸（2026-12-25 张老师需求）：不公开（草稿态）比赛按不存在处理（防猜 id 直调接口报名）；
  // 管理员放行（张老师 12-25 补口径：能进入口就应可看——报名/开赛等同详情页预览权限）
  if (!comp || (!comp.isPublic && session.role < 10)) {
    return NextResponse.json({ ok: false, error: "比赛不存在" }, { status: 404 });
  }

  const now = Math.floor(Date.now() / 1000);
  const st = tourStatus(comp.startTime, comp.endTime, now);
  if (st !== "upcoming") {
    return NextResponse.json(
      { ok: false, error: st === "active" ? "比赛已开始，无法报名" : "比赛已结束，无法报名" },
      { status: 400 }
    );
  }

  // 报名资格闸（2026-12-31 张老师改口径）：必须三个级别成绩齐全（sum_time>0，
  // 即已加入全国总计排行）才能报名；只有初/中单项成绩、未加入全国排行者拒报。
  // 两个报名入口（列表 TourSignupButton、详情 SignupEntryBox）均把 error 用红气泡显示
  if (!(await canJoinTournament(session.uid))) {
    return NextResponse.json(
      { ok: false, error: TOUR_JOIN_FORBIDDEN_ERROR },
      { status: 403 }
    );
  }

  try {
    await prisma.tournamentEntry.create({
      data: {
        tournamentId: comp.id,
        userId: BigInt(session.uid),
        createTime: BigInt(now),
      },
    });
  } catch (e) {
    // 唯一索引冲突 = 重复报名（并发双击兜底）
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      return NextResponse.json({ ok: false, error: "你已报名过这场比赛" }, { status: 400 });
    }
    throw e;
  }

  // 「玩家报名参加」动态（2026-11-13 二期：详情页动态板块）
  await addTourEvent(Number(comp.id), TOUR_EVENT_PLAYER_JOIN, session.uid);

  // 个人动态 type=58「报名参加了 FFFFF」（2026-11-19 张老师需求）：FFFFF=比赛全称
  // 可点跳详情页（reference=比赛 id，渲染端批量带出 tournament 主体）；
  // 仅个人主页「动态」+关注流可见（不进 NEWS_HOME_TYPES）；关注者可见由关注流
  // 「关注目标全部动态」口径天然覆盖
  await publishNews({
    type: NEWS_TYPE.TOUR_JOIN,
    userId: session.uid,
    reference: Number(comp.id),
  });

  return NextResponse.json({ ok: true });
}

/** 退赛（DELETE 同路径，五轮 20:13）：仅未开始可退；幂等删一条报名记录 */
export async function DELETE(req: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "请先登录后再操作" }, { status: 401 });
  }

  let body: { id?: unknown };
  try {
    body = (await req.json()) as { id?: unknown };
  } catch {
    return NextResponse.json({ ok: false, error: "参数错误" }, { status: 400 });
  }
  const id = parseInt(String(body.id ?? ""), 10);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ ok: false, error: "参数错误" }, { status: 400 });
  }

  const comp = await prisma.tournament.findUnique({ where: { id: BigInt(id) } });
  // 公开闸（2026-12-25）：不公开比赛退赛接口同样按不存在处理（防探测）
  if (!comp || !comp.isPublic) {
    return NextResponse.json({ ok: false, error: "比赛不存在" }, { status: 404 });
  }

  const now = Math.floor(Date.now() / 1000);
  const st = tourStatus(comp.startTime, comp.endTime, now);
  if (st !== "upcoming") {
    return NextResponse.json(
      { ok: false, error: st === "active" ? "比赛已开始，无法退赛" : "比赛已结束，无法退赛" },
      { status: 400 }
    );
  }

  const del = await prisma.tournamentEntry.deleteMany({
    where: { tournamentId: comp.id, userId: BigInt(session.uid) },
  });
  if (del.count === 0) {
    return NextResponse.json({ ok: false, error: "你尚未报名这场比赛" }, { status: 400 });
  }

  return NextResponse.json({ ok: true });
}
