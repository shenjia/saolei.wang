// 正在旁观自己（2026-12-12 张老师需求，客户端 API「watch/list」；
// 2026-12-13 由 /api/watchers 改名归入 /api/watch/* 家族）：
// 返回当前正在旁观自己的用户数量与名单，名单行格式「中文名(军衔)」，
// 平行数组 minutes（已旁观分钟数）与 colors（军衔标准色 #rrggbb，
// 2026-12-13 增，供桌面插件浮层按站内口径渲染军衔彩字）。
// 数据源与心跳响应 viewerList 完全同源（lib/live-rep activeViewersWithNames：
// 观众 15s 内拉过旁观 feed 判活 + 姓名军衔 5min 缓存），不另造口径。
// 只读自己的旁观者：无需粉丝闸（看别人观众名单才走 /api/watch/viewers 的闸）。
// 闸口：LIVE_ENABLED 紧急开关（与 /api/watch/* 一致）→ 登录。
// 鉴权（2026-12-13 扩展）：Authorization: Bearer <90 天用户 token>
// （/connect 授权页签发，元扫雷插件链路）优先；无 Bearer 头回落 cookie
// session（网页端不变，两条链路互不影响）。

import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { requireUserToken } from "@/lib/usertoken";
import { activeViewersWithNames } from "@/lib/live-rep";
import { TITLE_COLORS } from "@/lib/config";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function liveEnabled(): boolean {
  return process.env.LIVE_ENABLED !== "0";
}

export async function GET(req: Request) {
  if (!liveEnabled()) return NextResponse.json({ error: "Not Found" }, { status: 404 });
  // Bearer 优先（桌面客户端），回落 cookie session（网页端）
  const bearer = await requireUserToken(req);
  const session = bearer ? { uid: bearer.uid } : await getSession();
  if (!session) return NextResponse.json({ error: "请先登录" }, { status: 401 });
  const rows = await activeViewersWithNames(session.uid);
  const kept = rows.filter((r) => r.name); // 查不到名的 uid（已注销）整行剔除
  // 名单行「中文名(军衔)」+ 平行数组 minutes（已旁观分钟数，本轮连续口径——
  // 与行序严格对齐；张老师 12-12 定）。军衔括号为半角，如需全角改此一行。
  const watchers = kept.map((r) => `${r.name}(${r.title})`);
  const minutes = kept.map((r) => r.min);
  // 军衔标准色（2026-12-13 张老师需求「军衔按网站标准颜色渲染」，桌面插件
  // 浮层气泡用）：与 /api/watch/viewers 的 titleColor 同源同公式——
  // TITLE_COLORS[军衔] ?? 士兵灰。平行数组与行序严格对齐；未知军衔/预备役
  // 回落口径同 watch/viewers（#939387），旧客户端忽略该字段不受影响。
  const colors = kept.map((r) => TITLE_COLORS[r.title] ?? "#939387");
  return NextResponse.json({ ok: true, count: watchers.length, watchers, minutes, colors });
}
