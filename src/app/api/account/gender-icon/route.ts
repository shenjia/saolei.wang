// 性别显示偏好写入（2026-12-12 张老师需求，观看者维度——军衔/称号体系同机制）：
// POST { icon: boolean } —— 写观看者自己的 user.gender_icon（默认 true=全站性别用
// ♂/♀ 图标；false=全站性别换 GG / MM 文字下标（sprite 原色 蓝/红），语言同录像 NF 小标）
// 响应 { ok: true, icon }；未登录 401

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getSession } from "@/lib/auth";

export async function POST(req: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "请先登录" }, { status: 401 });

  let body: { icon?: boolean };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "请求格式错误" }, { status: 400 });
  }
  if (typeof body.icon !== "boolean") {
    return NextResponse.json({ error: "参数错误" }, { status: 400 });
  }
  const now = BigInt(Math.floor(Date.now() / 1000));
  await prisma.user.update({
    where: { id: BigInt(session.uid) },
    data: { genderIcon: body.icon, updateTime: now },
  });
  return NextResponse.json({ ok: true, icon: body.icon });
}
