// 公开 API · 玩家公开信息批量查询（2026-10-24，由 partner/v1/users 更名迁移）
// GET /api/public/v1/user_list?id=1,2,3（最多 100 个）
// 鉴权：X-Api-Key（lib/partner.ts），限速按 key 各自配置（默认 60 次/分，0=不限）。
//
// 轻量版：id/姓名/英文名/性别/地区/注册时间/封禁标记 + 8 列合计成绩。
// 要双体系分成绩、录像指针、标识列表请用 user_info（更全但更重）。
// QQ / 邮箱 / 注册 IP / 登录 IP / lastLogin 等隐私字段一律不出。
// 封禁用户（status!=0）返回 banned: true 且不给成绩，与站内「封禁不在榜」口径一致。

import { NextResponse } from "next/server";
import { requirePartnerEx, unauthorized, rateLimited, partnerRateLimit } from "@/lib/partner";
import { prisma } from "@/lib/db";
import { areaDisplay } from "@/lib/config";
import { resolveAvatarUrl, DEFAULT_AVATAR } from "@/lib/avatar";
import { siteUrlFromRequest } from "@/lib/site-config";

export async function GET(req: Request) {
  const partner = await requirePartnerEx(req);
  if (!partner) return unauthorized();
  if (!partnerRateLimit(partner, "pub-user-list")) return rateLimited(partner.ratePerMin);

  const p = new URL(req.url).searchParams;
  const ids = (p.get("id") ?? "")
    .split(",")
    .map((s) => parseInt(s.trim(), 10))
    .filter((n) => Number.isFinite(n) && n > 0)
    .slice(0, 100);
  if (!ids.length) {
    return NextResponse.json({ error: "bad_request", message: "需提供 id 参数（逗号分隔的玩家 ID，最多 100 个）" }, { status: 400 });
  }

  const [users, scores] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: ids.map(BigInt) } } }),
    prisma.userScores.findMany({ where: { id: { in: ids.map(BigInt) } } }),
  ]);
  const scoreMap = new Map(scores.map((s) => [Number(s.id), s]));
  // 头像口径与 me / user_info 完全一致：上传 / OAuth 外链原样，旧站 "1" 走照片墙，
  // 其余统一默认图 no.jpg；相对路径拼完整域名（SITE_URL 优先）。
  const base = siteUrlFromRequest(new URL(req.url).origin);

  return NextResponse.json({
    generatedAt: Math.floor(Date.now() / 1000),
    users: users.map((u) => {
      const s = scoreMap.get(Number(u.id));
      const banned = u.status !== 0;
      const rawAvatar = resolveAvatarUrl(
        u.avatar,
        u.avatar === "1" ? `/images/player/${Number(u.id)}.jpg` : DEFAULT_AVATAR
      );
      return {
        id: Number(u.id),
        name: u.chineseName,
        englishName: u.englishName,
        sex: u.sex,
        area: areaDisplay(u.area),
        // 国家码（2026-12-10 英文站注册）：仅海外注册用户输出；国内用户省略
        ...(u.country && u.country !== "CN" ? { country: u.country } : {}),
        avatarUrl: /^https?:\/\//.test(rawAvatar) ? rawAvatar : `${base}${rawAvatar}`,
        registeredAt: Number(u.createTime),
        banned,
        ...(banned ? {} : {
          scores: s ? {
            begTime: Number(s.begTime), beg3bvs: Number(s.beg3bvs),
            intTime: Number(s.intTime), int3bvs: Number(s.int3bvs),
            expTime: Number(s.expTime), exp3bvs: Number(s.exp3bvs),
            sumTime: Number(s.sumTime), sum3bvs: Number(s.sum3bvs),
          } : null,
        }),
      };
    }),
  });
}
