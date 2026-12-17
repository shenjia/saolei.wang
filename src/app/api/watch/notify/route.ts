// 粉丝端「正在练习」通知数据（2026-11-27 张老师需求）：登录玩家轮询，返回
// 我关注且正在练习（可被旁观，玩完至少一盘、含踩雷局）的玩家摘要（姓名/性别/军衔/
// 头像）——客户端右下角悬浮气泡消费。
// 上线开关：默认开启；紧急关闭在服务器 .env 设 LIVE_ENABLED=0（2026-11-27 张老师确认上线）。

import { NextResponse } from "next/server";
import { existsSync } from "node:fs";
import path from "node:path";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { liveStreamers, viewerCount, getState } from "@/lib/live-rep";
import { followingSet } from "@/lib/follow";
import { resolveTitleDisplay, parseTitleSystem } from "@/lib/title-system";
import { resolveAvatarUrl, DEFAULT_AVATAR } from "@/lib/avatar";
import { getLocale } from "@/lib/i18n/server";
import { playerDisplayName, rankAbbr } from "@/lib/i18n/core";
import { TITLE_COLORS, type VideoLevel } from "@/lib/config";

/** 上线闸口（2026-11-27 张老师确认上线）：默认全站开启；
 *  紧急关闭只需在服务器 .env 设 LIVE_ENABLED=0（无需重新构建）。
 *  ⚠️ 不再用 host 前缀判断——nginx 配置变化即失效，且生产域名不叫 dev.* */
function liveEnabled(): boolean {
  return process.env.LIVE_ENABLED !== "0";
}

export const dynamic = "force-dynamic";

interface NotifyStreamer {
  uid: number;
  name: string;
  /** 英文名原始值（2026-12-10 23:4x）：与 /api/watch/online 同因——服务端 dispName
   *  在 ?lang=en 调试语言下判不出 en，客户端按本字段本地挑名 */
  en: string;
  /** 显示名（2026-12-10 英文站）：en＝英文名（空回落中文）；zh＝中文名。与
   *  /api/watch/online 同口径——name 字段保持中文原名，显示一律取本字段 */
  dispName: string;
  /** 军衔缩写（2026-12-10 英文站）：en＝PV1/MAJ…；zh 为 null（客户端显示 title 原名）。
   *  title 字段保持中文军衔名不变 */
  abbr: string | null;
  sex: number;
  title: string;
  titleColor: string;
  /** 头像 URL（登录玩家一般有 player 墙图，此处复用 resolveAvatarUrl 口径
   *  ——头像兜底交给客户端 DefaultAvatar） */
  avatar: string;
  isDefault: boolean;
  /** 当前旁观人数（2026-11-27 14:16 张老师需求：气泡下沿显示「x人正在旁观」） */
  viewers: number;
  /** 比赛模式（2026-11-27 20:30 张老师定）：玩家在比赛时真——气泡文案
   *  「正在练习」换「正在比赛」 */
  comp: boolean;
  /** 当前局级别（2026-11-29 22:12 张老师定「练习X级中」）：心跳落盘的 state.level
   *  （恒 beg/int/exp；自定义盘客户端回落 beg，服务端无法区分） */
  level: VideoLevel;
}

export async function GET(req: Request) {
  // 显示名/军衔缩写随请求语言（2026-12-10 张老师报「/watch 整体需要翻译」）
  const locale = await getLocale();
  if (!liveEnabled()) return NextResponse.json({ error: "Not Found" }, { status: 404 });
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "请先登录" }, { status: 401 });
  const streamers = await liveStreamers();
  if (!streamers.length) return NextResponse.json({ ok: true, streamers: [] });
  /* 粉丝视角过滤：只看「我关注且非我」的玩家 */
  const mySet = await followingSet(session.uid, streamers.map((s) => s.uid));
  const candidates = streamers.filter((s) => mySet.has(s.uid));
  if (!candidates.length) return NextResponse.json({ ok: true, streamers: [] });
  /* 摘要组装（姓名/性别/军衔/头像） */
  const users = await prisma.user.findMany({
    where: { id: { in: candidates.map((c) => BigInt(c.uid)) } },
    select: { id: true, chineseName: true, englishName: true, sex: true, avatar: true, status: true },
  });
  const scores = await prisma.userScores.findMany({
    where: { id: { in: candidates.map((c) => BigInt(c.uid)) } },
    select: { id: true, expTime: true },
  });
  const scoreMap = new Map(scores.map((s) => [Number(s.id), Number(s.expTime ?? 0)]));
  const out: NotifyStreamer[] = [];
  for (const u of users) {
    const uid = Number(u.id);
    const t = await resolveTitleDisplay(
      parseTitleSystem(null),
      scoreMap.get(uid) ?? 0,
      u.status === 0 && (scoreMap.get(uid) ?? 0) > 0,
      u.sex,
      uid,
    );
    /* 头像：默认墙图存在时给 URL，否则空串（客户端 DefaultAvatar 兜底） */
    const hasWall = u.avatar === "1"
      && existsSync(path.join(process.cwd(), "public", "images", "player", `${uid}.jpg`));
    const avatar = resolveAvatarUrl(u.avatar, hasWall ? `/images/player/${uid}.jpg` : DEFAULT_AVATAR);
    const stNow = getState(uid); // 一次读取：comp 与 level 同源
    out.push({
      uid,
      name: u.chineseName,
      en: u.englishName ?? "",
      dispName: playerDisplayName(locale, u),
      abbr: rankAbbr(locale, t.name),
      sex: u.sex,
      title: t.name,
      titleColor: t.color ?? TITLE_COLORS[t.name] ?? "#939387",
      avatar,
      isDefault: avatar === DEFAULT_AVATAR,
      viewers: viewerCount(uid), /* 旁观数（>0 时气泡显示「x人正在旁观」） */
      /* comp 与 level 一次读 state 同源（比赛局文案「正在比赛」不吃级别） */
      comp: !!stNow?.compId, /* 比赛模式（20:30 张老师定）→「正在比赛」 */
      level: stNow?.level ?? "beg", /* 练习级别（22:12 张老师定）→「正在练习X级」 */
    });
  }
  return NextResponse.json({ ok: true, streamers: out });
}
