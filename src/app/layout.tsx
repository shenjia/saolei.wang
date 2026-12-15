import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import "./globals.css";
import "./pull-to-refresh.css";
import { getSession } from "@/lib/auth";
import { getHeaderUser } from "@/lib/usercard";
import { LoginLink } from "@/components/LoginLink";
import { LoginModal } from "@/components/LoginModal";
import { MessageBadge } from "@/components/MessageBadge";
import { HeaderSearchButton } from "@/components/HeaderSearchButton";
import { IconAdmin, IconGear, IconLogout, IconPerson, IconUpload } from "@/components/MenuIcons";
import { MobileNav } from "@/components/MobileNav";
import { DefaultAvatar } from "@/components/DefaultAvatar";
import { AvatarImg } from "@/components/AvatarImg";
import { ScrollReset } from "@/components/ScrollReset";
import { PullToRefresh } from "@/components/PullToRefresh";
import { SystemText } from "@/components/SystemText";
import { ToastHost } from "@/components/Toast";
import { LiveNotifyHost } from "@/components/LiveNotifyHost";
import { InlineScript } from "@/components/InlineScript";
import { ConfirmHost, ImageLightboxHost } from "@/components/Confirm";
import { GlobalSearch } from "@/components/GlobalSearch";
import TrackPageView from "@/components/TrackPageView";
import { isManager } from "@/lib/config";
import { TitleSystemProvider } from "@/components/TitleSystemProvider";
import { GenderPrefProvider } from "@/components/GenderPrefProvider";
import { resolveTitleSystem, getThunderKingId } from "@/lib/title-system";
import { getOpenmsLink } from "@/lib/openms";
import { OpenmsConsentModal } from "@/components/OpenmsConsentModal";
import { BotChallengeGate } from "@/components/BotChallengeGate";
import { VsNavLink } from "@/components/VsNewHint";
import { PracticeNavLink } from "@/components/PracticeNavHint";
import { getI18n } from "@/lib/i18n/server";
import { SITE_ORIGIN } from "@/lib/i18n/core";
import { LocaleProvider } from "@/components/LocaleProvider";
import { LangMenu } from "@/components/LangMenu";

export async function generateMetadata(): Promise<Metadata> {
  // 站点标题模板/描述随语言（2026-12-09 i18n）：语言按请求 Host 判定
  // （minesweepers.cn → en）。中文站取值与改造前逐字一致（t 在 zh 下原样返回）。
  const { t } = await getI18n();
  const siteName = t("扫雷网 Saolei.wang");
  return {
    /* 站点标题模板（2026-10-15 张老师要求）：所有子页面统一「XXX | 扫雷网 Saolei.wang」 */
    title: {
      default: siteName,
      template: `%s | ${siteName}`,
    },
    description: t("扫雷网——扫雷玩家的家园，录像排行、成绩认证、雷界快讯"),
    /* favicon 按环境切换（2026-11-11 张老师要求）：本地 dev（localhost/dev.saolei.wang，
       两者同为本机 launchd 的 next dev:3100，NODE_ENV=development）用绿色徽章版，
       生产（蓝绿双槽 next start，NODE_ENV=production）保持原版黑徽章。
       原文件约定图标（src/app/icon.svg / favicon.ico）无法按环境切换，已移至 public/
       改由 metadata.icons 控制；Safari 不支持 SVG favicon，补 32px PNG 兜底。 */
    icons:
      process.env.NODE_ENV === "development"
        ? {
            icon: [
              { url: "/icons/icon-dev-32.png", sizes: "32x32", type: "image/png" },
              { url: "/icons/icon-dev.svg", type: "image/svg+xml" },
            ],
          }
        : {
            icon: [
              { url: "/icon.svg", type: "image/svg+xml" },
              { url: "/favicon.ico", sizes: "any" },
            ],
          },
  /* iOS 无元素全屏 API（/online 全屏按钮在该环境走伪全屏退化）——
     唯一真隐藏 Safari 地址栏的途径：添加到主屏幕后以 standalone 打开 */
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: t("扫雷网"),
  },
  /* Next 16 对 appleWebApp.capable 只生成标准化的 mobile-web-app-capable
     （2026-10-14 生产 HTML 实证），不生成 iOS legacy 的 apple- 版本；
     iOS 16.4–18 的 Safari 判「从主屏幕图标打开是否全屏」只认 legacy meta
     或 manifest 的 display:standalone——不补这颗，用户照引导添加主屏幕后
     依旧带地址栏（iOS 26 起系统默认即以 web app 打开，无需此条） */
  other: {
    "apple-mobile-web-app-capable": "yes",
  },
  };
}

export default async function RootLayout({ children }: LayoutProps<"/">) {
  // 语言（2026-12-09 i18n）：按请求 Host 判定（minesweepers.cn → en）；<html lang>、
  // 全站文案、客户端组件上下文都由它驱动。origins＝语言菜单「切到某语言后去哪」
  const { locale, t, origins } = await getI18n();
  const session = await getSession();
  // 称号体系（2026-10-17 Phase 5）：跟随观看者——未登录/未设置固定军衔制；
  // 雷界第一人一并算好注入（旧体系「雷帝」渲染判定，缓存 60s）
  const [titleSystem, thunderKingId] = await Promise.all([
    resolveTitleSystem(session?.uid),
    getThunderKingId(),
  ]);
  const me = session ? await getHeaderUser(session.uid) : null;
  const displayName = me?.chineseName || session?.username || "";
  const avatarUrl = me?.avatarUrl || "/images/player/no.jpg";
  // 开源扫雷网同步征求（2026-11-07）：绑定且未表态才弹提醒条（主键点查，未绑定用户 null 零成本）
  const openmsLink = session ? await getOpenmsLink(session.uid) : null;
  return (
    <html lang={locale === "en" ? "en" : "zh-CN"}>
      <head>
        {/* 手机「桌面版网站」视口钉定（2026-10-28 张老师实测：新版 Chrome Android 桌面
            模式不再强制 980 虚拟视口——顶栏汉堡实证其视口为窗口宽 ~390-850，媒体查询
            永远命不中桌面断点，全形态单列）。判定「桌面 UA + 手机小屏（短边 <500）」
            时把 viewport 钉到 width=980：页面按 980 桌面版式渲染、整页缩放、可捏合
            放大细看。桌面浏览器本就无视 viewport meta（对 PC 零影响）；移动模式 UA
            带 Mobi/Android 直接跳过维持响应式；平板短边 ≥500 不动（两列 878 也放不下
            700-900 的折叠屏内屏，留给 769~960 单列带）。⚠️ Next 16 的 viewport meta
            是 hydration 后异步插入的（Probe 实证 readyState=complete 时仍只有本脚本
            建的那颗，其后 device-width 才落地并以后位胜出）——必须用 MutationObserver
            盯 <head>，任何时刻出现的 viewport meta 都钉成 980，不能只靠
            DOMContentLoaded 一锤子买卖。 */}
        <InlineScript
          html={`(function(){try{if(/Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent))return;if(Math.min(screen.width,screen.height)>=500)return;var pin=function(){var m=document.querySelectorAll('meta[name="viewport"]'),c=0;for(var i=0;i<m.length;i++){if(m[i].getAttribute("content")!=="width=980")m[i].setAttribute("content","width=980");c++}return c};if(!pin()){var n=document.createElement("meta");n.setAttribute("name","viewport");n.setAttribute("content","width=980");(document.head||document.documentElement).appendChild(n)}var mo=new MutationObserver(function(){pin()});mo.observe(document.head||document.documentElement,{childList:true,subtree:true});if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",pin)}catch(e){}})();`}
        />
        <link rel="stylesheet" href="/styles/legacy-2013.css" />
      </head>
      <body className={locale === "en" ? "en" : undefined}>
      {/* 语言上下文包裹全站（2026-12-09 i18n）：客户端组件经 useT() 取译文 */}
      <LocaleProvider locale={locale}>
      {/* 性别显示偏好上下文（2026-12-12 张老师需求）：观看者维度——军衔体系同机制，
          layout 按登录用户 user.gender_icon 注入（默认 true=图标）；客户端 localStorage
          覆盖广播，GenderMark 全站所有性别标记按此渲染（关=GG / MM 下标（sprite 原色 蓝/红）） */}
      <GenderPrefProvider value={me?.genderIcon ?? true}>
      {/* 称号体系上下文包裹全站（2026-10-18 提升：导航「军衔/称号」等 header 内文案也要跟随切换） */}
      {/* 英文站强制军衔体系（2026-12-09 张老师定）：不显示人神界 2008 版，偏好开关一并隐藏 */}
      <TitleSystemProvider value={{ system: locale === "en" ? "m" : titleSystem, thunderKingId }}>
        <div id="header">
          <div className="wrapper">
            <div className="logo">
              {/* 首页 logo 恢复默认预取（2026-12-15）：目标 / 有 (home)/loading.tsx 骨架边界，
                  本版 Next 对带 loading 边界的动态页只预取「layout→loading 边界」的壳且该边界按
                  static 周期（5min）复用——点击时骨架从客户端缓存即时上屏，数据再走服务端流式。
                  无 loading 边界的页面默认预取会被整页跳过，故其余导航链接维持 prefetch={false} 不动 */}
              <Link href="/">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img className="logo_icon" src="/icon.svg" alt="" width={26} height={26} />
                {/* 站名：zh＝「扫雷网」+ 域名小字 Saolei.wang；en＝单行 Saolei.wang
                    （2026-12-10 12:04 张老师：备案期间 en 下不应出现第二个 saolei.wang——
                    t("扫雷网") en 词典已是 Saolei.wang，域名启用后恢复 Minesweepers.cn 单行） */}
                {locale === "en" ? (
                  <h1>{t("扫雷网")}</h1>
                ) : (
                  <>
                    <h1>{t("扫雷网")}</h1>
                    <h2>Saolei.wang</h2>
                  </>
                )}
              </Link>
            </div>
            <div className="nav">
              <ul id="header_nav">
                <li>
                  <Link href="/">{t("首页")}</Link>
                </li>
                <li>
                  <Link href="/ranking">{t("排行")}</Link>
                </li>
                <li>
                  <Link href="/video">{t("录像")}</Link>
                </li>
                {/* 比赛入口（2026-11-13 张老师需求）：公开页，未登录可看（报名需登录）。
                    2026-11-28 张老师定：不再按比赛状态变色（原进行中绿/未开始金下线），
                    与其他导航项同色 */}
                <li>
                  <Link prefetch={false} href="/tournaments">
                    {t("比赛")}
                  </Link>
                </li>
                {/* 练习（2026-11-30 张老师定「全站有人练习就绿，所有登录用户可见；游客走
                    整页缓存不变」）：登录态挂 PracticeNavLink 轮询 /api/watch/online-count，
                    count>0 即绿；游客渲染普通 Link，零客户端 JS、不破缓存 */}
                <li>
                  {session ? <PracticeNavLink /> : <Link prefetch={false} href="/online">{t("练习")}</Link>}
                </li>
                {/* 对决入口（2026-11-11）：登录态才显示（/vs 页本身有登录门槛）。
                    新功能绿字（2026-11-12 00:00 张老师改版）：未看过对决页的用户
                    「对决」默认 active 绿，hover 一次计入 localStorage 后不再变绿，
                    2026-11-19 上线满一周整体下线——详见 VsNewHint.tsx */}
                {session && (
                  <li>
                    <VsNavLink />
                  </li>
                )}
                <li>
                  <Link prefetch={false} href="/bbs">{t("论坛")}</Link>
                </li>
                {/* 教程 / 下载：英文站 header 导航不显示（2026-12-09 张老师定）——两项都是中文
                    内容为主的页面；页面本身与 footer 链接保留，仍可直接访问 */}
                {locale === "zh" && (
                  <li>
                    <Link prefetch={false} href="/page/guide">{t("教程")}</Link>
                  </li>
                )}
                <li>
                  <Link prefetch={false} href="/titles">
                    <SystemText />
                  </Link>
                </li>
                <li>
                  <Link prefetch={false} href="/records">{t("纪录")}</Link>
                </li>
                {locale === "zh" && (
                  <li>
                    <Link prefetch={false} href="/page/download">{t("下载")}</Link>
                  </li>
                )}
                {/* 搜索入口（2026-11-30 张老师需求）：对话气泡左边（未登录时在「登录」
                    左边），点击激活全局搜索浮窗；hover 下方气泡提示快捷键。
                    移动版（≤960）随桌面导航整体隐藏，入口折进 MobileNav 菜单 */}
                <li>
                  <HeaderSearchButton />
                </li>
                {session ? (
                  <>
                    <li>
                      <MessageBadge />
                    </li>
                    <li className="popMenu user_menu">
                      <Link prefetch={false} href={`/user/${session.uid}`} className="um_trigger">
                        {/* 无头像：军衔制下按性别给军装默认头像（顶栏 28-30px 位走 mid 档），旧版称号仍 no.jpg（2026-11-11）；
                            有头像走 mid 档 WebP，缺档 onError 回退原图（2026-11-13 35193 破图教训） */}
                        {me?.avatarIsDefault ? (
                          <DefaultAvatar sex={me.sex} size="mid" className="um_avatar" />
                        ) : (
                          <AvatarImg
                            src={avatarUrl}
                            fallback={me?.avatarOrigUrl ?? "/images/player/no.jpg"}
                            className="um_avatar"
                            alt=""
                          />
                        )}
                        <span className="um_name">{displayName}</span>
                        {/* 顶栏人名是自己，不挂玩家名气泡（2026-10-29 张老师要求） */}
                      </Link>
                      <ul className="menu">
                        <li>
                          <Link prefetch={false} href={`/user/${session.uid}`}>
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
                        {isManager(session.role) && (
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
                    </li>
                  </>
                ) : (
                  <li>
                    <LoginLink>{t("登录")}</LoginLink>
                  </li>
                )}
              </ul>
            </div>
            {/* 半移动/移动版（≤960px）导航：三横线菜单 + 登录头像；桌面由 CSS 隐藏 */}
            <MobileNav
              langOrigins={origins}
              user={
                session
                  ? {
                      uid: session.uid,
                      displayName,
                      avatarUrl,
                      avatarOrigUrl: me?.avatarOrigUrl ?? "/images/player/no.jpg",
                      avatarSex: me?.sex ?? 0,
                      avatarIsDefault: !!me?.avatarIsDefault,
                      role: session.role,
                    }
                  : null
              }
            />
          </div>
        </div>
        {children}
        {openmsLink && openmsLink.consent === 0 && <OpenmsConsentModal />}
        {!session && <LoginModal />}
        {!session && <BotChallengeGate />}
        <ToastHost />
        {/* 全局快捷搜索（2026-11-30 张老师需求）：任意页按 / 弹出遮罩居中搜索框，
            搜玩家/录像/帖子/比赛；未打开时渲染 null，不影响 RSC 缓存。
            登录闸（2026-12-01 张老师需求）：仅登录可用——未登录时打开入口一律
            转弹登录浮窗（LoginModal 同在 !session 时挂载，事件口径 app:login） */}
        <GlobalSearch loggedIn={!!session} />
        {/* 粉丝端「正在练习」通知气泡（2026-11-27 张老师需求）：登录才轮询；
            右下角悬浮、点击新标签旁观、同一场练习只弹一次（页面级，口径见 LiveNotifyHost） */}
        {session && <LiveNotifyHost />}
        <ConfirmHost />
        {/* 论坛正文小图点击看大图（2026-10-27）：事件委托，全站生效（含 admin） */}
        <ImageLightboxHost />
        <Suspense fallback={null}>
          <ScrollReset />
        </Suspense>
        {/* iOS 主屏幕 Web App（standalone）没有系统下拉刷新，全站补一份手势模拟；
            普通 Safari 自动跳过，详见组件注释。纯 effect，无 DOM 输出 */}
        <PullToRefresh />
        {/* 全站访问埋点（/admin 与 /api 由 track API 拒绝） */}
        <TrackPageView />
        <div id="footer">
          <div className="wrapper">
            {/* 版权行走整句翻译（2026-12-09 i18n）：中文站渲染结果与改造前逐字符一致。
                语言入口（2026-12-09 张老师需求）：地球标记在 footer 的 copyright 左侧，hover 出菜单
                （简体中文 / English）；点选跨域名跳转到对应语言的站点（同路径同参数）。
                ≤960 移动版无 hover，入口折进 MobileNav 菜单（见 MobileNav.tsx） */}
            <p className="footer-meta">
              <LangMenu locale={locale} origins={origins} />
              {t("Copyright © {year} 扫雷网Saolei.wang", { year: new Date().getFullYear() })}
            </p>
            <p className="footer-nav">
              <Link prefetch={false} href="/page/about">{t("关于本站")}</Link> ·{" "}
              <Link prefetch={false} href="/page/history">{t("更新历史")}</Link> ·{" "}
              <Link prefetch={false} href="/team">{t("管理团队")}</Link> ·{" "}
              <Link prefetch={false} href="/page/donate">{t("提供赞助")}</Link> ·{" "}
              <Link prefetch={false} href="/page/api">{t("开放API")}</Link>
              {/* ICP 备案链接（2026-12-09 张老师定：英文版页脚也显示；
                  2026-12-15 张老师定：英文版（minesweepers.cn）用 -2 号，中文站保持 -1 号） */}
              {" "}·{" "}
              <a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">
                {locale === "en" ? "陕ICP备19026089号-2" : "陕ICP备19026089号-1"}
              </a>
            </p>
          </div>
        </div>
      </TitleSystemProvider>
      </GenderPrefProvider>
      </LocaleProvider>
      </body>
    </html>
  );
}
