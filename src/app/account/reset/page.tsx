// 重置密码（邮件链接落地页）
import Link from "next/link";
import { getI18n } from "@/lib/i18n/server";
import { ResetForm } from "@/components/PasswordForms";

// 页面标题随语言（2026-12-10 i18n）：静态 metadata 导出无法按请求切换，改为 generateMetadata
export async function generateMetadata() {
  const { t } = await getI18n();
  return { title: t("重置密码") };
}

export default async function ResetPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  const token = sp.token ?? "";
  return (
    <div id="page" className="main">
      <div className="box text">
        <h1>重置密码</h1>
        {token ? (
          <ResetForm token={token} />
        ) : (
          <p>
            链接无效。
            <Link href="/account/forgot">重新申请</Link>
          </p>
        )}
      </div>
    </div>
  );
}
