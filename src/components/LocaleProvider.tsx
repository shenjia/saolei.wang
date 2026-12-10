"use client";

// 语言上下文（2026-12-09 i18n）：root layout 按请求 Host 解析出语言后注入，
// 全部客户端组件通过 useLocale()/useT()/usePlayerName() 取用，无需层层传 prop。
//
// 设计要点：
// · 语言由「域名」决定，一次页面生命周期内恒定——切换语言是跨域名跳转
//   （整页加载），不存在运行期内切换，所以这里是普通 context 而非外部 store。
// · SSR 与客户端首帧用同一个服务端值，不会有水合不一致。
// · 客户端词典只随语言打入对应那一份（en.json），中文站不下载英文词典。
// · useT()/usePlayerName() 返回**按语言记忆化**的稳定引用（makeT(locale) 每语言同一个
//   函数实例）——放进 useEffect/useMemo 依赖数组不会造成无谓重跑。

import { createContext, useContext } from "react";
import { makeT, playerDisplayName, type Locale, type PlayerNames, type TFunction } from "@/lib/i18n/core";

/** 翻译函数类型再出口（core 相对路径组件不便直接引 @/lib/i18n/core 时用） */
export type { TFunction, Locale, PlayerNames };

const LocaleCtx = createContext<Locale>("zh");

export function LocaleProvider({
  locale,
  children,
}: {
  locale: Locale;
  children: React.ReactNode;
}) {
  return <LocaleCtx.Provider value={locale}>{children}</LocaleCtx.Provider>;
}

/** 当前语言（"zh" | "en"） */
export function useLocale(): Locale {
  return useContext(LocaleCtx);
}

/** 客户端翻译函数：t("录像") → "Videos"；中文站原样返回 */
export function useT(): TFunction {
  return makeT(useContext(LocaleCtx));
}

/** 客户端取玩家显示名：英文站默认英文名、中文站中文名（口径见 lib/i18n/core.ts playerDisplayName）。
 *  返回的函数按语言记忆化，可安全放进依赖数组。 */
export function usePlayerName(): (p: PlayerNames | null | undefined) => string {
  return playerNameFns[useContext(LocaleCtx)];
}

const playerNameFns: Record<Locale, (p: PlayerNames | null | undefined) => string> = {
  zh: (p) => playerDisplayName("zh", p),
  en: (p) => playerDisplayName("en", p),
};
