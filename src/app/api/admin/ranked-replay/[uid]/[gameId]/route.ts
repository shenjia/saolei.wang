// 后台对局回看 EVF 下发（2026-12-04 张老师定）：按 gameId 取权威进程全量快照，
// 转 EVF 交给站内回放引擎播放（胜败两态都可回看；败局红雷由引擎按权威 board 揭示）。
// ⚠️ 快照含完整雷位与事件流——仅管理员、仅经本路由、no-store，绝不落 public/CDN。
// 路径参数而非查询串：VideoReplayProvider 的 flop 兜底播放器按 URL 末段猜格式，
// 带查询串会解析失败；本站权威快照导出恒为 EVF、站内解析器确定可读，设计上不落 flop，
// 纯路径形式让兜底即便触发也不会因查询串坏掉。
// EVF 口径与旁观页 snapshotToEvf 一致：won 恒按未完成局导出（观看用途，
// 绝不入 video 表、不参与排行）；真实胜负由列表接口的 meta 展示。
//
// 2026-12-07 非排行练习局（客户端自报录像，lib/practice-rep）：gameId 以 "p-" 开头
// 的直接回落盘的 EVF 原字节（不重导出——保留客户端上报原样，备查要看的就是原件）。

import { NextRequest, NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/admin/guard";
import { prisma } from "@/lib/db";
import { fetchAuthoritySnapshot, snapshotToAdminEvf } from "@/lib/admin/ranked-games";
import { readPracticeRepEvf } from "@/lib/practice-rep";

export const dynamic = "force-dynamic";

const GAME_ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export async function GET(req: NextRequest, ctx: { params: Promise<{ uid: string; gameId: string }> }) {
  const guard = await requireAdminApi();
  if ("error" in guard) return guard.error;

  const { uid: uidRaw, gameId } = await ctx.params;
  const uid = Number(uidRaw);
  if (!/^\d{1,12}$/.test(uidRaw) || !Number.isInteger(uid) || uid <= 0 || !GAME_ID_RE.test(gameId) || gameId.length < 8 || gameId.length > 80) {
    return NextResponse.json({ error: "参数非法" }, { status: 400 });
  }

  if (gameId.startsWith("p-")) {
    const rep = readPracticeRepEvf(uid, gameId);
    if (!rep) {
      return NextResponse.json({ error: "练习局录像不存在或已过期（保留 7 天）" }, { status: 404 });
    }
    return new NextResponse(Buffer.from(rep.evf), {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `inline; filename="${gameId}.evf"`,
        "Cache-Control": "no-store",
      },
    });
  }

  const snap = await fetchAuthoritySnapshot(uid, gameId);
  if (!snap) {
    return NextResponse.json({ error: "对局不存在或快照已过期（败局保留 7 天、胜局 30 天）" }, { status: 404 });
  }

  let label = `#${uid}`;
  try {
    const u = await prisma.user.findUnique({ where: { id: BigInt(uid) }, select: { chineseName: true } });
    if (u?.chineseName) label = `#${uid} ${u.chineseName}`;
  } catch { /* 名字查不到按纯 uid 导出 */ }

  let evf: Uint8Array;
  try {
    evf = snapshotToAdminEvf(snap, label);
  } catch (e) {
    console.error(`[admin-replay] EVF 导出失败 gameId=${gameId}`, e);
    return NextResponse.json({ error: "录像生成失败" }, { status: 500 });
  }

  return new NextResponse(Buffer.from(evf), {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `inline; filename="${gameId}.evf"`,
      "Cache-Control": "no-store",
    },
  });
}
