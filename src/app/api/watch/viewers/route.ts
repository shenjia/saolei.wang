// 玩家查看当前旁观者名单（2026-11-28 张老师需求）：练习页「N人正在旁观」
// hover 气泡使用。缺省只允许读取自己的名单，避免旁路探测他人在看谁。
// 2026-11-30 张老师定旁观页复用徽标：新增可选 ?uid=<被旁观玩家>——观众看「还有谁
// 也在看这位玩家」。闸门与 feed/rep 一致：登录 + 未被该玩家拉黑；与 feed 同一份
// displayedViewerSessions 展示名单口径（名单与徽标人数天然一致，且局内不减少）。
// 上线开关与其他 /api/watch/* 一致：服务器 .env 设 LIVE_ENABLED=0 即关闭。

import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { isBlocked } from "@/lib/follow";
import { prisma } from "@/lib/db";
import { displayedViewerSessions } from "@/lib/live-rep";
import { dualTitles } from "@/lib/title-system";
import { TITLES, TITLE_COLORS } from "@/lib/config";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (process.env.LIVE_ENABLED === "0") {
    return NextResponse.json({ error: "Not Found" }, { status: 404 });
  }
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "请先登录" }, { status: 401 });

  /* 目标玩家（2026-11-30）：缺省＝自己（练习页原口径不变）；带 uid＝旁观页看别人的名单，
   * 必须未被对方拉黑（与 feed 路由同闸） */
  const raw = new URL(req.url).searchParams.get("uid");
  const target = raw === null ? session.uid : Number(raw);
  if (!Number.isInteger(target) || target <= 0) return NextResponse.json({ error: "玩家非法" }, { status: 400 });
  if (target !== session.uid && await isBlocked(target, session.uid)) {
    return NextResponse.json({ error: "由于该玩家的隐私设置，你无法旁观" }, { status: 403 });
  }

  const active = displayedViewerSessions(target);
  if (!active.length) return NextResponse.json({ ok: true, viewers: [] });
  const firstAtMap = new Map(active.map((a) => [a.uid, a.firstAt]));
  const bigIds = active.map((a) => BigInt(a.uid));
  const now = Date.now();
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
  const titleRows = users.map((u) => {
    const uid = Number(u.id);
    const expTime = scoreMap.get(uid) ?? 0;
    return { userId: uid, expTime, ranked: u.status === 0 && expTime > 0, sex: u.sex };
  });
  /* 一次取总司令动态阈值，逐人按当前高级成绩快照算军衔；排序直接复用 TITLES
     的高低顺序（预备役排最后），同军衔再按高级成绩、uid 保证稳定。 */
  const titles = await dualTitles(titleRows);
  const rows = users.map((u, i) => {
    const uid = Number(u.id);
    const title = titles[i].m;
    /* 旁观时长（2026-11-28 张老师定）：最小单位 1 分钟——按 floor 取整分钟，
       不足 1 分钟按 1 分钟计 */
    const sinceMin = Math.max(1, Math.floor((now - (firstAtMap.get(uid) ?? now)) / 60_000));
    return {
      uid,
      name: u.chineseName,
      /* 英文名（2026-12-10 张老师报「英文站旁观列表应显示英文名」）：英文站客户端
         按 playerDisplayName 口径挑名（en 有值用 en，为空回落中文） */
      en: u.englishName ?? "",
      sex: u.sex,
      title,
      titleColor: TITLE_COLORS[title] ?? "#939387",
      expTime: titleRows[i].expTime,
      sinceMin,
    };
  });
  const titleOrder = new Map<string, number>(TITLES.map((title, i) => [title, i]));
  rows.sort((a, b) => {
    const ar = a.title === "预备役" ? TITLES.length : titleOrder.get(a.title) ?? TITLES.length;
    const br = b.title === "预备役" ? TITLES.length : titleOrder.get(b.title) ?? TITLES.length;
    return ar - br || a.expTime - b.expTime || a.uid - b.uid;
  });
  return NextResponse.json({
    ok: true,
    viewers: rows.map(({ uid, name, en, sex, title, titleColor, sinceMin }) => ({ uid, name, en, sex, title, titleColor, sinceMin })),
  });
}
