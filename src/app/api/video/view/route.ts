// 录像浏览计数上报（2026-12-18 张老师定：点击计数从详情页渲染路径剥离到客户端 API）
// 服务端保留 uniqueVideoAction 全部语义（相邻同 IP 的重复浏览只计一次）；
// 不带 JS 的爬虫天然不计。body: { videoId: number }
import { NextRequest, NextResponse } from "next/server";
import { uniqueVideoAction } from "@/lib/stat";
import { getClientIp } from "@/lib/visitor";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
  const videoId = Number(body.videoId);
  if (!Number.isInteger(videoId) || videoId <= 0 || videoId > 4_000_000) {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
  const ip = getClientIp(req);
  if (!ip) return NextResponse.json({ ok: false }, { status: 400 });
  // 相邻同 IP 去重在 uniqueVideoAction 内；失败静默不重试
  await uniqueVideoAction(videoId, "click", ip);
  return NextResponse.json({ ok: true });
}
