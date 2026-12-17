// 导航「练习」绿字的人数数据源（2026-11-30 张老师需求，口径 10:13 三定）：
// **「只要全站有 ≥1 人在练习（不论是谁、不论是否可旁观），所有已登录用户的导航『练习』
// 变绿」**；没人练习回灰。游客走 nginx 整页缓存、不装指示器，所以本接口虽然公开可访问，
// 实际只有登录态页面会轮询。
// 只返回全站当前正在练习的玩家人数（不论 allow、不排除任何人）——顶栏指示器只需要
// 「有没有人」，不需要名单，所以不查库、不解析军衔/头像，直接复用 livePracticers()
// 的 3s 缓存（与通知 / 练习页名单同源同一份扫盘结果，零新增 IO）。
// 挂载范围＝登录态打开的每个标签页，10s 一拍——保持零查库是本接口的硬约束。
// 上线开关与其他 /api/watch/* 一致：服务器 .env 设 LIVE_ENABLED=0 即关闭。

import { NextResponse } from "next/server";
import { livePracticers } from "@/lib/live-rep";

export const dynamic = "force-dynamic";

export async function GET() {
  if (process.env.LIVE_ENABLED === "0") {
    return NextResponse.json({ error: "Not Found" }, { status: 404 });
  }
  return NextResponse.json(
    { ok: true, count: (await livePracticers()).length },
    { headers: { "Cache-Control": "no-store" } },
  );
}
