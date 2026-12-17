// 首页全板块重算水位（2026-12-17 张老师需求）：
// 审核收口 refreshHomeNewsCache 改「先算后换」——SWR 标脏（条目不废弃、访客零阻塞）
// + 后台串行重算全部板块访客键 + 原子落盘换新。后台重算耗时数秒~十几秒，首页一键过
// （ReviewEntry）在批量过审完成后轮询本接口，done ≥ 服务端回传的 homeRefreshSeq
// 才 router.refresh——保证刷新拿到的全部板块都是新值（见 homenews-refresh.ts 文件头）。
//
// 权限与 /api/admin/pending-count 同闸（requireAdminApi，manager 及以上）；
// 水位是进程内存数（globalThis），仅供管理员客户端轮询，禁止任何中间层缓存。

import { NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/admin/guard";
import { getHomeRecomputeStatus } from "@/lib/homenews-refresh";

export const dynamic = "force-dynamic";

export async function GET() {
  const guard = await requireAdminApi();
  if ("error" in guard) return guard.error;
  return NextResponse.json(getHomeRecomputeStatus(), {
    headers: { "Cache-Control": "no-store, max-age=0" },
  });
}
