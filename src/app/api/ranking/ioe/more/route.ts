// IOE 榜「加载更多」增量接口（2026-12-11 张老师需求：IOE 榜排在 STNB 榜后，
// 展示形态参考 STNB 榜——对齐 /api/ranking/stnb/more 模式）：
// GET /api/ranking/ioe/more?by=total|beg|int|exp&page=N[&size=M][&nf=1] → { rows, total, pageSize }
// 军衔在服务端预算随 JSON 返回，客户端直接渲染、零额外请求。
// size（递增批量）：本批行数，skip 恒按 20/页锚点；不传=一页 20。

import { NextResponse } from "next/server";
import { getIoeRanking } from "@/lib/queries";
import { parseBvRankingBy } from "@/lib/config";
import { title as assessTitle } from "@/lib/assess";
import { dualTitles, getThunderKingThreshold } from "@/lib/title-system";

export async function GET(req: Request) {
  const p = new URL(req.url).searchParams;
  const by = parseBvRankingBy(p.get("by") ?? "");
  const nf = p.get("nf") === "1";
  const page = Math.max(1, parseInt(p.get("page") ?? "1", 10) || 1);
  const sizeRaw = parseInt(p.get("size") ?? "", 10);
  const size = Math.min(Math.max(sizeRaw || 20, 20), 100);

  // 降级（同 bv/stnb more）：全量聚合失败时返回 503 而非 500，客户端对 !res.ok 已有处理
  let data;
  try {
    data = await getIoeRanking(by, page, sizeRaw ? size : undefined, nf);
  } catch (e) {
    console.error("[api/ranking/ioe/more] IOE 榜数据获取失败", e);
    return NextResponse.json({ error: "ioe_unavailable" }, { status: 503 });
  }
  const { rows, total, pageSize, den, totalDen } = data;
  // 军衔 SUB 制按高级时间评定（与成绩榜同口径）；2026-11-06 总司令=动态阈值档
  const kingTh = await getThunderKingThreshold();
  const pairs = await dualTitles(rows.map((u) => ({ userId: u.id, expTime: u.expTime, ranked: true, sex: u.sex })));
  const titled = rows.map((u, i) => ({
    ...u,
    title: assessTitle(u.expTime, kingTh),
    classic: pairs[i]?.c ?? null,
  }));

  return NextResponse.json({ rows: titled, total, pageSize, den, totalDen });
}
