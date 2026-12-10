// 账号中心 · 修改密码（移植 views/account/password）

import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { getSession } from "@/lib/auth";
import { AccountHeader } from "@/components/AccountHeader";
import { PasswordForm } from "@/components/AccountForms";
import { UserPanel } from "@/components/UserCard";
import { getI18n } from "@/lib/i18n/server";

export const dynamic = "force-dynamic";
// 页面标题随语言（2026-12-09 i18n）：静态 metadata 导出无法按请求 Host 切换，改为 generateMetadata
export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t("修改密码") };
}

export default async function AccountPasswordPage() {
  const session = await getSession();
  if (!session) redirect("/account/login");

  return (
    <div id="page" className="two_columns">
      <ul id="account_password">
        <li className="main">
          <div className="box">
            <AccountHeader active="password" />
            <PasswordForm />
          </div>
        </li>
        <li className="sidebar">
          {/* 与 /account 侧栏同款标准玩家卡片（hideRadar：卡片下只放玩家卡片，2026-10-25） */}
          <UserPanel userId={session.uid} cardId="account_user_card" hideRadar />
        </li>
      </ul>
    </div>
  );
}
