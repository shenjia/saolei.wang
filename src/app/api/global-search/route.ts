// 全局快捷搜索 API（2026-11-30 张老师需求）：任意页面按 / 弹出遮罩居中搜索框，
// 可搜玩家、录像、帖子、比赛。前端 GlobalSearch.tsx 防抖 250ms 调用本接口。
// 口径：
// · 输入汉字：同时匹配 玩家（复用排行搜索 searchUsers）/ 帖子标题 / 比赛名
// · 输入纯数字：同时匹配 用户ID + 录像ID，匹配用户的搜索结果永远在前
//   （响应顺序固定 玩家→录像→帖子→比赛，前端按序渲染类型徽标）
// · 玩家复用 searchUsers：封禁账号（status!=0）不出现在推荐里
// · 录像同 /api/video/lookup 口径：status=0（屏蔽）视同不存在——屏蔽录像
//   在列表与详情页均不可见，全局搜索不应成为泄露入口
// · 帖子同论坛列表可见性 status in [0,5]（待审与正常同列展示，2026-10-27 张老师定）
// · 比赛公开页全量可见，按比赛全名命中，回带开始/结束时刻供前端显示状态

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { searchUsers } from "@/lib/queries";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const q = (new URL(req.url).searchParams.get("q") ?? "").trim().slice(0, 12);
  if (!q) return NextResponse.json({ results: [] });

  // ---- 纯数字：用户 ID + 录像 ID 精确匹配（玩家永远在前） ----
  if (/^\d+$/.test(q)) {
    const id = BigInt(q);
    const [u, rows] = await Promise.all([
      prisma.user.findFirst({
        where: { id, status: 0 }, // 封禁账号不出现（与 searchUsers 同口径）
        select: { id: true, chineseName: true, englishName: true },
      }),
      prisma.$queryRawUnsafe<{
        id: bigint;
        level: string;
        status: number;
        chinese_name: string;
        real_time: bigint | null;
      }[]>(
        `SELECT v.id, v.level, v.status, u.chinese_name, vi.real_time
         FROM video v
         JOIN user u ON u.id = v.user
         LEFT JOIN video_info vi ON vi.id = v.id
         WHERE v.id = ? LIMIT 1`,
        id
      ),
    ]);

    const results: unknown[] = [];
    if (u) {
      results.push({
        type: "player",
        id: Number(u.id),
        name: u.chineseName,
        englishName: u.englishName,
      });
    }
    const v = rows[0];
    if (v && v.status !== 0) {
      results.push({
        type: "video",
        id: Number(v.id),
        name: v.chinese_name,
        level: v.level,
        realTime: v.real_time != null ? Number(v.real_time) : null,
      });
    }
    return NextResponse.json({ results });
  }

  // ---- 汉字：玩家 / 帖子标题 / 比赛名 三路并行 ----
  const [players, posts, tours] = await Promise.all([
    searchUsers(q, 5),
    prisma.bbsPost.findMany({
      where: { status: { in: [0, 5] }, title: { contains: q } },
      select: { id: true, title: true },
      orderBy: { id: "desc" },
      take: 5,
    }),
    prisma.tournament.findMany({
      where: { name: { contains: q } },
      select: { id: true, name: true, startTime: true, endTime: true },
      orderBy: { startTime: "desc" },
      take: 5,
    }),
  ]);

  return NextResponse.json({
    results: [
      ...players.map((p) => ({
        type: "player",
        id: p.id,
        name: p.chineseName,
        englishName: p.englishName,
      })),
      ...posts.map((p) => ({
        type: "post",
        id: Number(p.id),
        title: p.title,
      })),
      ...tours.map((t) => ({
        type: "tour",
        id: Number(t.id),
        name: t.name,
        start: Number(t.startTime),
        end: Number(t.endTime),
      })),
    ],
  });
}
