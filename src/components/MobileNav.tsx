"use client";

// 半移动/移动版顶栏（≤960px，2026-10-15 断点 768→960：桌面导航窄视口折行即切汉堡）：
// 已登录时右侧依次显示消息按钮（气泡图标 + 未读角标，2026-10-13 补）与头像 → 下拉个人菜单。
// 桌面横向导航仍在 layout.tsx 渲染，由 CSS 按断点各自显隐（2026-09-26 张老师要求）。

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { LoginLink } from "./LoginLink";
import { IconAdmin, IconGear, IconLogout, IconPerson, IconUpload } from "./MenuIcons";
import { BubbleIcon } from "./SendMessageButton";
import { openGlobalSearch } from "./GlobalSearch";
import { pollWhenMobile, useUnreadMessages } from "./useUnreadMessages";
import { SystemText } from "./SystemText";
import { DefaultAvatar } from "./DefaultAvatar";
import { AvatarImg } from "./AvatarImg";
import { useVsNewHint } from "./VsNewHint";
import { usePracticeLive } from "./PracticeNavHint";
import { isManager } from "@/lib/config";
import { useLocale, useT } from "./LocaleProvider";
import { MobileLangItems, type LangOrigins } from "./LangMenu";

export interface MobileNavUser {
  uid: number;
  displayName: string;
  avatarUrl: string;
  /** 头像原图 URL（mid 档 WebP 缺档 onError 回退目标，2026-11-13） */
  avatarOrigUrl: string;
  /** 无头像时军衔制默认头像用：用户性别 + 是否默认图（2026-11-11） */
  avatarSex: number;
  avatarIsDefault: boolean;
  /** 用户角色（USER_ROLE）：isManager 才显示管理后台入口 */
  role: number;
}

/** 站内主导航（与桌面 #header_nav 前八项一致；/titles 项文案随称号体系切换，见渲染处）
 *  loginOnly：登录态才显示（2026-11-11「对决」入口，/vs 页本身有登录门槛）
 *  zhOnly：仅中文站显示（2026-12-09 张老师定：英文站 header 导航隐藏 Tutorials / Downloads，
 *  与桌面 layout.tsx 同口径；页面本身与 footer 链接保留） */
const SITE_LINKS: { href: string; label: string; loginOnly?: boolean; zhOnly?: boolean }[] = [
  { href: "/", label: "首页" },
  { href: "/ranking", label: "排行" },
  { href: "/video", label: "录像" },
  { href: "/online", label: "练习" },
  // 比赛（/tournaments，2026-11-13 张老师需求公开页）；2026-11-28 张老师定：
  // 不再按比赛状态变色，与其他导航项同色
  { href: "/tournaments", label: "比赛" },
  { href: "/vs", label: "胜负", loginOnly: true },
  { href: "/bbs", label: "论坛" },
  { href: "/page/guide", label: "教程", zhOnly: true },
  { href: "/titles", label: "" }, // 军衔/称号（SystemText 动态）
  { href: "/records", label: "纪录" },
  { href: "/page/download", label: "下载", zhOnly: true },
];

function useOutsideClose(onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    function onDoc(e: MouseEvent | TouchEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("touchstart", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("touchstart", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);
  return ref;
}

export function MobileNav({
  user,
  langOrigins,
}: {
  user: MobileNavUser | null;
  /** 语言菜单跳转目标（服务端按当前 Host 算好传入，见 lib/i18n/core.ts siteOriginsFor） */
  langOrigins: LangOrigins;
}) {
  const t = useT();
  const locale = useLocale();
  const [siteOpen, setSiteOpen] = useState(false);
  const [userOpen, setUserOpen] = useState(false);
  const siteRef = useOutsideClose(() => setSiteOpen(false));
  const userRef = useOutsideClose(() => setUserOpen(false));
  // 未读消息角标：与桌面 MessageBadge 共享轮询（移动端只在 ≤768px 轮询）。
  // 未登录不发任何 /api/message* 请求（2026-11-10：此前未登录也挂载即连 SSE 白打 401）
  const unread = useUnreadMessages(pollWhenMobile, user !== null);
  // 「对决」新功能绿字（2026-11-12 00:00 张老师改版）：未看过对决页的用户「对决」
  // 显示 active 绿；移动端无 hover，点进对决页时计入 localStorage 后不再变绿。
  // 2026-11-19 上线满一周整体下线——详见 VsNewHint.tsx
  const [vsNew, dismissVsNew] = useVsNewHint();
  // 「练习」绿字（2026-11-30 张老师定「全站有人练习就绿，所有登录用户可见」）：轮询
  // /api/watch/online-count，count>0 挂 .nav_practice_live。桌面导航（>960）隐藏本组件时
  // 不重复轮询——usePracticeLive 接受 matchMedia 谓词，只有半移动/移动断点才真正发请求。
  // 游客 enabled=false 不轮询（整页缓存页不为本指示器引入客户端行为）
  const practiceLive = usePracticeLive(user !== null, pollWhenMobile);
  // 路由切换后收起菜单：渲染期对比上次 pathname（软导航即视为已离开菜单，
  // 不用 useEffect——项目 react-hooks/set-state-in-effect 规则禁止 effect 内同步 setState）
  const pathname = usePathname();
  const [lastPath, setLastPath] = useState(pathname);
  if (pathname !== lastPath) {
    setLastPath(pathname);
    setSiteOpen(false);
    setUserOpen(false);
  }

  function toggleSite() {
    setUserOpen(false);
    setSiteOpen((v) => !v);
  }
  function toggleUser() {
    setSiteOpen(false);
    setUserOpen((v) => !v);
  }

  return (
    <div id="mobile_nav">
      <div className="mn_item" ref={siteRef}>
        <button
          type="button"
          className={"mn_burger" + (siteOpen ? " open" : "")}
          aria-label={t("菜单")}
          aria-expanded={siteOpen}
          onClick={toggleSite}
        >
          <span />
        </button>
        {siteOpen && (
          <ul className="mn_menu">
            {/* 搜索（2026-11-30 张老师需求）：桌面导航搜索图标在移动版折进本菜单，
                点击收菜单并弹出全局搜索浮窗（无键盘场景无 / # 快捷键，只有点按入口） */}
            <li>
              <button
                type="button"
                className="mn_search_btn"
                onClick={() => {
                  setSiteOpen(false);
                  openGlobalSearch("all");
                }}
              >
                <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" aria-hidden="true">
                  <circle cx="9" cy="9" r="5.6" />
                  <path d="M17 17l-4.1-4.1" />
                </svg>
                {t("搜索")}
              </button>
            </li>
            {SITE_LINKS.filter((l) => (!l.loginOnly || user) && (!l.zhOnly || locale === "zh")).map((l) => (
              <li key={l.href}>
                {/* /titles 文案随观看者称号体系切换（军衔/称号）；
                    /vs「对决」未看过时挂绿字 class，点击计入 localStorage（移动端无 hover）。
                    /tournaments「比赛」2026-11-28 起不再按状态变色，与其他项同色。
                    /online「练习」全站有人练习时挂 .nav_practice_live（2026-11-30，仅登录态） */}
                <Link
                  prefetch={false}
                  href={l.href}
                  className={
                    l.href === "/vs" && vsNew ? "vs_new_hint"
                    : l.href === "/online" && practiceLive ? "nav_practice_live"
                    : undefined
                  }
                  onClick={l.href === "/vs" ? dismissVsNew : undefined}
                >
                  {l.href === "/titles" ? <SystemText /> : t(l.label)}
                </Link>
              </li>
            ))}
            {!user && (
              <li>
                <LoginLink>{t("登录")}</LoginLink>
              </li>
            )}
            {/* 语言入口（2026-12-09 i18n）：移动版无 hover，header 地球标记隐藏，
                入口折进本菜单末尾（简体中文 / English，跨域名跳转同路径） */}
            <MobileLangItems origins={langOrigins} />
          </ul>
        )}
      </div>
      {user && (
        <div className="mn_item">
          <Link prefetch={false} href="/message" className="mn_msg_btn" aria-label={t("消息")}>
            <BubbleIcon />
            {unread > 0 && <sup className="mn_msg_badge">{unread}</sup>}
          </Link>
        </div>
      )}
      {user && (
        <div className="mn_item" ref={userRef}>
          <button
            type="button"
            className="mn_avatar_btn"
            aria-label={t("用户菜单")}
            aria-expanded={userOpen}
            onClick={toggleUser}
          >
            {/* 无头像：军衔制下按性别给军装默认头像（顶栏位走 mid 档），旧版称号仍 no.jpg（2026-11-11） */}
            {user.avatarIsDefault ? (
              <DefaultAvatar sex={user.avatarSex} size="mid" className="mn_avatar" />
            ) : (
              <AvatarImg
                src={user.avatarUrl}
                fallback={user.avatarOrigUrl}
                className="mn_avatar"
                alt=""
              />
            )}
          </button>
          {userOpen && (
            <ul className="mn_menu mn_user_menu">
              <li>
                <Link prefetch={false} href={`/user/${user.uid}`}>
                  <IconPerson />
                  {t("个人主页")}
                </Link>
              </li>
              <li>
                <Link prefetch={false} href="/video/upload">
                  <IconUpload />
                  {t("上传录像")}
                </Link>
              </li>
              <li>
                <Link prefetch={false} href="/account">
                  <IconGear />
                  {t("账户设置")}
                </Link>
              </li>
              {isManager(user.role) && (
                <li>
                  <Link prefetch={false} href="/admin">
                    <IconAdmin />
                    {t("管理后台")}
                  </Link>
                </li>
              )}
              <li>
                <a href="/api/auth/logout">
                  <IconLogout />
                  {t("退出登录")}
                </a>
              </li>
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
