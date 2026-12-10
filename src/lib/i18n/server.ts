// 多语言（i18n）服务端入口（2026-12-09）：读请求头判定语言，产出翻译函数。
// ⚠️ 仅服务端可用（Server Component / Route Handler）：依赖 next/headers。
//    客户端组件请用 components/LocaleProvider 的 useLocale()/useT()。

import { headers } from "next/headers";
import {
  ADMIN_PAGE_HEADER,
  DEFAULT_LOCALE,
  DEV_LANG_HEADER,
  isLocale,
  LOCALE_HOST,
  localeOfHost,
  makeT,
  siteOriginsFor,
  SITE_ORIGIN,
  type Locale,
  type TFunction,
} from "./core";
import { enDomainActiveFromEnv, hostBelongsTo, normalizeHost } from "../site-config";

/** 读取并归一本次请求的 Host / 协议（nginx 反代下 req.url 是内部地址，只能信这两个头） */
async function readRequestHost(): Promise<{ host: string; proto: string }> {
  const h = await headers();
  const proto = h.get("x-forwarded-proto")?.split(",")[0]?.trim() || "https";
  return { host: h.get("host") ?? "", proto: proto === "http" ? "http" : "https" };
}

/**
 * 当前请求的语言。
 * 生产：只看 Host（minesweepers.cn 及其子域 → en，其余 → zh）。
 * 开发：proxy.ts 会把 ?lang= 调试参数放进 x-saolei-dev-lang 请求头（生产构建里该分支被剔除）。
 * 语言是请求期数据——调用方（页面）会因此走动态渲染；本站页面绝大多数本就是 force-dynamic。
 */
export async function getLocale(): Promise<Locale> {
  const h = await headers();
  // 后台页面恒中文（2026-12-10 张老师定「不管 cookie 里存什么语言」）：proxy 对 /admin
  // 页面文档与页面 RSC 打 ADMIN_PAGE_HEADER，见头即 zh——先于语言头与域名判定，
  // 保证 minesweepers.cn/admin 同样中文。仅页面请求带此头，/api/admin/** 不受影响。
  if (h.get(ADMIN_PAGE_HEADER) === "1") return DEFAULT_LOCALE;
  // ?lang= 调试语言：dev 恒生效；生产在 en 域名可用前（EN_DOMAIN_ACTIVE≠1）也生效——
  // 备案未过期间地球菜单 en 走同域 ?lang=en（2026-12-10 张老师定）。
  // proxy 把 ?lang= 写进这个请求头；域名启用后 proxy 改为 301 跳 minesweepers.cn。
  const lang = h.get(DEV_LANG_HEADER);
  if (isLocale(lang) && (process.env.NODE_ENV === "development" || !enDomainActiveFromEnv())) {
    return lang;
  }
  return localeOfHost(h.get("host"));
}

/**
 * 当前请求的**生产**站点 Origin（https://域名），按语言取固定值。
 * 仅用于没有请求上下文可依的场合（sitemap、邮件里的链接等）。
 * 站内跳转一律用相对路径；语言切换请用 getI18n().origins（带 dev./www. 前缀推导）。
 */
export async function getSiteOrigin(): Promise<string> {
  return SITE_ORIGIN[await getLocale()];
}

/** 服务端：取当前请求的语言、翻译函数、以及两个语言各自的跳转 Origin。
 *  用法（Server Component）：const { locale, t, origins } = await getI18n();
 *  · origins.zh / origins.en：语言菜单「切到某语言后去哪」——按当前 Host 推导，
 *    dev.minesweepers.cn ↔ dev.saolei.wang、www.* ↔ www.*、裸域 ↔ 裸域。 */
export async function getI18n(): Promise<{ locale: Locale; t: TFunction; origins: Record<Locale, string> }> {
  const locale = await getLocale();
  const { host, proto } = await readRequestHost();
  const origins = siteOriginsFor(host, proto);
  // en 域名不可达期间（EN_DOMAIN_ACTIVE≠1）：地球菜单 en＝同域 ?lang=en（保留路径参数由
  // 客户端 useLangHrefs 拼接时剔除 lang 后重组——这里只给 base + 初始 ?lang=en；
  // zh＝同域裸 base。域名启用后此分支消失，恢复跨域整页跳转（minesweepers.cn）。
  if (!enDomainActiveFromEnv()) {
    origins.en = `${proto}://${host || LOCALE_HOST.zh}?lang=en`;
    origins.zh = `${proto}://${host || LOCALE_HOST.zh}`;
  }
  return { locale, t: makeT(locale), origins };
}
