// 后台「按 UID 查询最近对局」接口（2026-12-04 张老师定）：聚合各权威进程的
// 落盘快照 meta（胜局 30 天 / 败局 7 天），查库补玩家名。管理员专用。
// 权威进程 /games 是同步扫目录（败局桶万级文件/日），本接口加 15s 内存缓存——
// 后台列表可能连点/刷新，不让每次都打到各节点。

import { NextRequest, NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/admin/guard";
import { prisma } from "@/lib/db";
import { listRankedGames } from "@/lib/admin/ranked-games";

export const dynamic = "force-dynamic";

interface CacheEntry { at: number; body: unknown }
const cacheG = globalThis as typeof globalThis & { __adminRankedGamesCache?: Map<number, CacheEntry> };
const cache: Map<number, CacheEntry> = cacheG.__adminRankedGamesCache ?? (cacheG.__adminRankedGamesCache = new Map());
const CACHE_MS = 15_000;

export async function GET(req: NextRequest) {
  const guard = await requireAdminApi();
  if ("error" in guard) return guard.error;

  const url = new URL(req.url);
  const uid = Number(url.searchParams.get("uid"));
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit")) || 50));
  if (!Number.isInteger(uid) || uid <= 0) {
    return NextResponse.json({ error: "UID 非法" }, { status: 400 });
  }

  const hit = cache.get(uid);
  let body: unknown;
  if (hit && Date.now() - hit.at < CACHE_MS && (hit.body as { limit: number }).limit >= limit) {
    body = hit.body;
  } else {
    const [res, user] = await Promise.all([
      listRankedGames(uid, limit),
      prisma.user.findUnique({
        where: { id: BigInt(uid) },
        select: { id: true, chineseName: true, englishName: true, status: true },
      }).catch(() => null),
    ]);
    body = {
      uid,
      player: user ? { id: Number(user.id), name: user.chineseName || user.englishName, status: user.status } : null,
      ...res,
      limit,
    };
    while (cache.size >= 100) {
      const first = cache.keys().next().value;
      if (first === undefined) break;
      cache.delete(first);
    }
    cache.set(uid, { at: Date.now(), body });
  }

  return NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
}
