// 首页头条板块（2026-12-12 张老师定，dev 先行）：新闻流之上的固定 9 席精选。
// 候选与排序口径见 queries.ts「首页头条板块」段（TOP30 好成绩 / 3BV 极值录像 /
// SUB50 玩家破纪录 / SUB 标签纪录，综合分=热门录像同款质量系数÷天数^1.2）。
// 行渲染与新闻流完全同款（NewsCellView，SUB 标签/▲/xN 全保留；头条行不参与
// 24h 合并计数，recordTimes24h 恒 0 不显示 xN）；标题尾问号 = 热门录像同款
// star_help + data-tip 规则气泡（朝下弹出、允许多行）。

import type { NewsItem } from "@/lib/queries";
import { NewsCellView } from "./NewsCellView";
import { getI18n } from "@/lib/i18n/server";

export async function HeadlinesBoard({
  items,
  titles,
}: {
  items: NewsItem[];
  /** 行军衔（服务端按 recordNewsExpTime 同新闻流口径评定） */
  titles: string[];
}) {
  const { t } = await getI18n();
  if (!items.length) return null;
  return (
    <div id="headlines" className="box">
      <h2>
        {t("头条")}
        <span
          className="star_help"
          data-tip={t(
            "从首页新闻中精选四类成绩：①各级别时间 / 3BV/s / STNB / IOE 进入全站前 30 名的纪录；②该级别全站 3BV 最大或最小的录像；③高级 SUB50 以内玩家的破纪录；④刷出 SUB 标签（SUB100~SUB30）的高级时间纪录。同人同级别只留综合分最高的一条，按“STNB 质量系数（√(STNB/100)，限 0.7~1.4）÷ 动态天数^1.2”排序取前 9 条：越新、质量越高越占优。"
          )}
        >
          <svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <circle cx="10" cy="10" r="8.4" />
            <path d="M7.6 8a2.5 2.5 0 1 1 3.4 2.33c-.7.28-1 .77-1 1.47v.3" strokeLinecap="round" />
            <circle cx="10" cy="14.6" r="0.9" fill="currentColor" stroke="none" />
          </svg>
        </span>
      </h2>
      <table cellPadding={0} cellSpacing={0} className="table">
        <tbody>
          {items.map((n, i) => (
            <NewsCellView key={n.id} news={n} title={titles[i] ?? ""} rank={i + 1} />
          ))}
        </tbody>
      </table>
    </div>
  );
}
