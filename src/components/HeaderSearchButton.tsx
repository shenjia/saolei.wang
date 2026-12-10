"use client";

// 桌面导航搜索图标（2026-11-30 张老师需求）：放在消息对话气泡左边（未登录时
// 在「登录」左边），点击激活全局搜索浮窗（同按 /）；hover 图标下方出深灰气泡
// 提示「按 / 全局搜索，按 # 搜索玩家」——气泡语言同 flop 旧版播放器提示
// （#3d3d38 底 / #b1b1a4 字，在按钮正下方，::before 透明桥防 6px 间隙掉 hover）。
// 移动版（≤960）本组件随桌面导航整体隐藏，入口折进 MobileNav 菜单。

import { openGlobalSearch } from "./GlobalSearch";
import { useT } from "./LocaleProvider";

export function HeaderSearchButton() {
  const t = useT();
  return (
    <span className="gs_nav_host">
      <button
        type="button"
        className="gs_nav_btn"
        aria-label={t("搜索")}
        title={t("搜索")}
        onClick={() => openGlobalSearch("all")}
      >
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" aria-hidden="true">
          <circle cx="9" cy="9" r="5.6" />
          <path d="M17 17l-4.1-4.1" />
        </svg>
      </button>
      <span className="nav_bubble" role="tooltip">
        {/* 文字 + 高亮按键混排：按 <b> 边界拆成纯文本片段分别翻译，JSX 结构不动 */}
        {t("按")} <b className="gs_key">/</b> {t("全局搜索，按")} <b className="gs_key">#</b> {t("搜索玩家")}
      </span>
    </span>
  );
}
