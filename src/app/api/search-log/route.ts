// 全局搜索落盘 API（2026-12-01 张老师需求）：GlobalSearch 每次搜索收敛为一行
// search_log，后台仪表盘「今日搜索」KPI + /admin/search 搜索统计页的数据源。
// 口径（与 schema.prisma SearchLog 头注一致）：
// · 一行 = 一次「搜索动作」。前端 settle 防抖（输入停止 1.5s）后 POST 落行——
//   连续输入「173」只落 173，中间态 1/17 等不到 settle 不落
// · 两种调用形态：
//   ① { q, scope }        → 插入新行（settle 落行 / 关浮窗 flush / 跳转但未 settle 过）
//   ② { id, target }      → 给已有行回填跳转目标（点击结果行跳转时）
// · 鉴权：全局搜索登录闸（未登录根本打不开搜索），session 必须有；id 回填
//   校验行属于本人，防改包乱写别人的行
// · q 截 12 字符与 /api/global-search 同口径；target 只收站内路径（必须以 / 开头，
//   截 128，防外链/脚本串入库）

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getSession } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  let body: { q?: unknown; scope?: unknown; id?: unknown; target?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "bad request" }, { status: 400 });
  }

  const now = Math.floor(Date.now() / 1000);

  // 形态②：给已有行回填跳转目标
  const id = Number(body.id);
  if (id > 0) {
    const target = typeof body.target === "string" && body.target.startsWith("/") ? body.target.slice(0, 128) : null;
    // 只允许改自己的行（updated=0 说明行不存在或不属于本人，静默吞掉即可——埋点不该打扰用户）
    await prisma.searchLog.updateMany({
      where: { id: BigInt(id), userId: BigInt(session.uid) },
      data: { target },
    });
    return NextResponse.json({ ok: true });
  }

  // 形态①：插入新行
  const q = typeof body.q === "string" ? body.q.trim().slice(0, 12) : "";
  if (!q) return NextResponse.json({ error: "empty" }, { status: 400 });
  const scope = body.scope === "user" ? "user" : "all";

  const row = await prisma.searchLog.create({
    data: {
      userId: BigInt(session.uid),
      keyword: q,
      scope,
      createTime: now,
    },
    select: { id: true },
  });
  return NextResponse.json({ id: Number(row.id) });
}
