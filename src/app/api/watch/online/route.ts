// 练习页「有N人正在和你一起练习」（2026-11-29 张老师需求）：返回全站当前正在练习的
// 玩家摘要（排除自己；未登录为全站）——练习页主板块下方一行深灰小字的 N 与点击展开的
// 名单共同消费。**未登录可访问**（2026-11-30 张老师定，详见文末）。
// 在线判定与右下角「正在练习」通知（/api/watch/notify）同源：livePracticers()
// （心跳新鲜 + 已玩完至少一盘）。**与通知的两处差别**：
//  ①关注（2026-11-29 张老师定「旁观不应该要求关注，关注只决定是否推送通知」）：
//    通知只推我关注的人，本接口给全站——任何人点进去都能看（黑名单除外）
//  ②allow（20:45 张老师定「未开旁观的玩家也应该出现在列表中并计数，只是不显示绿点」）：
//    不论 allow 全给，随行下发 canWatch——false 时客户端不画绿点、第二行右侧显
//    「未开启旁观」且点击不跳转；notify 仍只推可旁观者（liveStreamers＝allow 子集）
//  ③宽限（2026-12-02 方案A 张老师定）：心跳停但上一场刚结束（60s 宽限内）的玩家
//    保留在列表随行下发 stale——客户端灰点标「上一局已结束」、点击不跳转、不计观众；
//    notify 不受影响（宽限行不进通知）。治局间空档造成的列表人数 1↔0 闪烁
// 20:27 张老师定名单第二行「正在练习X级」：每行带 level（state.level），客户端按 LEVEL_NAMES 取名。
// 2026-11-30 张老师定「未登录用户也应该可以看到在线练习列表，但去旁观时弹出登录窗口」：
//  本接口**未登录可访问**（原 401 闸撤销）；未登录没有「自己」可排除（myUid=0），名单为全站。
//  旁观页 /watch/[uid] 本身仍必登录（SSR 307 到登录页），客户端对未登录点卡片改为弹登录窗。
// 上线开关与其他 /api/watch/* 一致：服务器 .env 设 LIVE_ENABLED=0 即关闭。

import { NextResponse } from "next/server";
import { existsSync } from "node:fs";
import path from "node:path";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { livePracticers, viewerCount, getState } from "@/lib/live-rep";
import { TITLE_COLORS, TITLES, type VideoLevel } from "@/lib/config";
import { resolveTitleDisplay, parseTitleSystem } from "@/lib/title-system";
import { resolveAvatarUrl, DEFAULT_AVATAR } from "@/lib/avatar";
import { getLocale } from "@/lib/i18n/server";
import { playerDisplayName, rankAbbr } from "@/lib/i18n/core";

export const dynamic = "force-dynamic";

/* 2026-12-14 张老师「ABC 一起走」A 层：在线名单 3s 微缓存。
   本接口每个登录态标签页 10s 一拍（OnlineWatchBar.poll），且 HTTP 层 no-store 不经 nginx
   缓存；原实现每拍都要两次 Prisma 查询 + 逐行 existsSync 头像 + resolveTitleDisplay，
   与首页回源/RSC 导航抢同一份连接池，是 09:3x 12~25s 排队挤兑的主要来源之一。
   名单本身由 livePracticers() 的 3s 扫盘缓存驱动，结果再缓存 3s 不降低新鲜度口径
   （心跳新鲜度/宽限/allow 判定全部在 livePracticers 内完成）。
   键必须含 myUid（排除自己）/excludeUid（旁观页排除被旁观者）/locale（中英显示名与军衔缩写），
   否则会串号或串语言；挂在 globalThis 以兼容同模块多 server chunk。 */
const WATCH_ONLINE_CACHE_MS = 3000;
type WatchOnlineCacheEntry = { at: number; body: unknown };
const watchOnlineCache: Map<string, WatchOnlineCacheEntry> =
  ((globalThis as typeof globalThis & { __saoleiWatchOnlineCache?: Map<string, WatchOnlineCacheEntry> })
    .__saoleiWatchOnlineCache ??= new Map());

interface OnlineStreamerRow {
  uid: number;
  name: string;
  sex: number;
  title: string;
  titleColor: string;
  /** 头像 URL（2026-11-29 张老师报「有头像的玩家显示成剪影」：首版漏查 avatar）。
   *  与 /api/watch/notify 同口径——resolveAvatarUrl 解析新版上传 / OAuth 外链 /
   *  旧站照片墙，无头像落 DEFAULT_AVATAR；客户端见 isDefault 即渲染 DefaultAvatar
   *  （军衔制性别剪影），否则 <img src=avatar> */
  avatar: string;
  isDefault: boolean;
  /** 当前旁观人数（>0 时名单第二行显示「x人正在旁观」，否则「点击去旁观」） */
  viewers: number;
  /** 比赛模式：真＝「正在练习」换「正在比赛」（与通知气泡同口径） */
  comp: boolean;
  /** 可否旁观（20:45 张老师定）：false＝玩家关了「允许旁观」/年龄闸——进名单、计入 N，
   *  但无绿点、第二行显「未开启旁观」、点击不跳转（feed 对 allow=false 恒空） */
  canWatch: boolean;
  /** 宽限行（2026-12-02 方案A）：true＝心跳已停但上一场刚结束（列表宽限 60s 内）
   *  ——客户端灰点标「上一局已结束」、点击不跳转（feed 此时恒空）；不计入观众数 */
  stale: boolean;
  /** 英文名原始值（2026-12-10 23:4x）：服务端 dispName 在 ?lang=en 调试语言下判不出
   *  en（API fetch 不带 ?lang=，getLocale 落 zh）——客户端改按本字段本地挑名 */
  en: string;
  /** 显示名（2026-12-10 英文站）：en＝英文名（空回落中文）；zh 与 name 相同。name 字段保持中文原名
   *  不变（排序/其它调用方依赖它），显示一律取本字段 */
  dispName: string;
  /** 军衔缩写（2026-12-10 英文站列表口径）：en＝PV1/MAJ…；zh 为 null（客户端显示 title 原名）。
   *  title 字段保持中文军衔名不变——排序 titleRank 靠它查表 */
  abbr: string | null;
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

export async function GET(req: Request) {
  if (process.env.LIVE_ENABLED === "0") {
    return NextResponse.json({ error: "Not Found" }, { status: 404 });
  }
  const session = await getSession();
  /* 未登录可访问（2026-11-30）：没有「自己」可排除，myUid=0 不匹配任何人 */
  const myUid = session?.uid ?? 0;
  // 显示名/军衔缩写随请求语言（2026-12-10 张老师报「在线练习列表没有翻译」）：英文站人名显示英文名、
  // 军衔用缩写（与列表/徽章处口径一致）。排序仍用中文 title（titleRank 查表），不受影响
  const locale = await getLocale();
  const cacheKey = `${myUid}:${new URL(req.url).searchParams.get("exclude") ?? ""}:${locale}`;
  const cached = watchOnlineCache.get(cacheKey);
  if (cached && Date.now() - cached.at < WATCH_ONLINE_CACHE_MS) {
    return NextResponse.json(cached.body);
  }

  /* 全站在线练习者（不论 allow），排除自己（自己不在「和你一起」里）；可选 ?exclude=<uid>
     再排除指定玩家（2026-11-29 21:41 张老师定旁观页底部「还有 n 人正在练习」——正在被旁观
     的那位不算「还有」，N 与名单在服务端一并剔除，两者天然一致） */
  const excludeUid = Number(new URL(req.url).searchParams.get("exclude"));
  const candidates = (await livePracticers()).filter((p) => p.uid !== myUid && !(excludeUid > 0 && p.uid === excludeUid));
  if (!candidates.length) {
    const body = { ok: true, count: 0, streamers: [] };
    watchOnlineCache.set(cacheKey, { at: Date.now(), body });
    return NextResponse.json(body);
  }
  const ids = candidates.map((c) => BigInt(c.uid));
  const [users, scores] = await Promise.all([
    prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, chineseName: true, englishName: true, sex: true, avatar: true, status: true },
    }),
    prisma.userScores.findMany({
      where: { id: { in: ids } },
      select: { id: true, expTime: true },
    }),
  ]);
  const scoreMap = new Map(scores.map((s) => [Number(s.id), Number(s.expTime ?? 0)]));
  /* 名单行（LivePracticer）按 uid 索引：行循环遍历的是库结果 users，allow/stale
     从名单行取（2026-12-02 方案A：宽限行也带 allow，口径统一走名单行） */
  const candMap = new Map(candidates.map((c) => [c.uid, c]));
  const titleSys = parseTitleSystem(null);
  const rows: OnlineStreamerRow[] = [];
  for (const u of users) {
    const uid = Number(u.id);
    const p = candMap.get(uid);
    const expTime = scoreMap.get(uid) ?? 0;
    const stNow = getState(uid); // 一次读取：comp 与 level 同源
    const t = await resolveTitleDisplay(
      titleSys,
      expTime,
      u.status === 0 && expTime > 0,
      u.sex,
      uid,
    );
    /* 头像：与 /api/watch/notify 同口径。旧站标记位 avatar="1" 还须实体文件在
       （public/images/player/{uid}.jpg；迁移缺口见 deploy.md）才认，否则落默认图 */
    const hasWall = u.avatar === "1"
      && existsSync(path.join(process.cwd(), "public", "images", "player", `${uid}.jpg`));
    const avatar = resolveAvatarUrl(u.avatar, hasWall ? `/images/player/${uid}.jpg` : DEFAULT_AVATAR);
    rows.push({
      uid,
      name: u.chineseName,
      en: u.englishName ?? "",
      dispName: playerDisplayName(locale, u),
      abbr: rankAbbr(locale, t.name),
      title: t.name,
      titleColor: t.color ?? TITLE_COLORS[t.name] ?? "#939387",
      avatar,
      isDefault: avatar === DEFAULT_AVATAR,
      sex: u.sex,
      /* allow 直接取 LivePracticer（2026-12-02 方案A 宽限行也带 allow——state 超时
         保留后 stNow 仍在，但口径统一走名单行防 state 已删的边缘不一致） */
      canWatch: p?.allow ?? true,
      /* 宽限行：观众早已散场（feed 恒空）——观众数/比赛标记一律归零 */
      viewers: !(p?.stale) && stNow?.allow !== false ? viewerCount(uid) : 0,
      comp: !(p?.stale) && !!stNow?.compId,
      level: stNow?.level ?? "beg",
      stale: p?.stale ?? false,
      expTime,
    });
  }
  /* 军衔高→低（张老师定「从左到右」）；同军衔按高级成绩、再按 uid 保证稳定。
     可旁观者优先（同军衔内）：能看的人排前、关旁观者排后——名单只显示前 8 个，否则一个
     关了旁观的高军衔会把可看的低军衔挤出名单。count＝总人数（含未开旁观者，与
     streamers.length 一致） */
  rows.sort((a, b) => titleRank(a.title) - titleRank(b.title) || Number(b.canWatch) - Number(a.canWatch) || a.expTime - b.expTime || a.uid - b.uid);
  const streamers = rows.map(({ expTime: _expTime, ...rest }) => rest);
  const body = { ok: true, count: streamers.length, streamers };
  watchOnlineCache.set(cacheKey, { at: Date.now(), body });
  return NextResponse.json(body);
}
