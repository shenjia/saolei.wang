"use client";

// 语言入口（2026-12-09 张老师需求「footer 里 copyright 左侧放地球标记，hover 后出现菜单，
// 提供简体中文和 English 两个选项」）。
//
// 形态：
// · 地球标记在 footer 版权行的左侧，hover / 键盘聚焦时在标记**上方**弹出菜单——全站
//   「气泡一律朝上」规范（ui-conventions）：footer 贴页底，下方没有空间；带下指三角。
// · 菜单是**可点击**的真实链接（与纯提示气泡不同）：不做 pointer-events:none；标记与菜单
//   之间的间隙用 ::before 透明桥盖住，鼠标上移不会掉 hover。
// · 切换语言＝跨域名整页跳转（saolei.wang ↔ minesweepers.cn），保留当前路径与查询串，
//   用户在哪一页切换就落在另一语言的同一页。
// · 两个选项用各自语言的自称（简体中文 / English）——语言菜单的通行做法，不随界面语言翻译。
// · ≤960 移动版无 hover：footer 地球标记隐藏，入口折进 MobileNav 汉堡菜单
//   （MobileLangItems，本文件导出）。
//
// ⚠️ 全部元素必须是**短语内容**（span/button/a）：宿主是 <p class="footer-meta">，
//    里面放 <div>/<ul> 会被 HTML 解析器把 <p> 截断、菜单吐到外层 flex 里（实测会飞到
//    页面左上角）。
//
// 链接是硬跳转（普通 <a>，不走 next/link）：跨域名不是同一个 Next 应用实例，软导航无从谈起。

import { usePathname, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import type { Locale } from "@/lib/i18n/core";
import { useLocale, useT } from "./LocaleProvider";

/** 语言选项清单（顺序固定：简体中文在前）。name 用各自语言的自称，不随界面语言翻译 */
export const LANGS: { code: Locale; nativeName: string; hrefLang: string }[] = [
  { code: "zh", nativeName: "简体中文", hrefLang: "zh-CN" },
  { code: "en", nativeName: "English", hrefLang: "en" },
];

/** 两个语言各自的站点 Origin（由服务端 layout 按当前请求 Host 用 siteOriginsFor 算好传入） */
export type LangOrigins = Record<Locale, string>;

/** 14px 线性风格地球，与顶栏 MenuIcons 同款笔画（currentColor：灰 → hover 绿） */
export function GlobeIcon({ className = "lang_globe" }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 14 14"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="7" cy="7" r="5.4" />
      <ellipse cx="7" cy="7" rx="2.5" ry="5.4" />
      <path d="M1.8 5h10.4M1.8 9h10.4" />
    </svg>
  );
}

/** 各语言在「当前这一页」的完整地址（保留 path + search）。
 *  ⚠️ 剔除 dev 调试参数 ?lang= ：它只在本机预览有意义，语言在生产由域名决定，
 *     不能被带到目标域名上（否则会出现 minesweepers.cn/?lang=zh 这种脏链接）。 */
function useLangHrefs(origins: LangOrigins): Record<Locale, string> {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const cleanSearch = searchParams
    .toString()
    .split("&")
    .filter((kv) => kv !== "" && kv.split("=")[0] !== "lang")
    .join("&");
  const tail = `${pathname || "/"}${cleanSearch ? `?${cleanSearch}` : ""}`;
  // 同域 ?lang=en 模式（2026-12-10 张老师定：en 域名备案未过）：origins.en 以 ?lang=en
  // 结尾＝同域切换——tail 里已有的查询参数用 & 接到 ?lang=en 之后，保持单份 ?lang=en。
  if (origins.en.endsWith("?lang=en")) {
    // 同域 cookie 模式（2026-12-10 12:19 张老师定）：?lang= 写 saolei_lang cookie，
    // proxy 读 cookie 传播语言——两个方向的链接都带 ?lang=（写 cookie 用），
    // 站内其他跳转不带参数也能保持语言。
    const base = origins.en.slice(0, -"?lang=en".length);
    const extra = cleanSearch ? `&${cleanSearch}` : "";
    return {
      zh: `${base}${pathname || "/"}?lang=zh${extra}`,
      en: `${base}${pathname || "/"}?lang=en${extra}`,
    };
  }
  return { zh: `${origins.zh}${tail}`, en: `${origins.en}${tail}` };
}

/** 两个语言选项（footer 菜单与移动端汉堡菜单共用）。
 *  当前语言的项标 aria-current 并带对勾。itemClassName 由调用方按各自菜单样式给。 */
export function LangOptions({
  locale,
  origins,
  itemClassName,
}: {
  locale: Locale;
  origins: LangOrigins;
  /** 每个选项 <a> 的类名（宿主菜单的条目样式） */
  itemClassName: string;
}) {
  const hrefs = useLangHrefs(origins);
  return (
    <>
      {LANGS.map((l) => {
        const current = l.code === locale;
        return (
          <a
            key={l.code}
            role="menuitem"
            className={itemClassName}
            href={hrefs[l.code]}
            hrefLang={l.hrefLang}
            aria-current={current ? "true" : undefined}
          >
            <span>{l.nativeName}</span>
            {current && (
              <span className="lang_cur" aria-hidden="true">
                ✓
              </span>
            )}
          </a>
        );
      })}
    </>
  );
}

/** footer：copyright 左侧的地球标记 + hover 菜单（容器全为短语元素，可嵌在 <p> 内）。
 *  2026-12-18 张老师要求移动版也显示：≤960 无 hover，点按开合（.open 类），点外/Escape 收起；
 *  桌面仍走纯 hover（.open 的显示规则只在 ≤960 媒体块内生效）。 */
function LangMenuInner({ locale, origins }: { locale: Locale; origins: LangOrigins }) {
  const t = useT();
  const label = t("语言");
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);
  // 点外/Escape 收起（事件驱动 setState，非 effect 内同步 setState，合项目规则）
  useEffect(() => {
    if (!open) return;
    function onDoc(e: MouseEvent | TouchEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("touchstart", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("touchstart", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <span
      className={"lang_switch" + (open ? " open" : "")}
      data-locale={locale}
      ref={rootRef}
    >
      <button
        type="button"
        className="lang_btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={label}
        onClick={() => setOpen((v) => !v)}
      >
        <GlobeIcon />
        <span className="lang_label">{label}</span>
      </button>
      {/* 菜单容器必须是短语元素（span）：宿主 <p> 内不允许 div/ul */}
      <span className="lang_menu" role="menu" aria-label={label}>
        <LangOptions locale={locale} origins={origins} itemClassName="lang_opt" />
      </span>
    </span>
  );
}

/** 地球标记 + hover 菜单。useSearchParams 必须包 Suspense（否则整站静态渲染段被牵连） */
export function LangMenu({ locale, origins }: { locale: Locale; origins: LangOrigins }) {
  return (
    <Suspense fallback={<span className="lang_switch" data-locale={locale} />}>
      <LangMenuInner locale={locale} origins={origins} />
    </Suspense>
  );
}

/** 移动端：汉堡菜单底部的语言分组（两条跨域名链接，带细顶线与正文项分隔）。
 *  MobileNav 把它放在菜单末尾；自带 Suspense 边界（内部用到 useSearchParams）。 */
export function MobileLangItems({ origins }: { origins: LangOrigins }) {
  return (
    <Suspense fallback={null}>
      <MobileLangItemsInner origins={origins} />
    </Suspense>
  );
}

function MobileLangItemsInner({ origins }: { origins: LangOrigins }) {
  const locale = useLocale();
  return (
    <li className="mn_lang_group">
      <LangOptions locale={locale} origins={origins} itemClassName="mn_lang_opt" />
    </li>
  );
}
