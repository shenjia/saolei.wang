"use client";

// 称号徽章（双体系渲染，2026-10-17 Phase 5）
// 军衔制（默认）：盾形徽章 + 分级色文字（RankBadge），hover 气泡条件文案；
// 旧版称号（观看者偏好 'c' 且调用方传入 classic 备选时）：2008 版配色纯文字（无徽章），
//   hover 气泡显示旧版条件文案。
// 调用方（服务端）只需在原有 title（军衔）之外补算 classicTitle 传入 alt；
// 未传 alt 时（如后台页面）任何体系下都回退军衔制渲染。
// 2026-12-09 气泡加称号全名并按对应色渲染（「元帅：高级纪录 < 40秒」，张老师要求）：
//   CSS attr() 无法分段着色，气泡改实元素 .tb_tip（视觉口径见 globals.css 同日注）。
//   ⚠️ data-tip 属性保留：宿主 position:relative（span.title[data-tip] 等规则）与
//   gsearch 灭泡规则依赖它；伪元素气泡在含 .tb_tip 的宿主上用 :has() 灭掉，两套不并存。
//   ⚠️ 气泡内称号名用 span + 内联色（TITLE_COLORS / classic.color），不能沿用宿主 em
//   的分级 class——body a.title:hover em.X 提亮规则会波及气泡内同名 em。

import Link from "next/link";
import { TITLE_CLASSES, TITLE_COLORS, titleConditionText } from "@/lib/config";
import { OLD_TITLES } from "@/lib/config";
import { RankBadge } from "./RankBadge";
import { useTitleSystem } from "./TitleSystemProvider";

const CLASSIC_CONDITION: Record<string, string> = Object.fromEntries(
  OLD_TITLES.map((t) => [t.name, t.condition])
);

export function TitleBadge({
  title,
  link = false,
  badgeSize,
  classic,
}: {
  /** 军衔制称号（主渲染；空串=不显示） */
  title: string;
  link?: boolean;
  badgeSize?: number;
  /** 旧版称号备选（{name, color}）——观看者偏好旧体系时改渲染此套；null/未传回退军衔制 */
  classic?: { name: string; color: string } | null;
}) {
  const { system } = useTitleSystem();
  // 旧体系优先：有备选且非「布衣/雷帝」时直接彩字；布衣也显示（灰），只是无徽章
  if (system === "c" && classic) {
    const cond = CLASSIC_CONDITION[classic.name] ?? "";
    const tip = cond ? (
      <span className="tb_tip" aria-hidden="true">
        <span style={{ color: classic.color }}>{classic.name}</span>
        <span className="tb_sep">：</span>
        <span>{cond}</span>
      </span>
    ) : null;
    const inner = (
      <>
        <em style={{ color: classic.color }}>{classic.name}</em>
        {tip}
      </>
    );
    return link ? (
      <Link href="/page/titles" className="title title_classic" target="_blank" prefetch={false} data-tip={cond || undefined}>
        {inner}
      </Link>
    ) : (
      <span className="title title_classic" data-tip={cond || undefined}>
        {inner}
      </span>
    );
  }
  // 军衔制（默认/未提供备选/后台）
  if (!title) return <span className="title"></span>;
  const cls = TITLE_CLASSES[title] ?? "";
  const cond = titleConditionText(title);
  const tip = cond ? (
    <span className="tb_tip" aria-hidden="true">
      <span style={{ color: TITLE_COLORS[title] }}>{title}</span>
      <span className="tb_sep">：</span>
      <span>{cond}</span>
    </span>
  ) : null;
  const inner = (
    <>
      <RankBadge title={title} size={badgeSize} />
      <em className={cls}>{title}</em>
      {tip}
    </>
  );
  return link ? (
    <Link href="/page/titles" className="title" target="_blank" prefetch={false} data-tip={cond || undefined}>
      {inner}
    </Link>
  ) : (
    <span className="title" data-tip={cond || undefined}>
      {inner}
    </span>
  );
}
