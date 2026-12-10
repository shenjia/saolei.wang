// 注册页：注册必读（2008 版六条）+ 注册表单（2013 版 RegisterForm 字段）
// 已登录用户直接回首页；表单行为见 components/RegisterForm.tsx
// 多语言（2026-12-10 英文站注册）：标题/注册必读经 t()，中文站渲染结果与改造前逐字一致

import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import RegisterForm from "@/components/RegisterForm";
import { getI18n } from "@/lib/i18n/server";
import { countryOptions } from "@/lib/countries";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  // 页面标题随语言（中文站「注册」不变；英文站 Register）
  const { t } = await getI18n();
  return { title: t("注册（页面标题）") };
}

export default async function RegisterPage() {
  const { t, locale } = await getI18n();
  const session = await getSession();
  if (session) redirect("/");

  return (
    <div id="page" className="main">
      <div id="account_register" className="box">
        <h1>{t("注册")}</h1>

        {/* 注册必读：2008 版 Player/Register.asp，2026-10-25 删录像格式/审核两条 */}
        <div className="rules">
          <ol>
            <li>
              <b>{t("必须使用")}</b>
              <em>{t("真实姓名")}</em>
              <b>{t("注册，每人只能注册一个用户。")}</b>
            </li>
            <li>
              <b>{t("未用实名注册者所上传录像，一律不审核通过。")}</b>
            </li>
            <li>{t("如发现注册信息不实，管理员有权封停或删除该用户。")}</li>
            <li>{t("如发现用户伪造录像，将立刻删除该用户所有信息。")}</li>
          </ol>
        </div>

        {/* 国家列表服务端算好传入：客户端与服务端的 CLDR 版本不同，客户端自算会水合不匹配 */}
        <RegisterForm countryOptions={countryOptions(locale)} />
      </div>
    </div>
  );
}
