// 更新历史（移植 2008 版 History/2006-2008.asp；2026-11-02 起落库 site_update 表，
// 后台 /admin/updates 可编辑，本页只读渲染）
// 约定：① 年份从新到旧排列；② 每年内部按日期倒序（最新在前）；
//       ③ 今后任何重大新功能上线，都必须在此登记一条，保持历史完整。
// 英文版（2026-12-16）：读 content_en 英文存档（后台登记中文后 AI 自动翻译），
// 空则回落中文原文（localizedText，与比赛规则英文版同例——只在渲染层调）。
import { getI18n } from "@/lib/i18n/server";
import { localizedText } from "@/lib/i18n/core";
import { getSiteUpdatesByYear } from "@/lib/site-updates";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const { t } = await getI18n();
  return { title: t("更新历史") };
}

export default async function HistoryPage() {
  const [{ locale, t }, YEARS] = await Promise.all([getI18n(), getSiteUpdatesByYear()]);
  return (
    <div id="page" className="main">
      <div className="box text">
        <h1>{t("更新历史")}</h1>
        {YEARS.map(([year, items]) => (
          <div className="hist_year_block" key={year}>
            {/* 2026-10-15 张老师要求：每个年度做成筛选器样式（金色 + 下方细线），
                用 h2 保留文档层级，样式由 globals.css 的 .hist_year 接管 */}
            <h2 className="hist_year">{locale === "en" ? year : `${year}年`}</h2>
            {items.map((it) => (
              <p key={it.id}>
                <em>{it.date}</em>　{localizedText(locale, it.content, it.contentEn)}
              </p>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
