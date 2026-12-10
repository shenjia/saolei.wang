"use client";

import { useT } from "@/components/LocaleProvider";

// 旁观页标题行「已观看x分钟，活跃值+N」徽标（2026-11-30 张老师定：放在「正在练习初级」后面，
// 用圆角矩形包裹）。数据由 LiveWatch 采集 effect 维护：
//   watchedMin = 本页本次观看累计看满的分钟数（前台有焦点且玩家在练习中，每满 1 分钟 +1）
//   actGained  = 已真实上报的分钟数（过客户端去重闸、自己看自己不计的都不计，与落库口径一致）
// <1 分钟不渲染（标题行保持干净）；右下角「N人正在旁观」徽标（LiveViewersBadge）各司其职。
// 配色沿用练习页「活跃+N」：x 亮灰 #b1b1a4、N 绿 #a6e22e。
// 封顶态（服务端 capped 或 today≥300）：N 后缀「（今日已达上限）」暗灰。

export function LiveWatchedBadge({ watchedMin, actGained, capped }: { watchedMin: number; actGained: number; capped?: boolean }) {
  const t = useT();
  if (watchedMin < 1) return null;
  // x / +N 是带样式的 span → 按段翻译（中文站逐字节不变）；英文语序相同
  return (
    <span className="live_watched_badge" aria-live="polite">
      {t("已观看")}<span className="lwb_x">{watchedMin}</span>{t("分钟，活跃值")}<span className="lwb_n">+{actGained}</span>
      {capped ? <span className="lwb_cap">{t("（今日已达上限）")}</span> : null}
    </span>
  );
}
