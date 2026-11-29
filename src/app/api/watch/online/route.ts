// 练习页「有N人正在和你一起练习」（2026-11-29 张老师需求）：登录玩家轮询，返回
// 全站当前正在练习且开启旁观（可被旁观）的玩家摘要（排除自己）——练习页主板块下方
// 一行深灰小字的 N 与点击展开的名单共同消费。
// 口径与右下角「正在练习」通知（/api/watch/notify）同一份在线判定 liveStreamers
// （心跳新鲜 + allow + 已玩完至少一盘）、同一套军衔/旁观数/比赛态字段；**区别只在
// 关注过滤**（2026-11-29 张老师定：「旁观不应该要求关注，关注只决定是否推送通知」）
// ——通知只推我关注的人，本接口给全站可旁观者，任何人点进去都能看（黑名单除外）。
// 20:27 张老师定名单第二行「正在练习X级」：每行带 level（state.level），客户端按 LEVEL_NAMES 取名。
// 上线开关与其他 /api/watch/* 一致：服务器 .env 设 LIVE_ENABLED=0 即关闭。

import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { liveStreamers, viewerCount, getState } from "@/lib/live-rep";
import { TITLE_COLORS, TITLES, type VideoLevel } from "@/lib/config";
import { resolveTitleDisplay, parseTitleSystem } from "@/lib/title-system";

export const dynamic = "force-dynamic";

interface OnlineStreamerRow {
  uid: number;
  name: string;
  sex: number;
  title: string;
  titleColor: string;
  /** 当前旁观人数（>0 时名单第二行显示「x人正在旁观」，否则「点击去旁观」） */
  viewers: number;
  /** 比赛模式：真＝「正在练习」换「正在比赛」（与通知气泡同口径） */
  comp: boolean;
  /** 当前局级别（20:27 张老师定名单第二行「正在练习X级」）：心跳落盘的 state.level。
   *  ⚠️ VideoLevel 只有 beg/int/exp——心跳路由对非标准值（含自定义盘）一律回落 beg，
   *  服务端无法区分自定义盘，客户端按 LEVEL_NAMES 取名即可 */
  level: VideoLevel;
  /** 排序用：高级成绩秒（越小越高），不下发到客户端 */
  expTime: number;
}

/** 军衔高低（2026-11-29 张老师定「按军衔高低从左到右排列」）：直接复用 TITLES 的
 *  高低顺序（预备役排最后）——与 /api/watch/viewers 名单排序同式（TITLES 是字面量
 *  联合数组，先转 Map<string, number> 再按 string 查） */
const TITLE_ORDER: Map<string, number> = new Map(TITLES.map((title, i) => [title as string, i]));
function titleRank(title: string): number {
  return title === "预备役" ? TITLES.length : TITLE_ORDER.get(title) ?? TITLES.length;
}

export async function GET() {
  if (process.env.LIVE_ENABLED === "0") {
    return NextResponse.json({ error: "Not Found" }, { status: 404 });
  }
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "请先登录" }, { status: 401 });

  /* 全站在线练习者，排除自己（自己不在「和你一起」里） */
  const candidates = liveStreamers().filter((s) => s.uid !== session.uid);
  if (!candidates.length) return NextResponse.json({ ok: true, count: 0, streamers: [] });
  const ids = candidates.map((c) => BigInt(c.uid));
  const [users, scores] = await Promise.all([
    prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, chineseName: true, sex: true, status: true },
    }),
    prisma.userScores.findMany({
      where: { id: { in: ids } },
      select: { id: true, expTime: true },
    }),
  ]);
  const scoreMap = new Map(scores.map((s) => [Number(s.id), Number(s.expTime ?? 0)]));
  const titleSys = parseTitleSystem(null);
  const rows: OnlineStreamerRow[] = [];
  for (const u of users) {
    const uid = Number(u.id);
    const expTime = scoreMap.get(uid) ?? 0;
    const stNow = getState(uid); // 一次读取：comp 与 level 同源
    const t = await resolveTitleDisplay(
      titleSys,
      expTime,
      u.status === 0 && expTime > 0,
      u.sex,
      uid,
    );
    rows.push({
      uid,
      name: u.chineseName,
      title: t.name,
      titleColor: t.color ?? TITLE_COLORS[t.name] ?? "#939387",
      sex: u.sex,
      viewers: viewerCount(uid),
      comp: !!stNow?.compId,
      level: stNow?.level ?? "beg",
      expTime,
    });
  }
  /* 军衔高→低（张老师定「从左到右」）；同军衔按高级成绩、再按 uid 保证稳定。
     count＝过滤后的总人数（与 streamers.length 一致），客户端取前 5 展示 */
  rows.sort((a, b) => titleRank(a.title) - titleRank(b.title) || a.expTime - b.expTime || a.uid - b.uid);
  const streamers = rows.map(({ expTime: _expTime, ...rest }) => rest);
  return NextResponse.json({ ok: true, count: streamers.length, streamers });
}
