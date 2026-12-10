"use client";

// 用户主页大徽章区（Phase 5 双体系）
// 军衔制：大号盾形徽章 + 军衔名（原样）；旧版称号：大号彩字（无徽章）。

import Link from "next/link";
import { RankBadge } from "./RankBadge";
import { useTitleSystem } from "./TitleSystemProvider";
import { useT, useLocale } from "./LocaleProvider";

export function RankLabel({
  militaryTitle,
  militaryColor,
  classic,
}: {
  /** 军衔制称号名与其配色（TITLE_COLORS） */
  militaryTitle: string;
  militaryColor: string;
  /** 旧版称号备选（null 回退军衔制） */
  classic: { name: string; color: string } | null;
}) {
  const { system } = useTitleSystem();
  // 称号名随语言（2026-12-09 i18n）。军衔名：中文站原中文；
  // 英文站本处（大徽章旁）显示**全称**（2026-12-10 张老师定）——与列表/徽章处的缩写
  // （rankAbbr，12-09 定）不同口径：大徽章旁有 120px 宽，全称更庄重也更易读。
  // 本组件仅用户主页使用，不影响别处的缩写。
  const t = useT();
  const locale = useLocale();
  // 英文全称三个单词的（Private First/Second/Third Class）在 120px 宽里 12px 仍放不下
  // （实测 Private Second Class @12px = 122px）→ 加标记类由 CSS 再缩一档（张老师：
  // 「三个单词的可以考虑缩小点字体」）。按**词数**判定而不是写死名单，日后再有长名自动适用
  const fullName = t(militaryTitle);
  const longName = locale === "en" && fullName.trim().split(/\s+/).length >= 3;
  return (
    <Link href="/titles" title={t("称号体系")}>
      {system === "c" && classic ? (
        // 2026-10-18 张老师要求：旧称号字号至少 1.5 倍（26→40px），与 72px 大徽章视觉平衡
        <span
          className="rank_name rank_classic_name"
          style={{ color: classic.color, fontSize: 40, fontWeight: "bold", lineHeight: 1.2, display: "block" }}
        >
          {t(classic.name)}
        </span>
      ) : (
        <>
          <RankBadge title={militaryTitle} size={72} />
          <span
            className={longName ? "rank_name rank_name_long" : "rank_name"}
            style={{ color: militaryColor }}
          >
            {fullName}
          </span>
        </>
      )}
    </Link>
  );
}
