// 公开 API · 纪录预检（2026-12-13 张老师需求建，元扫雷 APP）
// POST /api/public/v1/record_check
//
// 用途：客户端每局结束先问雷网「这局算不算纪录」，再按本地开关决定是否
// 上传——判定以雷网库为准，客户端不再维护本地纪录（本地库在换电脑 /
// 网页上传后会漂移，此前已实证误报过「BV13 首次完成」）。
//
// 鉴权（与 /api/public/v1/upload 双闸一致）：
//   ① X-Api-Key：合作方 key（scope=upload——预检是上传链路的前置探测，
//      不另设 scope；按 key 限速，独立 record_check 维度不挤占 upload 配额）。
//   ② Authorization: Bearer <token>：/connect 授权页签发的 90 天用户 token
//      （lib/usertoken.ts 校验，身份从此推导，不收客户端自报 userId）。
//
// 请求 JSON：{ level: "beg"|"int"|"exp", bv: 正整数, timeMs: 正整数 }
// 响应 JSON：{ ok, noRecord, firstBv, pbBv, pbPrev, prevBest }
//   · noRecord=1：低于级别 3BV 下限（初2/中30/高100）运气盘，不入纪录体系
//   · firstBv=1：本玩家首次完成该 BV（同 user+level+board_3bv 无 status<>BANNED 录像）
//   · pbBv=1：同池已有且本盘 timeMs 严格更快（破本BV个人最好成绩）
//   · pbPrev：被打破的旧纪录（毫秒；pbBv=1 时有效，与上传响应字段对齐）
//   · prevBest：该 BV 现最快成绩（毫秒；无历史为 0）——客户端弹窗展示原纪录用
//
// 判定 SQL 与 /api/video/upload 事务内本BV标记完全同源（first_bv/pb_bv
// 口径一致：status<>BANNED、不钳下限、不跳运气盘），只读不落库（不建
// video 行、不占每周额度、不计上传限额）。同一局随后的真实上传仍由上传
// 链路独立判定——预检只决定「要不要传」，上传响应里的判定才是权威展示
// （预检与上传之间有并发窗口，以最终落库结果为准）。
//
// 数学口径：同 BV 桶内 Time / 3BV/s / STNB 三维度同源单调
// （3BV/s = bv/t、STNB = C·bv/t^1.7，t 更快 ⇔ 三维度全破）——服务端只判
// Time 一个，客户端 Time/3BVs/STNB 三个纪录维度共用本判定。

import { NextResponse } from "next/server";
import {
  requirePartnerEx,
  unauthorized,
  rateLimited,
  partnerRateLimit,
  partnerScopeAllowed,
  forbiddenScope,
} from "@/lib/partner";
import { requireUserToken } from "@/lib/usertoken";
import { prisma } from "@/lib/db";
import { LEVEL_MIN_3BV, VIDEO_STATUS, type VideoLevel } from "@/lib/config";

export const runtime = "nodejs";

function fail(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}

export async function POST(req: Request) {
  // ① 合作方 key 鉴权（无/错 key 一律 401，不透露 key 是否存在）
  const partner = await requirePartnerEx(req);
  if (!partner) return unauthorized();
  // scope 闸：预检是上传链路的前置探测，复用 upload scope
  if (!partnerScopeAllowed(partner, "upload")) return forbiddenScope("upload");
  if (!partnerRateLimit(partner, "record_check")) return rateLimited(partner.ratePerMin);

  // ② 用户 token 鉴权（身份从此推导，不收客户端 userId）
  const ident = await requireUserToken(req);
  if (!ident) {
    return NextResponse.json(
      { error: "unauthorized", message: "缺少、无效或已过期的 Bearer token，请到扫雷网授权页重新授权获取" },
      { status: 401 }
    );
  }

  // 参数校验（JSON body；不收录像字节——预检不需要文件，省流量）
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return fail("请求体不是合法 JSON");
  }
  const { level, bv, timeMs } = (body ?? {}) as {
    level?: unknown;
    bv?: unknown;
    timeMs?: unknown;
  };
  if (typeof level !== "string" || !(level in LEVEL_MIN_3BV)) {
    return fail("level 只支持 beg/int/exp");
  }
  if (!Number.isInteger(bv) || (bv as number) <= 0) return fail("bv 必须为正整数");
  if (!Number.isInteger(timeMs) || (timeMs as number) <= 0) return fail("timeMs 必须为正整数");

  const lv = level as VideoLevel;

  // 运气盘：低于级别 3BV 下限不入纪录体系（与上传链路 noRecord 同口径），
  // 恒返回 firstBv=0 / pbBv=0
  const noRecord = (bv as number) < LEVEL_MIN_3BV[lv];

  let firstBv = 0;
  let pbBv = 0;
  let pbPrev = 0;
  let prevBest = 0;
  if (!noRecord) {
    // 判定 SQL 与 /api/video/upload 本BV标记完全同源
    const agg = await prisma.$queryRaw<{ c: bigint; mt: number | null }[]>`
      SELECT COUNT(*) AS c, MIN(vi.real_time) AS mt
      FROM video v
      JOIN video_info vi ON vi.id = v.id
      WHERE v.\`user\` = ${BigInt(ident.uid)}
        AND v.level = ${lv}
        AND vi.board_3bv = ${bv as number}
        AND v.status <> ${VIDEO_STATUS.BANNED}`;
    const prevCount = Number(agg[0]?.c ?? 0);
    const prevBestMs = agg[0]?.mt ?? null;
    firstBv = prevCount === 0 ? 1 : 0;
    pbBv =
      prevCount > 0 && prevBestMs !== null && (timeMs as number) < prevBestMs ? 1 : 0;
    pbPrev = pbBv === 1 ? (prevBestMs ?? 0) : 0;
    prevBest = prevBestMs ?? 0;
  }

  return NextResponse.json({ ok: true, noRecord, firstBv, pbBv, pbPrev, prevBest });
}
