// 站点域名 / 地址配置（2026-12-09 张老师需求「把 domain 抽成一个配置，硬编码的 saolei.wang 都换成此配置」）
//
// 本文件是全站**域名/地址**的唯一事实来源：凡是代码里要写 saolei.wang / minesweepers.cn /
// www.* / dev.* 的地方，一律从这里取，不再散落字面量。
//
// ⚠️ 本文件必须保持「零内部依赖、纯常量 + 纯函数」：它被 lib/i18n/core.ts 引用，而 i18n core
//    会打进**客户端 bundle**（LocaleProvider）。不要在这里 import 任何业务模块。
//
// ── 哪些 saolei.wang 不属于「地址」、不归本文件管 ──
// · **软件标识**（"Saolei.wang"、"saolei.wang Online"、"Saolei.wang Practice"）：写进录像文件
//   与 video.software 列的**数据契约**，恰好与域名同形而已。它们的定义在各自原模块
//   （lib/evfwrite.ts RANKED_SOFTWARE / lib/avfwrite.ts ONLINE_PROGRAM_MARKER /
//   lib/config.ts PRACTICE_REP_SOFTWARE），英文站**不会**改它们——换了历史录像就识别不出。
//   需要清单时从 lib/site-software.ts 取（服务端专用转出口）。
// · **说明文字**（页面文案、给 AI 审核员的提示词里的站名）：是文案不是配置，走 i18n 词典
//   或保持原文。

/** 各环境主机名（不带协议、不带端口） */
export const HOSTS = {
  /** 中文站生产主域（裸域，www 301 到它） */
  zh: "saolei.wang",
  /** 中文站生产别名（301 到裸域；保留 acme 验证目录） */
  zhWww: "www.saolei.wang",
  /** 中文站旧过渡域（80/443 整体 301 到裸域，2026-10-25 切换后保留） */
  zhLegacy: "new.saolei.wang",
  /** 英文站生产主域（张老师 2026-12-09 注册；语言按 Host 判定，见 lib/i18n） */
  en: "minesweepers.cn",
  /** 英文站生产别名 */
  enWww: "www.minesweepers.cn",
  /** 本机开发预览域名（hosts 指向 127.0.0.1，nginx 反代 next dev:3100） */
  zhDev: "dev.saolei.wang",
  enDev: "dev.minesweepers.cn",
} as const;

const https = (h: string) => `https://${h}`;

/** 生产站点 Origin */
export const ORIGINS = {
  zh: https(HOSTS.zh),
  zhWww: https(HOSTS.zhWww),
  zhLegacy: https(HOSTS.zhLegacy),
  en: https(HOSTS.en),
  enWww: https(HOSTS.enWww),
} as const;

/** 本机开发预览 Origin */
export const DEV_ORIGINS = {
  zh: https(HOSTS.zhDev),
  en: https(HOSTS.enDev),
} as const;

/** 会话 cookie 的父域（带前导点）：中文站用父域 cookie——排行对局 WS 直连
 *  rank-<region>.saolei.wang 等子域时浏览器才会携带凭据（authority 握手校验）。
 *  ⚠️ 英文站是**独立登录**（张老师 2026-12-09 定）：其 cookie 不设 Domain（host-only），
 *  浏览器不会把 saolei.wang 的 cookie 发给 minesweepers.cn，两站登录态互不串。
 *  按请求决定用哪个的入口见 lib/auth.ts（sessionCookieDomainFor）。 */
export const SESSION_COOKIE_PARENT_DOMAIN = `.${HOSTS.zh}`;

/** 英文域名可用开关（2026-12-10 张老师定：minesweepers.cn 备案未过，地球菜单 en 暂用
 *  同域 ?lang=en 跳转、logo 恒 saolei.wang；域名启用后置 1 —— 菜单恢复跨域切换、
 *  proxy 把 ?lang=en 301 到 minesweepers.cn）。env 唯一读取点纪律同 siteUrlFromEnv。 */
export function enDomainActiveFromEnv(): boolean {
  return (process.env.EN_DOMAIN_ACTIVE || "").trim() === "1";
}

/** 读环境变量 SITE_URL（去末尾斜杠）；未配置返回 null。这是 env 的**唯一读取点**。 */
export function siteUrlFromEnv(): string | null {
  const v = (process.env.SITE_URL || "").trim().replace(/\/+$/, "");
  return v || null;
}

/** 对外绝对地址的兜底基址：环境变量 SITE_URL，未配时回落中文站生产域。
 *  仅用于**没有请求上下文可依**的场合（sitemap、robots 等）；
 *  有请求上下文时请用 siteUrlFromRequest(origin)，或 lib/i18n/server.ts 的
 *  getSiteOrigin()/getI18n().origins（按当前 Host 给出对应语言的地址）。 */
export const SITE_URL: string = siteUrlFromEnv() ?? ORIGINS.zh;

/** 对外绝对地址：环境变量 SITE_URL 优先，否则用**当前请求的 origin**。
 *  Route Handler 里拼对外链接（邮件里的重置链接、公开 API 返回的页面地址）用这个——
 *  按请求走能自然适配中英两个域名，且 nginx 反代下 req.url 是内部地址、
 *  origin 要取 X-Forwarded-Proto + Host（调用方负责传对）。 */
export function siteUrlFromRequest(requestOrigin: string): string {
  return siteUrlFromEnv() ?? requestOrigin;
}

/** 主机名归一：小写、去端口、去末尾点 */
export function normalizeHost(host: string | null | undefined): string {
  if (!host) return "";
  return host.trim().toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
}

/** 主机名是否属于某主域（裸域或任意子域） */
export function hostBelongsTo(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

/** 主机名是否属于本站（中/英任一主域及其子域）——「这是不是我们自己的域名」判定 */
export function isSiteHost(host: string | null | undefined): boolean {
  const h = normalizeHost(host);
  return hostBelongsTo(h, HOSTS.zh) || hostBelongsTo(h, HOSTS.en);
}
