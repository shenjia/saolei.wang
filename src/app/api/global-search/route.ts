// 全局快捷搜索 API（2026-11-30 张老师需求）：任意页面按 / 弹出遮罩居中搜索框，
// 可搜玩家、录像、帖子、比赛。前端 GlobalSearch.tsx 防抖 250ms 调用本接口。
// 口径：
// · 输入汉字：同时匹配 玩家（复用排行搜索 searchUsers）/ 帖子标题 / 比赛名 / 术语
// · 输入纯数字：同时匹配 用户ID + 录像ID，匹配用户的搜索结果永远在前
// · 输入带小数点的数字（2026-11-30 张老师需求）：按时间成绩搜录像——与 /video 列表
//   时间搜索同口径（parseVideoTimeWindow 精确毫秒窗 [ms, ms+1)，匹配所有显示相同的
//   成绩）；real_time 有单列索引走窗口扫描，屏蔽盘不进，运气盘照常可见（与 /video
//   时间搜索一致：no_record 过滤只在按成绩排序的路径）
//   （响应顺序固定 玩家→术语→录像→比赛→帖子（2026-11-30 张老师定），前端按序渲染类型徽标）
// · 每条结果带作者身份（中文名/英文名/性别/称号对）供前端渲染：
//   玩家=当前军衔（user_scores.exp_time 实时评定）；录像/帖子=行内 exp_time/ranked
//   快照评定（2026-10-17 快照制；录像另按 promotedExpTime 与本盘高级成绩取优，
//   与录像列表行内军衔同口径）。称号对 {m,c} 由前端 TitleBadge 按观看者体系渲染
// · 玩家复用 searchUsers：封禁账号（status!=0）不出现在推荐里
// · 录像同 /api/video/lookup 口径：status=0（屏蔽）视同不存在——屏蔽录像
//   在列表与详情页均不可见，全局搜索不应成为泄露入口
// · 帖子同论坛列表可见性 status in [0,5]（待审与正常同列展示，2026-10-27 张老师定）
// · 比赛公开页全量可见，按比赛全名命中，回带开始/结束时刻供前端显示状态

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { searchUsers, usersByIds } from "@/lib/queries";
import { parseVideoTimeWindow } from "@/lib/config";
import { promotedExpTime } from "@/lib/assess";
import { dualTitle, getThunderKingThreshold, type TitlePair } from "@/lib/title-system";
import { matchTerms } from "@/lib/ms-terms";

export const dynamic = "force-dynamic";

/** 当前军衔称号对（玩家搜索结果用：user_scores.exp_time 实时评定，status=0 恒在榜） */
function playerTitle(expTime: number, sex: number, kingTh: number): TitlePair {
  return dualTitle(0, expTime, true, sex, kingTh);
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const q = (url.searchParams.get("q") ?? "").trim().slice(0, 12);
  // scope=user：只搜玩家（2026-11-30 二轮 # 键入口）。searchUsers 同时覆盖
  // 纯数字 ID 精确匹配与姓名模糊（封禁账号两路都不出），直接单路复用
  const userOnly = url.searchParams.get("scope") === "user";
  if (!q) return NextResponse.json({ results: [] });

  if (userOnly) {
    // 只搜玩家＝恒「单一类型命中」，pagesize 直接 10（2026-11-30 张老师定）
    const players = await searchUsers(q, 10);
    const kingTh = await getThunderKingThreshold();
    const pScores = players.length
      ? await prisma.userScores.findMany({
          where: { id: { in: players.map((p) => BigInt(p.id)) } },
          select: { id: true, expTime: true },
        })
      : [];
    const pExp = new Map(pScores.map((s) => [Number(s.id), s.expTime ?? 0]));
    return NextResponse.json({
      results: players.map((p) => ({
        type: "player",
        id: p.id,
        name: p.chineseName,
        englishName: p.englishName,
        sex: p.sex,
        title: playerTitle(pExp.get(p.id) ?? 0, p.sex, kingTh),
      })),
    });
  }

  // ---- 纯数字：用户 ID + 录像 ID 精确匹配（玩家永远在前） ----
  if (/^\d+$/.test(q)) {
    const id = BigInt(q);
    const [u, score, rows] = await Promise.all([
      prisma.user.findFirst({
        where: { id, status: 0 }, // 封禁账号不出现（与 searchUsers 同口径）
        select: { id: true, chineseName: true, englishName: true, sex: true },
      }),
      prisma.userScores.findUnique({
        where: { id },
        select: { expTime: true },
      }),
      prisma.$queryRawUnsafe<{
        id: bigint;
        level: string;
        status: number;
        exp_time: bigint;
        ranked: bigint;
        user: bigint;
        chinese_name: string;
        english_name: string;
        sex: number;
        real_time: bigint | null;
        noflag: number | null;
      }[]>(
        `SELECT v.id, v.level, v.status, v.exp_time, v.ranked, v.user,
                u.chinese_name, u.english_name, u.sex,
                vi.real_time, vi.noflag
         FROM video v
         JOIN user u ON u.id = v.user
         LEFT JOIN video_info vi ON vi.id = v.id
         WHERE v.id = ? LIMIT 1`,
        id
      ),
    ]);
    const kingTh = await getThunderKingThreshold();

    const results: unknown[] = [];
    if (u) {
      results.push({
        type: "player",
        id: Number(u.id),
        name: u.chineseName,
        englishName: u.englishName,
        sex: u.sex,
        title: playerTitle(score?.expTime ?? 0, u.sex, kingTh),
      });
    }
    const v = rows[0];
    if (v && v.status !== 0) {
      // 军衔按录像行内快照评定（上传时刻），高级盘且本盘更优时取本盘成绩（promotedExpTime，
      // 与录像列表行内军衔 2026-10-28 口径一致）
      results.push({
        type: "video",
        id: Number(v.id),
        level: v.level,
        realTime: v.real_time != null ? Number(v.real_time) : null,
        nf: v.noflag === 1,
        uid: Number(v.user),
        uname: v.chinese_name,
        usex: v.sex,
        title: dualTitle(
          Number(v.user),
          promotedExpTime(Number(v.exp_time), v.level, v.real_time != null ? Number(v.real_time) : 0),
          v.ranked === BigInt(1),
          v.sex,
          kingTh
        ),
      });
    }
    return NextResponse.json({ results });
  }

  // ---- 带小数点的数字：按时间成绩搜录像（2026-11-30 张老师需求）----
  // 口径与 /video 列表时间搜索同源：parseVideoTimeWindow 秒输入 → 精确毫秒窗 [ms, ms+1)
  // （2026-11-05 全站时间成绩 3 位小数精确显示，显示相同 ⇔ 毫秒相同）；status<>0 屏蔽
  // 不进；排序按站内默认「上传时间倒序」(create_time, id)；real_time 有单列索引，
  // 窗口过滤走索引扫描。单一类型命中 → 展示 10 条（pagesize 口径与上同）
  if (/^\d{1,3}\.\d{1,3}$/.test(q)) {
    const win = parseVideoTimeWindow(q);
    if (win) {
      const rows = await prisma.$queryRawUnsafe<
        {
          id: bigint;
          level: string;
          status: number;
          exp_time: bigint;
          ranked: bigint;
          user: bigint;
          chinese_name: string;
          english_name: string;
          sex: number;
          real_time: bigint | null;
          noflag: number | null;
        }[]
      >(
        `SELECT v.id, v.level, v.status, v.exp_time, v.ranked, v.user,
                u.chinese_name, u.english_name, u.sex,
                vi.real_time, vi.noflag
         FROM video v
         JOIN user u ON u.id = v.user
         JOIN video_info vi ON vi.id = v.id AND vi.real_time >= ? AND vi.real_time < ?
         WHERE v.status <> 0
         ORDER BY v.create_time DESC, v.id DESC
         LIMIT 10`,
        win[0],
        win[1]
      );
      const kingTh = await getThunderKingThreshold();
      return NextResponse.json({
        results: rows.map((v) => ({
          type: "video",
          id: Number(v.id),
          level: v.level,
          realTime: v.real_time != null ? Number(v.real_time) : null,
          nf: v.noflag === 1,
          uid: Number(v.user),
          uname: v.chinese_name,
          usex: v.sex,
          // 军衔按录像行内快照评定（与录像 ID 搜索分支同口径，见上）
          title: dualTitle(
            Number(v.user),
            promotedExpTime(Number(v.exp_time), v.level, v.real_time != null ? Number(v.real_time) : 0),
            v.ranked === BigInt(1),
            v.sex,
            kingTh
          ),
        })),
      });
    }
  }

  // ---- 汉字：玩家 / 帖子标题 / 比赛名 三路并行（各取 10，仅一类命中时全量展示） ----
  const [players, posts, tours] = await Promise.all([
    searchUsers(q, 10),
    prisma.bbsPost.findMany({
      where: { status: { in: [0, 5] }, title: { contains: q } },
      select: { id: true, title: true, user: true, expTime: true, ranked: true },
      orderBy: { id: "desc" },
      take: 10,
    }),
    prisma.tournament.findMany({
      where: { name: { contains: q } },
      select: { id: true, name: true, startTime: true, endTime: true },
      orderBy: { startTime: "desc" },
      take: 10,
    }),
  ]);
  // pagesize：只有一种类型命中 → 该类展示 10 条；多类命中 → 各 5 条（2026-11-30 张老师定）
  // 术语匹配（2026-11-30 张老师需求：搜索增加「术语」，直接给出定义；本地落盘词表
  // src/lib/ms-terms.ts，抓自 /page/help/word + bbs/227 + openms.top + gitee 术语文章）
  const terms = matchTerms(q, 10);
  const onlyOne = [players.length, posts.length, tours.length, terms.length].filter((n) => n > 0).length === 1;
  const cap = onlyOne ? 10 : 5;
  const pPage = players.slice(0, cap);
  const postPage = onlyOne ? posts : posts.slice(0, cap);
  const tourPage = onlyOne ? tours : tours.slice(0, cap);
  const termPage = onlyOne ? terms : terms.slice(0, cap);
  const kingTh = await getThunderKingThreshold();

  // 玩家军衔：searchUsers 已过滤 status=0（恒在榜），补 user_scores 当前高级成绩
  const pIds = pPage.map((p) => p.id);
  const pScores = pIds.length
    ? await prisma.userScores.findMany({
        where: { id: { in: pIds.map(BigInt) } },
        select: { id: true, expTime: true },
      })
    : [];
  const pExp = new Map(pScores.map((s) => [Number(s.id), s.expTime ?? 0]));

  // 帖子作者身份：快照制称号按帖行内 exp_time/ranked 评定（与 BBS 楼层同源）
  const authorIds = [...new Set(postPage.map((p) => Number(p.user)))];
  const authors = await usersByIds(authorIds);

  return NextResponse.json({
    results: [
      ...pPage.map((p) => ({
        type: "player",
        id: p.id,
        name: p.chineseName,
        englishName: p.englishName,
        sex: p.sex,
        title: playerTitle(pExp.get(p.id) ?? 0, p.sex, kingTh),
      })),
      // 排序优先级：玩家 > 术语 > 录像 > 比赛 > 帖子（2026-11-30 张老师定；
      // 录像仅在纯数字分支出现，汉字分支实际顺序为 玩家→术语→比赛→帖子）
      ...termPage.map((t) => ({
        type: "term",
        name: t.name,
        def: t.def,
      })),
      ...tourPage.map((t) => ({
        type: "tour",
        id: Number(t.id),
        name: t.name,
        start: Number(t.startTime),
        end: Number(t.endTime),
      })),
      ...postPage.map((p) => {
        const a = authors.get(Number(p.user));
        return {
          type: "post",
          id: Number(p.id),
          title: p.title,
          uid: a?.id ?? Number(p.user),
          uname: a?.chineseName ?? "?",
          usex: a?.sex ?? 1,
          // atitle=作者称号对（帖行内快照评定；帖自身标题字段名为 title，避免撞名）
          atitle: dualTitle(
            a?.id ?? Number(p.user),
            Number(p.expTime),
            p.ranked === BigInt(1),
            a?.sex ?? 1,
            kingTh
          ),
        };
      }),
    ],
  });
}
