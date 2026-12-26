// 账号体系基础库
// - 密码校验：兼容 2013 旧站 md5(password + salt)
// - 会话：httpOnly cookie + HMAC-SHA256 签名 JWT（零依赖，Node crypto 实现）
// - OAuth 临时票据：扫码回调后未绑定账号时，携带 openid 信息进入绑定/注册流程

import { createHash, createHmac, timingSafeEqual } from "crypto";
import { cookies, headers } from "next/headers";
import { prisma } from "./db";
import { ensureBansLifted } from "./ban";
import { HOSTS, SESSION_COOKIE_PARENT_DOMAIN, hostBelongsTo, normalizeHost } from "./site-config";

const SESSION_COOKIE = "saolei_session";
const TICKET_COOKIE = "saolei_oauth_ticket";
const SESSION_TTL = 7 * 24 * 3600; // 7 天
const TICKET_TTL = 10 * 60; // 10 分钟，扫码后绑定/注册的窗口期

// ---------- 会话 cookie 的作用域（按请求 Host 决定）----------
// 两站是**独立登录**（张老师 2026-12-09 定）：
// · 中文站（saolei.wang 及其子域）：父域 cookie Domain=.saolei.wang——排行对局 WS 直连
//   rank-<region>.saolei.wang 等子域时浏览器才会携带凭据（authority 握手校验，2026-10-28）。
// · 英文站（minesweepers.cn）与其他主机（localhost 等）：**host-only**（不写 Domain）。
//   浏览器不会把 saolei.wang 的 cookie 发给 minesweepers.cn，两站登录态互不串；
//   反过来若在英文站签 Domain=.saolei.wang，浏览器会按跨站 cookie 直接拒收 → 永远登录不上。
// 判定依据是**真实主机名**而非语言：cookie 的 Domain 是浏览器安全边界，只认 Host。

/** 会话 cookie 应使用的 Domain 属性；null＝host-only（不写 Domain） */
export function sessionCookieDomainFor(host: string | null | undefined): string | null {
  return hostBelongsTo(normalizeHost(host), HOSTS.zh) ? SESSION_COOKIE_PARENT_DOMAIN : null;
}

/** 当前请求下会话 cookie 的 Domain 属性（异步读请求头；RSC / Route Handler 可用） */
export async function currentSessionCookieDomain(): Promise<string | null> {
  return sessionCookieDomainFor((await headers()).get("host"));
}

/** 把 Domain 属性拼进一段手写的 Set-Cookie 属性串（domain 为 null 时不加） */
function withCookieDomain(attrs: string, domain: string | null): string {
  return domain ? `${attrs}; Domain=${domain}` : attrs;
}

function secret(): string {
  const s = process.env.AUTH_SECRET;
  if (!s) throw new Error("缺少环境变量 AUTH_SECRET");
  return s;
}

// ---------- 密码 ----------

export function hashPassword(password: string, salt: string): string {
  return createHash("md5").update(password + salt).digest("hex");
}

export function verifyPassword(password: string, salt: string, expected: string): boolean {
  const a = Buffer.from(hashPassword(password, salt));
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

// ---------- 极简 JWT（HS256） ----------

function b64url(buf: Buffer | string): string {
  return Buffer.from(buf).toString("base64url");
}

function sign(payload: object, ttlSec: number): string {
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  // iat（2026-12-02）：签发时刻 Unix 秒——配合 user.session_valid_after 吊销旧会话
  // （iat 早于失效时间戳的 token 按 未签发 处理）。存量 token 无 iat 字段，凡被
  // 吊销口径覆盖到的（validAfter>0）一律拒绝，登一次即换新格式。
  const body = b64url(JSON.stringify({ ...payload, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + ttlSec }));
  const sig = createHmac("sha256", secret()).update(`${header}.${body}`).digest("base64url");
  return `${header}.${body}.${sig}`;
}

function verify<T>(token: string): T | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  const expect = createHmac("sha256", secret()).update(`${header}.${body}`).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expect);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString());
    if (typeof payload.exp !== "number" || payload.exp < Date.now() / 1000) return null;
    return payload as T;
  } catch {
    return null;
  }
}

// ---------- 会话 ----------

export interface SessionUser {
  uid: number; // user.id
  username: string;
  role: number;
}

/** 排行 WS 跨域直连短期票据（2026-12-27）：与 session 同一 HMAC 签名格式、60s 过期，
 * 供 cookie 带不到的跨域直连 WS（英文站 host-only cookie → *.saolei.wang）以 ?st= 上送。 */
export function signWsTicket(user: SessionUser, ttlSec = 60): string {
  return sign(user, ttlSec);
}

export async function setSession(user: SessionUser, ip = "", ua = ""): Promise<void> {
  const jar = await cookies();
  jar.set(SESSION_COOKIE, sign(user, SESSION_TTL), {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    // 父域 cookie（2026-10-28 多地域排行）：跨地域 WS 直连 rank-hk.saolei.wang
    // 等子域时浏览器才会携带凭据（host-only cookie 不随子域 WS 发送），
    // authority 握手的 session HMAC 校验才能通过。同一运营者子域，可接受。
    // 英文站为独立登录（2026-12-09）：host-only，不写 Domain（见 sessionCookieDomainFor）
    domain: sessionCookieDomainFor((await headers()).get("host")) ?? undefined,
    maxAge: SESSION_TTL,
    secure: process.env.NODE_ENV === "production",
  });
  // 刷新最近登录时间 + 最近登录 IP（防小号关联，2026-10-19）；失败不阻断登录
  // （2026-10-30 起 last_login_time 兼作「最近活跃」，日常浏览/UGC 由 touchLastLogin 节流刷新，
  //  这里只在真正登录时写，保证 last_login_ip 与 last_login_time 同时落）
  try {
    await prisma.user.update({
      where: { id: BigInt(user.uid) },
      data: {
        lastLoginTime: BigInt(Math.floor(Date.now() / 1000)),
        ...(ip ? { lastLoginIp: ip } : {}),
      },
    });
  } catch {
    /* 忽略 */
  }
  // 登录历史落行（2026-12-02 张老师需求）：user.last_login_ip 只存最近一次，
  // 排查账号被盗/共用（张一零号判例：号在开封人在用、UA 是 Windows 而本人用 Mac）
  // 无历史可查。每次真实登录落 uid+ip+ua+时刻，fire-and-forget 不阻断登录。
  try {
    await prisma.userLoginLog.create({
      data: {
        userId: BigInt(user.uid),
        ip: ip.slice(0, 45),
        ua: ua.slice(0, 255),
        createTime: BigInt(Math.floor(Date.now() / 1000)),
      },
    });
  } catch {
    /* 历史落行失败不阻断登录 */
  }
}

/** 吊销某用户已签发的全部会话（2026-12-02）：置 session_valid_after=now，
 *  getSession 校验 iat<该值（含存量无 iat 的 token）一律按未登录处理。
 *  生效延迟 ≤60s（getSession 的封禁探测缓存 TTL）。改密码 / 后台重置密码 /
 *  「踢下线」操作统一走这里；当前设备要保活请随后重新 setSession 签新 token。 */
export async function revokeUserSessions(uid: number): Promise<void> {
  await prisma.user.update({
    where: { id: BigInt(uid) },
    data: { sessionValidAfter: BigInt(Math.floor(Date.now() / 1000)) },
  });
}

/** 存量会话迁移补种（2026-10-28 多地域排行）：会话 cookie 原为 host-only（无
 *  Domain 属性），浏览器不会把它发给 rank-hk.saolei.wang 等子域——authority WS
 *  握手 401 死循环（21:56 香港侧实测同一用户 3-6s 一次 401，前台反复弹「连接
 *  中断」）。登录已带父域 Domain，但存量会话要等重新登录才迁移。在最高频的
 *  unread 轮询里回显同值 token 并补上 Domain 属性，存量登录用户几秒内无感
 *  迁移。不重签不改值：host-only 与父域两枚同名 cookie 共存期值相同，解析
 *  无歧义；迁移完成后重设为同值无副作用 */
export async function reissueSessionParentDomain(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) return;
  // 只在中文站补种父域 cookie（2026-12-09 独立登录）：本函数的目的是把存量 host-only 会话
  // 迁移成 Domain=.saolei.wang（排行 WS 跨子域携带）。英文站本就该是 host-only——在那里
  // 写父域 Domain 不仅无意义，浏览器还会按跨站 cookie 拒收，白搭一次 Set-Cookie。
  const domain = sessionCookieDomainFor((await headers()).get("host"));
  if (!domain) return;
  // 从 JWT payload 读 exp 定 maxAge，与原 token 生命周期精确一致（不滑期）
  let maxAge = 0;
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"));
    if (typeof payload.exp === "number") maxAge = Math.floor(payload.exp - Date.now() / 1000);
  } catch {
    return;
  }
  if (maxAge <= 0) return;
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    domain,
    maxAge,
    secure: process.env.NODE_ENV === "production",
  });
}

// ---------- 活跃度心跳（2026-10-30 张老师口径） ----------
// last_login_time 语义升级：不再只是「最近一次登录」，而是「最近活跃」——登录用户只要
// 在站里看过页面（getSession 每页必经）或产生 UGC（传录像 / 发评论 / 在线练习等，全部
// 要求登录态、必经 getSession），就刷新。进程内 Map 节流，每用户 5 分钟最多一条
// 主键 UPDATE；fire-and-forget 不 await，不给任何请求增加延迟。
// last_login_ip 仍只在真正登录（setSession）时刷新，防小号 IP 关联口径不变。
// 2026-11-10 张老师定：每日访问雷网记 1 点活跃值——同一节流窗口内顺带 UPSERT
// user_daily_visit 打卡（唯一键 user×日 去重，每日最多 1 行），活跃快照第五源
// login_points = 近 7 日访问天数（见 lib/useractivity.ts）。
const TOUCH_INTERVAL = 5 * 60; // 秒
const lastTouch = new Map<number, number>(); // uid -> 本进程上次刷新 wall clock（ms）

export function touchLastLogin(uid: number): void {
  const now = Date.now();
  if (now - (lastTouch.get(uid) ?? 0) < TOUCH_INTERVAL * 1000) return;
  lastTouch.set(uid, now);
  const nowSec = Math.floor(now / 1000);
  const day = Math.floor((nowSec + 28800) / 86400); // +08:00 切天序号（同 practice_daily/上报路由算法）
  prisma.user
    .update({
      where: { id: BigInt(uid) },
      data: { lastLoginTime: BigInt(nowSec) },
    })
    .catch(() => {
      /* 活跃刷新失败不阻断请求，下个节流窗口自然重试 */
    });
  // 每日访问打卡（每 5 分钟节流窗口最多一次 UPSERT；唯一键冲突=今日已记，静默忽略）。
  // 不用 upsert（Prisma 复合主键 upsert 对 P2002 冲突重读仍可能竞态报错），直接
  // INSERT IGNORE 语义：当日已存在则跳过，首次访问时间保留不动。
  prisma
    .$executeRawUnsafe(
      `INSERT INTO user_daily_visit (user_id, day, create_time, update_time)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE update_time = VALUES(update_time)`,
      BigInt(uid),
      day,
      nowSec,
      nowSec,
    )
    .catch(() => {
      /* 打卡失败不阻断请求，下个节流窗口自然重试 */
    });
}

// ---------- 封禁即断会话（2026-11-02 张老师定） ----------
// 封禁只拦新登录（login 403）不够：被封玩家手里封禁前已发的会话 cookie（7 天 JWT）
// 照常全站访问、玩排行、上传。getSession 在此对 user.status 做节流查库校验——
// per-uid 60s 进程内缓存，命中 status=-1 一律按未登录处理（封禁 ≤1 分钟全站生效，
// 与 ensureBansLifted 清扫节流同级）。查库失败沿用上次判定不阻断请求；
// 解禁后缓存窗口内（≤60s）仍按封禁处理，可接受。
const banProbeCache = new Map<number, { banned: boolean; validAfter: bigint; at: number }>(); // uid -> 判定快照
const BAN_PROBE_TTL_MS = 60_000;

/** 会话吊销 + 封禁合并探测（2026-12-02 起 select 同时取两列，一条节流查库两用）：
 *  返回 banned（status=-1）与 validAfter（session_valid_after，iat 早于它即未登录）。 */
async function probeSession(uid: number): Promise<{ banned: boolean; validAfter: bigint }> {
  const hit = banProbeCache.get(uid);
  const now = Date.now();
  if (hit && now - hit.at < BAN_PROBE_TTL_MS) return hit;
  let banned = false;
  let validAfter = BigInt(0);
  try {
    const row = await prisma.user.findUnique({
      where: { id: BigInt(uid) },
      select: { status: true, sessionValidAfter: true },
    });
    banned = row?.status === -1;
    validAfter = row?.sessionValidAfter ?? BigInt(0);
  } catch {
    /* 查库失败沿用旧判定，下个节流窗口自然重试 */
  }
  if (banProbeCache.size > 10000) banProbeCache.clear(); // 防膨胀：粗暴清空即可，误清只是多一次查库
  const snap = { banned, validAfter, at: now };
  banProbeCache.set(uid, snap);
  return snap;
}

export async function getSession(): Promise<SessionUser | null> {
  // 到期限时封禁的节流清扫兜底（60s 一次，2026-10-16）；读会话每页必经，顺便带动全站自动解禁
  await ensureBansLifted();
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const user = verify<SessionUser & { iat?: number }>(token);
  if (user) {
    // 封禁即断会话（status=-1）+ 会话吊销（iat 早于 session_valid_after，2026-12-02）：
    // 两者任一命中都按未登录处理（不刷新活跃心跳）。吊销含存量 token（无 iat 视作
    // 签发于 0=早于任何失效时间戳）；改密码/重置密码/踢下线后 ≤60s 全站生效。
    const { banned, validAfter } = await probeSession(user.uid);
    if (banned || (validAfter > BigInt(0) && (user.iat ?? 0) < Number(validAfter))) return null;
    touchLastLogin(user.uid);
  }
  return user;
}

/** 退出登录要下发的 Set-Cookie 删除指令（logout route 手写 append 到响应头）。
 *  2026-10-28 起中文站会话 cookie 带 Domain=.saolei.wang（父域 cookie，多地域排行 WS 跨
 *  子域携凭据），而浏览器删 cookie 要求 name+domain+path 全匹配——不带 Domain 的删除指令
 *  只删 host-only 那枚，父域 cookie 原样保留（2026-10-30 张老师实测「退出登录退不出去」
 *  根因）。cookies().delete()/set() 的内部 Map 以 cookie 名为唯一键，一条响应里
 *  同名两条 Set-Cookie 只能留一条，无法双删——故改为返回两条序列化字符串由调用方手写。
 *  存量迁移期 host-only 与父域两枚同名 cookie 可能并存，两条指令全覆盖；
 *  Domain=saolei.wang（无点）按 RFC6265 与 .saolei.wang 等价，同一指令即删。
 *  英文站（独立登录，2026-12-09）只有 host-only 一枚：第二条父域删除指令会被浏览器按
 *  「不属于本站」直接忽略，无害；故不按站分支，保持「双删」这一已验证口径不引入新出错面。 */
export function clearSessionCookieDirectives(): string[] {
  const base = `${SESSION_COOKIE}=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
  return [base, withCookieDomain(base, SESSION_COOKIE_PARENT_DOMAIN)];
}

// ---------- 会话滑期（2026-11-24 张老师定，排行/比赛对局保活） ----------
// 背景：JWT 是登录时刻签发的 7 天绝对过期、不滑期；权威服务每次 WS 握手都验 exp
// （core/scripts/authority/server.mjs verifySession），对局中途 token 到期后重连即
// 握手 401 → 连拒上抛 → 前台 exitRanked+reset → 正在进行的排行/比赛局面丢失。
// 上传录像失败可重传，排行局面丢了没法重来——故在排行/比赛关键接口成功后重签续期。
// 只在 Route Handler 里调（cookies().set 在 RSC 渲染期会抛错，不能在 getSession 里做）。
const SESSION_RENEW_THRESHOLD = 24 * 3600; // 剩余不足 1 天则续满 7 天，避免每请求都写 cookie

/** 会话剩余有效秒数（未登录/解析失败返回 0）。仅读 token 的 exp，不查库。 */
export async function sessionSecondsLeft(): Promise<number> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return 0;
  let exp = 0;
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"));
    if (typeof payload.exp === "number") exp = payload.exp;
  } catch {
    return 0;
  }
  return Math.max(0, exp - Math.floor(Date.now() / 1000));
}

/**
 * 若 session 剩余不足 1 天，重签 7 天新 token 并 append 到响应。
 * 中文站发两条（host-only + 父域 Domain=.saolei.wang，口径同 setSession 的父域 cookie）；
 * 英文站为独立登录（2026-12-09）只发 host-only 一条——发父域那条浏览器也会按跨站拒收。
 * 剩余充足时零副作用（不发 Set-Cookie），故可挂在高频接口上。
 * 返回是否实际续期（供调用方日志/测试用）。
 */
export async function renewSessionIfLow(
  res: Response,
  session: SessionUser
): Promise<boolean> {
  if ((await sessionSecondsLeft()) > SESSION_RENEW_THRESHOLD) return false;
  const fresh = sign(session, SESSION_TTL);
  const attrs = `Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL}${process.env.NODE_ENV === "production" ? "; Secure" : ""}`;
  res.headers.append("set-cookie", `${SESSION_COOKIE}=${fresh}; ${attrs}`);
  if (sessionCookieDomainFor((await headers()).get("host"))) {
    res.headers.append("set-cookie", `${SESSION_COOKIE}=${fresh}; ${attrs}; Domain=${SESSION_COOKIE_PARENT_DOMAIN}`);
  }
  return true;
}

// ---------- OAuth 临时票据 ----------

export interface OauthTicket {
  provider: "wechat" | "qq";
  openid: string;
  unionid: string;
  nickname: string;
  avatar: string;
}

export async function setOauthTicket(t: OauthTicket): Promise<void> {
  const jar = await cookies();
  jar.set(TICKET_COOKIE, sign({ ...t }, TICKET_TTL), {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: TICKET_TTL,
    secure: process.env.NODE_ENV === "production",
  });
}

export async function getOauthTicket(): Promise<OauthTicket | null> {
  const jar = await cookies();
  const token = jar.get(TICKET_COOKIE)?.value;
  return token ? verify<OauthTicket>(token) : null;
}

export async function clearOauthTicket(): Promise<void> {
  const jar = await cookies();
  jar.delete(TICKET_COOKIE);
}
