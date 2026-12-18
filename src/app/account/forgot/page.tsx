// 忘记密码（申请重置链接）
import Link from "next/link";
import { getI18n } from "@/lib/i18n/server";
import { ForgotForm } from "@/components/PasswordForms";

// 页面标题随语言（2026-12-10 i18n）：静态 metadata 导出无法按请求切换，改为 generateMetadata
export async function generateMetadata() {
  const { t } = await getI18n();
  return { title: t("忘记密码") };
}

export default async function ForgotPage() {
  const { t } = await getI18n();
  return (
    <div id="page" className="main">
      <div className="box text">
        <h1>{t("忘记密码")}</h1>
        <p>{t("输入注册时使用的邮箱，系统会发送一封含重置链接的邮件。")}</p>
        <p className="gray">
          {t("如果您尚未绑定邮箱，请通过")}
          <Link href="/bbs/1187">{t("QQ群")}</Link>
          {t("向管理员求助。")}
        </p>
        <ForgotForm />
      </div>
    </div>
  );
}
