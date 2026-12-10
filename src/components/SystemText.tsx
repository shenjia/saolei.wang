"use client";

// 称号体系跟随文案（2026-10-18 张老师要求）：同一处文案随观看者体系切换——
// 军衔制 → m 文案、旧版称号 → c 文案。用于导航「军衔/称号」、排行表头、
// 首页「入伍新兵/新人报到」等；默认 m="军衔" c="称号"。
// 复用 TitleSystemProvider 上下文，切换偏好后即时变化，无需刷新。

import { useTitleSystem } from "./TitleSystemProvider";
import { useT } from "./LocaleProvider";

export function SystemText({ m = "军衔", c = "称号" }: { m?: string; c?: string }) {
  const { system } = useTitleSystem();
  // 双体系文案过翻译（2026-12-09 i18n）：m/c 是中文原文，英文站查词典；
  // 全站 9 处使用点（含自定义 m/c，如「入伍新兵/新人报到」）经此一处自动翻译
  const t = useT();
  return <>{t(system === "c" ? c : m)}</>;
}
