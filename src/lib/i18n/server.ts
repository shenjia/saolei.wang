// 多语言（i18n）服务端入口（2026-12-09）：读请求头判定语言，产出翻译函数。
// ⚠️ 仅服务端可用（Server Component / Route Handler）：依赖 next/headers。
//    客户端组件请用 components/LocaleProvider 的 useLocale()/useT()。

import { headers } from "next/headers";
import {
  DEV_LANG_HEADER,
  isLocale,
  localeOfHost,
  makeT,
  siteOriginsFor,
  SITE_ORIGIN,
  type Locale,
  type TFunction,
} from "./core";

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
  if (process.env.NODE_ENV === "development") {
    const dev = h.get(DEV_LANG_HEADER);
    if (isLocale(dev)) return dev;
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
  const { host, proto } = await readRequestHost();
  let locale: Locale;
  if (process.env.NODE_ENV === "development") {
    const dev = (await headers()).get(DEV_LANG_HEADER);
    locale = isLocale(dev) ? dev : localeOfHost(host);
  } else {
    locale = localeOfHost(host);
  }
  return { locale, t: makeT(locale), origins: siteOriginsFor(host, proto) };
}
