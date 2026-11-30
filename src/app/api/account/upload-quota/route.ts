// 首页「传录像」按钮 hover 气泡「你还可以上传 X 个录像」（2026-11-30 张老师要求）：
// 返回当前登录玩家的每周上传剩余额度。口径与上传录像页「您现在还能上传 N 个录像」
// **完全同源**（video/upload/page.tsx 同三条调用）：weeklyUploadLimit(sumDonateCents) −
// countWeeklyUploads——每周 100 盘 + 赞助每 1 元 +20、2000 封顶；排名局/参赛录像不占额度
// （countWeeklyUploads 已排除）；低信任组 24h≤5 闸不在此体现（张老师 2026-11-30 定：
// 气泡只显示周剩余额度，日闸由上传时拦截）。
// 调用方：首页侧栏「传录像」气泡（登录态才渲染该按钮），hover 时拉一次、不轮询。

import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { countWeeklyUploads, sumDonateCents, weeklyUploadLimit } from "@/core/src/lib/anticheat";

export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "请先登录" }, { status: 401 });
  const [limit, used] = await Promise.all([
    sumDonateCents(session.uid).then(weeklyUploadLimit),
    countWeeklyUploads(session.uid),
  ]);
  return NextResponse.json(
    { ok: true, remaining: Math.max(0, limit - used) },
    { headers: { "Cache-Control": "no-store" } },
  );
}
