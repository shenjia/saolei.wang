// 管理团队（移植 2008 版 Team/Index.asp：管理员名单 + 各自审核录像工作量）
// 2026-12-10 张老师要求：成员后显示军衔徽章 + 新增「最近登录」列；整页 i18n
//   （中文原文即词典键，缺键回落中文——zh 站零回归）。

import type { Metadata } from "next";
import { getI18n } from "@/lib/i18n/server";
import { getTeam } from "@/lib/queries";
import { USER_ROLE } from "@/lib/config";
import { AvatarCell, TitleBadge } from "@/components/Cells";
import { formatDate, formatDateEn } from "@/lib/format";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t("管理团队") };
}

export default async function TeamPage() {
  const [team, { t, locale }] = await Promise.all([getTeam(), getI18n()]);
  return (
    <div id="page" className="main">
      <div className="box">
        <h1>{t("管理团队")}</h1>
        <table cellPadding={0} cellSpacing={0} className="table team_table">
          <thead>
            <tr>
              <th>{t("成员")}</th>
              <th>{t("职务")}</th>
              <th>{t("审核录像数")}</th>
              <th>{t("最近登录")}</th>
            </tr>
          </thead>
          <tbody>
            {team.map((m) => (
              <tr key={m.id}>
                <td className="user">
                  <AvatarCell id={m.id} name={m.chineseName} englishName={m.englishName} sex={m.sex} link />
                  {m.title ? (
                    <>
                      {" "}
                      <TitleBadge title={m.title} link />
                    </>
                  ) : null}
                </td>
                <td>{m.role === USER_ROLE.ADMINISTRATOR ? t("站长") : t("管理员")}</td>
                <td>
                  <em>{m.reviewCount}</em>
                </td>
                <td>
                  {/* 从未登录显示 —（与个人主页统计行同口径）；日期格式与侧栏卡片一致（zh=Y年n月j日 / en=Mar 9, 2026） */}
                  {m.lastLoginTime > 0 ? (
                    <em>
                      {locale === "en" ? formatDateEn(m.lastLoginTime, false) : formatDate(m.lastLoginTime, "Y年n月j日")}
                    </em>
                  ) : (
                    "—"
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
