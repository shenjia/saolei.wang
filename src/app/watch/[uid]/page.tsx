// 旁观观看页（2026-11-27 张老师需求）：观众进玩家主页「在线练习中」入口，
// 看到玩家的排行局自动连播——无进度条、无「回放/上一局」字样，形态接近实时旁观。
// 数据源＝服务端按 gameId 落的 EVF（含踩雷/重开的局），局级下发天然杜绝实时报点。
//
// 权限闸（2026-11-29 张老师定「旁观不应该要求关注，关注只决定是否推送通知」）：
// 本页 SSR 只做「登录 + 未拉黑」的入口判断，通过即进 LiveWatch 观看态；原「未关注 →
// 引导态 + 关注按钮」分支撤销。关注态仍查出，但只用于停止引导页的关注按钮初始显示
// （LiveGateAction）。数据访问经 feed/rep 路由二次鉴权，口径同步（登录 + 未拉黑）。
// 上线开关：默认开启；紧急关闭在服务器 .env 设 LIVE_ENABLED=0（2026-11-27 张老师确认上线）。

import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { existsSync } from "node:fs";
import path from "node:path";
import { getSession } from "@/lib/auth";
import { isBlocked, isFollowing } from "@/lib/follow";
import { prisma } from "@/lib/db";
import { resolveTitleDisplay, parseTitleSystem } from "@/lib/title-system";
import { resolveAvatarUrl, DEFAULT_AVATAR } from "@/lib/avatar";
import { TITLE_COLORS } from "@/lib/config";
import { getOnlineMetricDists } from "@/lib/queries";
import { isLiveNow, getState } from "@/lib/live-rep";
import { LiveWatch } from "./LiveWatch";
import { OnlineWatchBar } from "@/core/src/components/OnlineWatchBar";
import { getI18n } from "@/lib/i18n/server";
import { playerDisplayName } from "@/lib/i18n/core";

export const dynamic = "force-dynamic";

/** 上线闸口（2026-11-27 张老师确认上线）：默认全站开启；
 *  紧急关闭在服务器 .env 设 LIVE_ENABLED=0（无需重新构建） */
function liveEnabled(): boolean {
  return process.env.LIVE_ENABLED !== "0";
}

/** 观看页标题行数据：头像/中文名/性别/称号 + 玩家名 */
async function liveHost(uid: number) {
  const [u, sc] = await Promise.all([
    prisma.user.findUnique({
      where: { id: uid },
      select: {
        chineseName: true, englishName: true, sex: true, avatar: true,
        status: true,
      },
    }),
    prisma.userScores.findUnique({
      where: { id: uid },
      select: { expTime: true },
    }),
  ]);
  if (!u) notFound();
  const hasWallPhoto = u.avatar === "1"
    && existsSync(path.join(process.cwd(), "public", "images", "player", `${uid}.jpg`));
  const avatar = resolveAvatarUrl(u.avatar, hasWallPhoto ? `/images/player/${uid}.jpg` : DEFAULT_AVATAR);
  const isDefault = avatar === DEFAULT_AVATAR;
  const expMs = Number(sc?.expTime ?? 0);
  const t = await resolveTitleDisplay(
    parseTitleSystem(null), // 服务端默认体系（军衔制）；观看页不随观看者切换
    expMs,
    u.status === 0 && expMs > 0,
    u.sex,
    uid,
  );
  return {
    name: u.chineseName,
    pinyin: u.englishName.trim(),
    sex: u.sex,
    avatar,
    isDefault,
    title: t.name,
    /* 军衔制配色按 TITLE_COLORS（resolveTitleDisplay 军衔不带 color——样式类
       驱动；观看页两处（标题行/引导页）都需要直接色值） */
    titleColor: t.color ?? TITLE_COLORS[t.name] ?? "#939387",
  };
}

/** 页面标题「旁观XXX的练习」（2026-11-27 20:30 张老师定：比赛模式换「的比赛」） */
async function liveTitle(uid: number): Promise<string> {
  const u = await prisma.user.findUnique({
    where: { id: uid },
    select: { chineseName: true, englishName: true },
  });
  // 标题随语言（2026-12-10 张老师报「旁观页整体需要翻译」）：玩家名按语言取显示名（en＝英文名）
  const { t, locale } = await getI18n();
  if (!u) return t("旁观练习");
  const comp = getState(uid)?.compId;
  const name = playerDisplayName(locale, u);
  return comp ? t("旁观{name}的比赛", { name }) : t("旁观{name}的练习", { name });
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ uid: string }>;
}): Promise<Metadata> {
  const { uid: raw } = await params;
  const uid = Number(raw);
  if (!liveEnabled() || !Number.isInteger(uid) || uid <= 0) {
    return { title: (await getI18n()).t("旁观练习") };
  }
  return { title: await liveTitle(uid) };
}

export default async function LivePage({
  params,
}: {
  params: Promise<{ uid: string }>;
}) {
  if (!liveEnabled()) notFound();
  const { uid: raw } = await params;
  const uid = Number(raw);
  if (!Number.isInteger(uid) || uid <= 0) notFound();
  const session = await getSession();
  if (!session) {
    /* 未登录直接跳登录页（2026-11-27 张老师定），登录后回跳本页 */
    redirect(`/account/login?next=${encodeURIComponent(`/watch/${uid}`)}`);
  }

  /* 拉黑＝硬拒（黑名单用户无法进任何态） */
  const blocked = uid !== session.uid && await isBlocked(uid, session.uid);
  if (blocked) {
    const { t } = await getI18n();
    return (
      <main id="page">
        <div className="box" style={{ padding: 40, textAlign: "center" }}>
          <h2>{t("无法旁观")}</h2>
          <p>{t("由于该玩家的隐私设置，你无法旁观。")}</p>
        </div>
      </main>
    );
  }

  const host = await liveHost(uid);
  /* 关注态只用于停止引导页的关注按钮初始显示（关注不再是旁观前提，2026-11-29） */
  const [following, metricDists] = await Promise.all([
    uid === session.uid ? Promise.resolve(true) : isFollowing(session.uid, uid),
    getOnlineMetricDists(), // 评级基准分布池（练习页同源）
  ]);

  const live = isLiveNow(uid);
  /* 比赛模式（2026-11-27 20:30 张老师定）：state 心跳落盘的当前比赛——
     传给 LiveWatch 做 SSR 初始显示（标题行「正在参加xxx」），轮询随 feed 刷新 */
  const st = getState(uid);
  const comp = live && st?.compId ? { id: st.compId, name: st.compName ?? "", end: st.compEnd } : null;
  /* 玩家此刻所练级别（2026-11-29 22:15 张老师定「标题旁练习X级中」）：SSR 初帧
     即显示正确级别，轮询随 feed.curLevel 刷新 */
  const initialLevel = live && st ? st.level : null;
  return (
    /* 练习页同款容器：#page.main > .box 深底圆角卡片（.op_root 结构由
       LiveWatch 根节点承担） */
    <main id="page" className="main">
      <div className="box" id="online_play">
        <LiveWatch uid={uid} host={host} initiallyLive={live} metricDists={metricDists} initialComp={comp} initialLevel={initialLevel} following={following} loggedIn={!!session} viewerId={session?.uid} />
      </div>
      {/* 旁观页底部同款在线练习列表（2026-11-29 21:41 张老师定；22:34 定**默认展开**方便切换、
          22:35 定点卡片**本页跳转**不开新标签页）：排除正在被旁观的那位（「还有 n 人」），
          文案「还有 N 人正在练习」。**开合记忆**（2026-11-30 张老师定「练习列表应记忆状态」）：
          storageKey 与练习页分开（张老师选「旁观页独立记忆」）——练习页开局折叠不连带这里；
          无记忆时仍默认展开 */}
      <OnlineWatchBar excludeUid={uid} prefix="还有" suffix="人正在练习" defaultOpen sameTab storageKey="owb_open_w" />
    </main>
  );
}
