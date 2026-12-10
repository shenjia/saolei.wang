// 注册接口：验证码 → 字段校验 → 邮箱唯一性 → 同 IP 限额 → 事务建号 → 自动登录
// 已登录用户重复注册直接拒绝；用户名即邮箱（与登录/找回密码同口径）
// 防小号（2026-10-19）：图形验证码 + 同 IP 限速/限额 + 注册 IP 落库
// 2026-10-25：带 OAuth 票据（QQ 扫码新用户从完成登录页跳来）时，建号后自动绑定该身份
// 2026-12-10 英文站注册（张老师需求）：不填中文名，只填 Full name；中文名由服务端自动
//   翻译得出（lib/name-translate.ts）。先选国家——选 China 才出现省级区，其他国家 area
//   落「海外」。语言标记 lang=en 由**客户端显式传**：/account/* 被 proxy 的匿名闸 matcher
//   豁免，?lang= 与 saolei_lang cookie 都不会进 withDevLang，服务端在 API 侧拿不到语言信号。
//   英文站的报错文案是中文模板，客户端显示前经 translateServerMessage 译出（与登录接口同做法）。

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getSession, setSession, getOauthTicket, clearOauthTicket } from "@/lib/auth";
import {
  validateRegister,
  createRegisteredUser,
  normalizeFullName,
  checkReservedNames,
  type RegisterInput,
  type RegisterLang,
} from "@/lib/register";
import { importQqAvatar } from "@/lib/oauth-avatar";
import { checkSensitive, logSensitiveHit, sensitiveRejectMessage } from "@/lib/sensitive";
import { getClientIp } from "@/lib/net";
import { rateLimit } from "@/lib/ratelimit";
import { verifyCaptcha } from "@/lib/captcha";
import { isMaintenanceOn, maintenanceReject } from "@/lib/maintenance";
import { AREA_OVERSEAS } from "@/lib/config";
import { COUNTRY_CN } from "@/lib/countries";
import { translateFullNameToChinese } from "@/lib/name-translate";

export async function POST(req: Request) {
  if (await isMaintenanceOn()) return maintenanceReject() as unknown as NextResponse;
  const session = await getSession();
  if (session) {
    return NextResponse.json({ error: "您已登录，无需重复注册" }, { status: 400 });
  }

  const ip = getClientIp(req);
  // 同 IP 注册尝试限速：每分钟最多 5 次（含验证码填错重试）
  if (ip && !rateLimit(`register:${ip}`, 5, 60_000)) {
    return NextResponse.json({ error: "操作过于频繁，请稍后再试" }, { status: 429 });
  }

  const body = await req.json().catch(() => ({}));
  // 语言口径：只有显式 "en" 才按英文站处理，其余（缺省/乱传）一律中文站——
  // 中文站是默认行为，不信任客户端传别的值
  const lang: RegisterLang = body.lang === "en" ? "en" : "zh";
  const input: RegisterInput = {
    email: String(body.email ?? "").trim(),
    password: String(body.password ?? ""),
    confirm: String(body.confirm ?? ""),
    chineseName: String(body.chineseName ?? "").trim(),
    englishName: String(body.englishName ?? "").trim(),
    sex: Number(body.sex),
    area: String(body.area ?? "").trim(),
    country: lang === "en" ? String(body.country ?? "").trim().toUpperCase() : undefined,
  };
  // 英文站：Full name 先归一化（合并空白/全角/弯撇号），再进校验
  if (lang === "en") {
    const norm = normalizeFullName(input.englishName);
    // 归一化失败（null）时保留原值，让 validateRegister 报出格式错误文案
    if (norm !== null) input.englishName = norm;
  }

  // 图形验证码：强制校验（一次性，校验后立即作废）
  const captchaId = String(body.captchaId ?? "");
  const captchaText = String(body.captchaText ?? "");
  if (!captchaId || !captchaText || !verifyCaptcha(captchaId, captchaText)) {
    return NextResponse.json({ error: "验证码不正确", captcha: true }, { status: 400 });
  }

  const errors = validateRegister(input, lang);
  // 中文名、拼音都公开展示；格式通过后再拦敏感词，避免盖掉格式错误
  for (const field of ["chineseName", "englishName"] as const) {
    if (errors[field]) continue;
    const hit = checkSensitive(input[field]);
    if (!hit.ok) {
      logSensitiveHit("register." + field, 0, hit);
      errors[field] = sensitiveRejectMessage(hit, "注册");
    }
  }
  if (Object.keys(errors).length > 0) {
    return NextResponse.json({ errors }, { status: 400 });
  }

  // ---- 英文站：国家/地区落库口径 + 中文名自动翻译 ----
  let translated = false;
  let nameSource = "";
  if (lang === "en") {
    const country = input.country ?? "";
    // 中国：area 已校验在省级区白名单内；其他国家：一律落「海外」（忽略客户端传的 area）
    input.area = country === COUNTRY_CN ? input.area : AREA_OVERSEAS;
    if (!input.chineseName) {
      const r = await translateFullNameToChinese(input.englishName);
      translated = r.ok;
      nameSource = r.source;
      if (r.ok) {
        // 译名与用户输入同等对待：公开展示的中文名必须过敏感词 + 保留字
        const hit = checkSensitive(r.name);
        const reserved = hit.ok ? checkReservedNames(r.name, "") : "";
        if (!hit.ok || reserved) {
          logSensitiveHit("register.translatedName", 0, hit);
          translated = false;
          nameSource = reserved ? "reserved" : "sensitive";
        } else {
          input.chineseName = r.name;
        }
      }
    }
    if (!input.chineseName) {
      // 降级（张老师定）：翻译失败/未启用/译名没过复核 → 照常注册，中文名暂存 Full name。
      // ⚠️ 列宽 VarChar(12)：Full name 最长 48 字符，STRICT 模式下超长会 ERROR 1406——
      //    占位符按**字符**截到 12（[..] 按码点切，不切碎代理对）。这只是可识别的临时占位，
      //    管理员会在后台改成正式译名；截断无损语义（英文站显示用的本来就是 englishName）。
      input.chineseName = [...input.englishName].slice(0, 12).join("");
    }
  } else {
    // 中文站：一律国内
    input.country = COUNTRY_CN;
  }

  // 同 IP 当日注册限额：3 个/天（含扫码注册共用口径）
  if (ip) {
    const dayStart = new Date();
    dayStart.setHours(0, 0, 0, 0);
    const todayCount = await prisma.user.count({
      where: { registerIp: ip, createTime: { gte: BigInt(Math.floor(dayStart.getTime() / 1000)) } },
    });
    if (todayCount >= 3) {
      return NextResponse.json(
        { error: "该网络地址今日注册数量已达上限，如有疑问请联系站长" },
        { status: 429 },
      );
    }
  }

  const exists = await prisma.userAuth.findUnique({ where: { username: input.email } });
  if (exists) {
    return NextResponse.json({ errors: { email: "该邮箱已经被注册！" } }, { status: 409 });
  }

  let uid: number;
  try {
    uid = await createRegisteredUser(input, ip);
  } catch {
    // 并发下同邮箱撞唯一索引等兜底
    return NextResponse.json({ error: "注册失败，请稍候再试！" }, { status: 500 });
  }

  // QQ 扫码新用户（完成登录页跳来，带 OAuth 票据）：自动绑定该身份
  // 已被其他账号绑定的极端情形直接放弃绑定，不影响注册本身
  const ticket = await getOauthTicket();
  let oauthBound = false;
  if (ticket) {
    await clearOauthTicket();
    try {
      await prisma.userOauth.create({
        data: {
          userId: BigInt(uid),
          provider: ticket.provider,
          openid: ticket.openid,
          unionid: ticket.unionid,
          nickname: ticket.nickname,
          avatar: ticket.avatar,
          createTime: BigInt(Math.floor(Date.now() / 1000)),
          updateTime: BigInt(Math.floor(Date.now() / 1000)),
        },
      });
      oauthBound = true;
      // 首次绑定 QQ：拉取授权头像送审（AI pass 生效 / 否则人工队列），失败不影响注册（2026-10-26）
      if (ticket.provider === "qq" && ticket.avatar) {
        void importQqAvatar(uid, ticket.avatar);
      }
    } catch {
      // provider+openid 唯一索引冲突（该身份已被绑定）——跳过绑定
    }
  }

  await setSession({ uid, username: input.email, role: 0 }, ip, req.headers.get("user-agent") ?? "");
  return NextResponse.json({
    ok: true,
    chineseName: input.chineseName,
    englishName: input.englishName,
    oauthBound,
    // 英文站前端据此提示「中文译名为自动生成」/「暂存原名，稍后由管理员补译」
    ...(lang === "en" ? { translated, nameSource } : {}),
  });
}
