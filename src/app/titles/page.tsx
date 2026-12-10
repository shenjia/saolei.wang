// 军衔页 /titles（原 /world 雷界生态，2026-09-24 张老师要求改名——页面定位已是军衔体系，world 名不副实）
// 2026-09-23 合并军衔体系页（张老师要求）：
//   上：22+1 级徽章墙（按阶段分组并排，徽章 + 军衔名 + 条件 + 人数；2026-10-16 新增总司令档；
//   2026-11-03 士兵段扩五档：上等兵/一等兵/二等兵/列兵/新兵）
//   右栏：旧版称号（2008～2013）对比
//   （神界全员、雷界军衔分布 Bar 图两个板块同日按张老师要求移除）
// 2026-09-24 张老师要求：顶部统计数字标签移除，页面定位回归「军衔」；
//   徽章卡片可点击进入 /titles/[军衔名] 查看本军衔所有玩家（每页 20 条懒加载）；
//   元帅人数数字金色（与军衔文字同色 #e6db74）
// 2026-10-13 张老师改版：军衔评定由总计时间改为高级时间绝对阈值（SUB 制）；
//   卡片文案两行居中：SUB 条件在上、人数在下（新兵=300+，预备役=无高级成绩），
//   均为亮灰普通文字；人数数字统一亮灰，不对元帅做金色特判
// /page/titles（全站 TitleBadge 链接）302 跳转到本页

import Link from "next/link";
import { getTitleCounts } from "@/lib/queries";
import { getSession } from "@/lib/auth";
import { TitlePrefSwitch } from "@/components/TitlePrefSwitch";
import { OLD_TITLES, TITLE_COLORS, TITLE_CONDITIONS } from "@/lib/config";
import { RankBadge } from "@/components/RankBadge";
import { SystemViewTitle } from "@/components/SystemViewTitle";
import { getI18n } from "@/lib/i18n/server";
import { translateNumbered } from "@/lib/i18n/core";

export const dynamic = "force-dynamic";
export const metadata = { title: "军衔" };

// 按阶段分组（同阶段并排显示；2026-10-16 新增总司令档，帅级行变三卡；
// 2026-11-03 张老师扩档：士兵段五档——上等兵/一等兵/二等兵一行，列兵/新兵一行）
const TITLE_TIERS: string[][] = [
  ["总司令", "大元帅", "元帅"],
  ["大将", "上将", "中将", "少将"],
  ["大校", "上校", "中校", "少校"],
  ["上尉", "中尉", "少尉"],
  ["上士", "中士", "下士"],
  ["上等兵", "一等兵", "二等兵"],
  ["列兵", "新兵"],
  ["预备役"],
];

export default async function TitlesPage() {
  // 2026-12-09 张老师定（英文版）：① 军衔名在本页显示全名（缩写口径的例外）；
  // ② 隐藏人神界板块与体系偏好板块，左栏全宽；③ 整页翻译。
  const { t: tr, locale } = await getI18n();
  const en = locale === "en";
  const [counts, session] = await Promise.all([getTitleCounts(), getSession()]);
  const countMap = new Map(counts.map((c) => [c.title, c.count]));

  return (
    <div id="page" className={en ? "two_columns titles_full" : "two_columns"}>
      <ul id="home">
        <li className="main">
          <div className="box">
            {/* 标题随当前体系高亮：选中=金色、未选=亮灰（SystemViewTitle 客户端组件，2026-10-18 张老师要求） */}
            <SystemViewTitle as="h1" system="m" text="军衔体系" era="（2026版）" />
            <div className="titles_grid">
              {TITLE_TIERS.map((tier) => (
                <div className="tier_row" key={tier[0]}>
                  {tier.map((t) => (
                    <Link href={`/titles/${encodeURIComponent(t)}`} className="title_card" key={t} title={tr("查看{rank}玩家", { rank: tr(t) })}>
                      <RankBadge title={t} size={46} />
                      <div className="name" style={{ color: TITLE_COLORS[t] }}>
                        {tr(t)}
                      </div>
                      <div className="meta">
                        {/* 英文版去掉「共」前缀（张老师 18:00 定），只留 n players；单数用 player（2026-12-09） */}
                        {en ? "" : `${tr("共")} `}<em>{countMap.get(t) ?? 0}</em> {en && (countMap.get(t) ?? 0) === 1 ? "player" : tr("人")}
                      </div>
                      <div className="meta sub">
                        {(() => {
                          const c = TITLE_CONDITIONS[t];
                          if (!c) return null;
                          return c[1] ? (
                            <>{tr(c[0])}<em>{translateNumbered(locale, c[1])}</em></>
                          ) : (
                            <>{tr(c[0])}</>
                          );
                        })()}
                      </div>
                    </Link>
                  ))}
                </div>
              ))}
            </div>
          </div>
        </li>
        {en ? null : (
        <li className="sidebar">
          <div className="box">
            <SystemViewTitle as="h2" system="c" text="人神界体系" era="（2008版）" />
            <table cellPadding={0} cellSpacing={0} className="table full" style={{ fontFamily: "宋体" }}>
              <tbody>
                {OLD_TITLES.map((t) => {
                  // 雷神/雷仙按性别分档：表格里（GG）/（mm）换小性别图标（2026-10-18 张老师要求）；
                  // config 条件文案保留原文——TitleBadge 悬浮 tip 仍用文字形式
                  const m = t.condition.match(/（(GG|mm)）$/);
                  const condText = m ? t.condition.slice(0, m.index) : t.condition;
                  return (
                  <tr key={t.name}>
                    <td
                      className="tac"
                      style={{
                        color: t.color,
                        fontWeight: "bold",
                        whiteSpace: "nowrap",
                        padding: "3px 10px",
                        fontSize: 13,
                        fontFamily: "宋体",
                      }}
                    >
                      {t.name}
                    </td>
                    <td
                      className="tal"
                      style={{
                        whiteSpace: "nowrap",
                        padding: "3px 10px",
                        fontSize: 13,
                        fontFamily: "宋体",
                        color: "#BBBBBB",
                      }}
                    >
                      {condText}
                      {m && (
                        <span
                          className={`gender ${m[1] === "GG" ? "male" : "female"} small`}
                          style={{ marginRight: 0, marginLeft: 2 }}
                        ></span>
                      )}
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {/* Phase 5：体系偏好切换（右栏旧版称号下方；未登录也可切，localStorage 本设备生效） */}
          <TitlePrefSwitch loggedIn={!!session} />
        </li>
        )}
      </ul>
    </div>
  );
}
