// 公开 API · 录像元数据增量同步（2026-10-24，由 partner/v1/videos 更名迁移）
// GET /api/public/v1/video_list?cursor=<录像id>&since=<Unix秒>&level=<beg|int|exp>&player_id=<玩家id>&size=200
// 鉴权：X-Api-Key（lib/partner.ts），限速按 key 各自配置（默认 60 次/分，0=不限）。
//
// 同步语义（增量）：
//  - 首次全量：不传 cursor，从 id=1 起按 id 升序拉完（循环到 hasMore=false）
//  - 增量：上次响应的 nextCursor 继续拉；也可用 since=<上传时间秒> 跳到近段
//    （since 与 cursor 同时给时以 cursor 为准）
//  - 返回全部审核状态（0=屏蔽 / 10=待审 / 20=通过），可用 player_id 限定玩家
//  - 文件本体不给（合作方需要回放请引导用户来本站；这也正是数据同步的商业意义）
//
// 3bvs 字段已按站内口径（ROUND(board_3bv×1e6/real_time)，运气盘记负值）算好直接给，
// 消费方无需自行换算。
//
// 来源过滤（2026-11-07 防同步递归）：video.from_site=来源 api_key.id（NULL=站内原生）。
// 外站同步落库的录像 id 恒大于合作方轮询游标，若不过滤会被对方按增量抓回形成递归
// （对方把抓到的录像存回自己站 → 又因绑定关系被同步回本站）。故对每个调用方过滤掉
// 「自家 key 来源」的录像：开源扫雷网永远看不到经开源扫雷网进来的录像，其余合作方来源不受影响。

import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { requirePartnerEx, unauthorized, rateLimited, partnerRateLimit } from "@/lib/partner";
import { MIN_3BV_FOR_3BVS, VIDEO_LEVELS, type VideoLevel } from "@/lib/config";
import { prisma } from "@/lib/db";
import { usersByIds } from "@/lib/queries";

export async function GET(req: Request) {
  const partner = await requirePartnerEx(req);
  if (!partner) return unauthorized();
  if (!partnerRateLimit(partner, "pub-video-list")) return rateLimited(partner.ratePerMin);

  const p = new URL(req.url).searchParams;
  const cursor = Math.max(0, parseInt(p.get("cursor") ?? "0", 10) || 0);
  const since = Math.max(0, parseInt(p.get("since") ?? "0", 10) || 0);
  const lv = p.get("level") ?? "";
  const level = (VIDEO_LEVELS as readonly string[]).includes(lv) ? (lv as VideoLevel) : undefined;
  const size = Math.min(Math.max(parseInt(p.get("size") ?? "200", 10) || 200, 1), 1000);
  const playerIdRaw = p.get("player_id");
  const playerId = playerIdRaw === null ? null : Number(playerIdRaw);
  if (playerIdRaw !== null && (!/^\d+$/.test(playerIdRaw) || !Number.isSafeInteger(playerId) || playerId === null || playerId < 1)) {
    return NextResponse.json(
      { error: "bad_request", message: "player_id 需为大于 0 的整数" },
      { status: 400 }
    );
  }

  // create_time 为 Unix 秒；cursor 优先，since 作为无 cursor 时的起点过滤
  // 2026-10-27 迁移到 $queryRaw 标签模板：条件用 Prisma.sql 片段拼，值全部走 ? 占位符，
  // 连 level 也不再进 SQL 串（原先是白名单 + assertVideoLevel 双保险，现在结构上就拼不进去）
  const conds: Prisma.Sql[] = [];
  if (cursor > 0) conds.push(Prisma.sql`v.id > ${cursor}`);
  if (cursor === 0 && since > 0) conds.push(Prisma.sql`v.create_time >= ${since}`);
  if (level) conds.push(Prisma.sql`v.level = ${level}`);
  if (playerId !== null) conds.push(Prisma.sql`v.user = ${playerId}`);
  // 防同步递归（2026-11-07）：过滤掉调用方自家 key 来源的录像（NULL=站内原生，不过滤；
  // env 草案 key keyId=0 不会命中任何 from_site 值，天然不滤）
  if (partner.keyId > 0) {
    conds.push(Prisma.sql`(v.from_site IS NULL OR v.from_site <> ${BigInt(partner.keyId)})`);
  }
  const where = conds.length ? Prisma.sql`WHERE ${Prisma.join(conds, " AND ")}` : Prisma.empty;

  const rows = await prisma.$queryRaw<{
    id: bigint; level: string; user: bigint; hash: string; hash2: string | null; status: number;
    create_time: bigint; review_time: bigint | null;
    real_time: number; board_3bv: number; noflag: number; no_record: number;
    software: string; version: string;
  }[]>`
    SELECT v.id, v.level, v.user, v.hash, v.hash2, v.status, v.create_time, v.review_time,
           vi.real_time, vi.board_3bv, vi.noflag, vi.no_record, vi.software, vi.version
    FROM video v JOIN video_info vi ON vi.id = v.id
    ${where}
    ORDER BY v.id ASC LIMIT ${size}`;

  const authors = await usersByIds(rows.map((r) => Number(r.user)));

  const items = rows.map((r) => {
    const brief = authors.get(Number(r.user));
    const bv = Number(r.board_3bv);
    const rt = Number(r.real_time);
    // 运气盘（no_record=1，2026-11-02）与 3BV 低于 MIN_3BV_FOR_3BVS 同口径记负值，
    // 消费方按负值识别「成绩不被承认」
    const sign =
      rt > 0 && Number(r.no_record) === 0 && bv >= MIN_3BV_FOR_3BVS[r.level as VideoLevel] ? 1 : -1;
    return {
      id: Number(r.id),
      level: r.level,
      userId: Number(r.user),
      userName: brief?.chineseName ?? "?",
      hash: r.hash,
      // 第二指纹（2026-12-03）：文件 sha256 hex 的末 96 位；存量回填前的旧行可能为 null
      hash2: r.hash2,
      status: Number(r.status),
      uploadTime: Number(r.create_time),
      reviewTime: r.review_time ? Number(r.review_time) : 0,
      realTime: rt,
      board3bv: bv,
      "3bvs": rt > 0 ? sign * Math.round((bv * 1000000) / rt) : 0,
      nf: Number(r.noflag) === 1,
      // 运气盘（2026-11-02 张老师定）：上传时低于级别 3BV 下限（初 2/中 30/高 100），
      // 允许上传但所有成绩不被站内承认（3bvs 记负值同口径），不入排行/纪录
      noRecord: Number(r.no_record) === 1,
      software: r.software,
      version: r.version,
    };
  });

  const hasMore = rows.length === size;

  return NextResponse.json({
    cursor,
    nextCursor: hasMore ? Number(rows[rows.length - 1].id) : null,
    hasMore,
    size,
    generatedAt: Math.floor(Date.now() / 1000),
    items,
  });
}
