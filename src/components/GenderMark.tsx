"use client";

// 全站性别标记统一出口（2026-12-12 张老师需求：观看者维度偏好，军衔体系同机制）：
// · 观看者偏好「使用图标」（默认）→ legacy .gender ♂/♀ 雪碧图（size："" 14px /
//   "small" 8px / "big" 20px，与旧标记逐字节一致）
// · 观看者在 /account 关闭「使用图标」→ 全站所有玩家的性别标记换
//   GG / MM 文字下标（.gender_txt，语言同录像成绩 NF 小标：小号；配色=性别 sprite 原色 蓝 #61c3d8 / 红 #f92672）
// 偏好走 GenderPrefProvider 上下文（layout 服务端按登录用户 user.gender_icon 注入 +
// localStorage 覆盖广播），SSR 首屏即正确形态、切换即时全站生效。
// titles 页的「（GG）」条件图标是称号条件文案，非性别标记，不走本组件。

import { useT } from "./LocaleProvider";
import { useGenderPref } from "./GenderPrefProvider";
import type { CSSProperties } from "react";

export function GenderMark({
  sex,
  size = "",
  className = "",
  style,
}: {
  sex: number;
  /** "" 14px / "small" 8px / "big" 20px（与 legacy .gender 三档一致） */
  size?: "" | "small" | "big";
  className?: string;
  /** 少数行内场景的自定义间距（后台两表 / admin vs 页）；两种形态都要生效 */
  style?: CSSProperties;
}) {
  const t = useT();
  const icon = useGenderPref();
  if (!icon)
    return (
      <span
        className={`gender_txt ${sex ? "gg" : "mm"}${size === "big" ? " big" : ""}${className ? ` ${className}` : ""}`}
        style={style}
        aria-label={sex ? t("男") : t("女")}
      >
        {sex ? "GG" : "MM"}
      </span>
    );
  return (
    <span
      className={`gender ${sex ? "male" : "female"} ${size}${className ? ` ${className}` : ""}`.trimEnd()}
      style={style}
      aria-label={sex ? t("男") : t("女")}
    />
  );
}
