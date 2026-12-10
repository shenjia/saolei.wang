// 账号中心表单：修改资料 / 修改密码（移植 forms/ProfileForm、PasswordForm）

"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { AREA_LIST } from "@/lib/config";
import { AvatarUploader } from "./AvatarUploader";
import { toast } from "./Toast";
import { useT, useLocale } from "./LocaleProvider";
import { translateServerMessage } from "@/lib/i18n/core";

// 字段长度限制（移植 UserConfig::INFO_*_LIMIT；2026-09-25 移除自我介绍字段，只保留爱好）
const LIMITS = { qq: 15, nickname: 10, mouse: 30, pad: 30, interest: 50 } as const;

export interface ProfileDefaults {
  country: string; // 国籍（ISO 3166-1 alpha-2；空串按 CN 处理——2026-12-10 张老师：默认中国）
  area: string; // 当前地区（AREA_LIST 内的值；空串 = 未设置/旧多地区值，不修改）
  qq: string;
  nickname: string;
  mouse: string;
  pad: string;
  interest: string;
  birthYear: number;
  birthMonth: number;
  birthDay: number;
}

/** 头像槽位数据（2026-09-24：头像上传并入「修改资料」表单第一行） */
export interface AvatarSlot {
  currentUrl: string;
  pendingUrl?: string | null;
  pendingReason?: string;
  rejected?: { reason: string } | null;
  /** 走默认图时传用户性别：军衔制下按性别显示军装默认头像（2026-11-11），旧版称号仍 currentUrl */
  defaultSex?: number;
}

export function ProfileForm({
  defaults,
  avatarSlot,
  countryOpts,
}: {
  defaults: ProfileDefaults;
  avatarSlot: AvatarSlot;
  /** 国家下拉选项（2026-12-10：服务端用 countryOptions(locale) 算好传入——
   *  Intl.DisplayNames 的服务端/客户端 ICU 版本可能不同，客户端现算会水合不匹配） */
  countryOpts: { code: string; name: string }[];
}) {
                                                                                                              const t = useT();
  // 服务端报错文案是中文模板，英文站显示前经 translateServerMessage 译出（与 LoginPanel 同做法）
  const locale = useLocale();
  const srv = (msg: string) => translateServerMessage(locale, msg);
  const router = useRouter();
  const [form, setForm] = useState(defaults);
  const [submitting, setSubmitting] = useState(false);

  const set = (k: keyof ProfileDefaults) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setForm({ ...form, [k]: e.target.type === "select-one" && k !== "area" && k !== "country" ? parseInt(e.target.value, 10) || 0 : e.target.value });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await fetch("/api/account/profile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // 2026-11-28 张老师：错误一律全局居中红色气泡（与 PasswordForm 同口径，
        // 按钮旁不再渲染错误文字）
        toast(data.error ? srv(data.error) : t("保存失败"), "error");
        return;
      }
      // 2026-11-03 张老师：按钮旁不再显示「保存成功」文字（与居中气泡重复）；
      // 气泡走完停留+淡出（success 1s + 0.36s）后跳回账户设置页
      toast(t("资料已保存"), "success");
      setTimeout(() => router.push("/account"), 1400);
    } finally {
      setSubmitting(false);
    }
  }

  const currentYear = new Date().getFullYear();
  // 1900 是旧站 MSSQL 零值占位年，不提供选择（2026-11-10 与 birth.ts 口径统一）
  const years = Array.from({ length: currentYear - 1901 + 1 }, (_, i) => currentYear - i);
  const months = Array.from({ length: 12 }, (_, i) => i + 1);
  const days = Array.from({ length: 31 }, (_, i) => i + 1);

  return (
    <form id="profile-form" onSubmit={submit}>
      <table className="form" cellPadding={0} cellSpacing={0}>
        <tbody>
          <AvatarUploader {...avatarSlot} />
          {/* 国籍（2026-12-10 张老师：默认中国，资料页可改；选非中国时地区项隐藏，
              服务端把地区随国籍强制为「海外」） */}
          <tr>
            <th>{t("国籍")}</th>
            <td className="middle">
              <div>
                <select value={form.country || "CN"} onChange={set("country")}>
                  {countryOpts.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
            </td>
          </tr>
          {/* 地区（2026-10-25 张老师要求：修改资料可更换地区。当前值不在 AREA_LIST
              （历史遗留多地区「xx&xx」）时补一条「保持现状」选项兜底，不丢数据。
              2026-12-10：国籍非中国时整行隐藏（地区随国籍=海外，服务端强制） */}
          {(form.country === "CN" || form.country === "") && (
            <tr>
              <th>{t("地区")}</th>
              <td className="middle">
                <div>
                  <select value={form.area} onChange={set("area")}>
                    {form.area && !(AREA_LIST as readonly string[]).includes(form.area) && (
                      <option value={form.area}>{form.area}{t("（保持现状）")}</option>
                    )}
                    {AREA_LIST.map((a) => (
                      <option key={a} value={a}>
                        {a}
                      </option>
                    ))}
                  </select>
                </div>
              </td>
            </tr>
          )}
          <tr>
            <th>{t("爱好")}</th>
            <td>
              <div>
                <textarea style={{ width: 300 }} rows={3} maxLength={LIMITS.interest} value={form.interest} onChange={set("interest")} />
              </div>
            </td>
          </tr>
          <tr>
            <th>QQ</th>
            <td>
              <div>
                <input type="text" size={LIMITS.qq} maxLength={LIMITS.qq} value={form.qq} onChange={set("qq")} />
              </div>
            </td>
          </tr>
          <tr>
            <th>{t("昵称")}</th>
            <td>
              <div>
                <input type="text" size={LIMITS.nickname} maxLength={LIMITS.nickname} value={form.nickname} onChange={set("nickname")} />
              </div>
            </td>
          </tr>
          <tr>
            <th>{t("鼠标")}</th>
            <td>
              <div>
                <input type="text" size={LIMITS.mouse} maxLength={LIMITS.mouse} value={form.mouse} onChange={set("mouse")} />
              </div>
            </td>
          </tr>
          <tr>
            <th>{t("鼠标垫")}</th>
            <td>
              <div>
                <input type="text" size={LIMITS.pad} maxLength={LIMITS.pad} value={form.pad} onChange={set("pad")} />
              </div>
            </td>
          </tr>
          <tr>
            <th>{t("生日")}</th>
            <td className="middle">
              <div>
                <select value={form.birthYear} onChange={set("birthYear")}>
                  <option value={0}>　</option>
                  {years.map((y) => (
                    <option key={y} value={y}>{y}</option>
                  ))}
                </select>
                <select value={form.birthMonth} onChange={set("birthMonth")}>
                  <option value={0}>　</option>
                  {months.map((m) => (
                    <option key={m} value={m}>{m}</option>
                  ))}
                </select>
                <select value={form.birthDay} onChange={set("birthDay")}>
                  <option value={0}>　</option>
                {days.map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
                </select>
                {/* 2026-11-03 张老师：生日只对外显示星座，深灰说明打消隐私顾虑 */}
                <span style={{ color: "#75715e", fontSize: 13, marginLeft: 12 }}>
                  {t("对外只显示星座，不显示具体日期")}</span>
              </div>
            </td>
          </tr>
          <tr>
            <th></th>
            <td>
              <button type="submit" className="button active" disabled={submitting}>
                {t("保存")}</button>
            </td>
          </tr>
        </tbody>
      </table>
    </form>
  );
}

export function PasswordForm() {
                                const t = useT();
  // 服务端报错文案是中文模板，英文站显示前经 translateServerMessage 译出（与 LoginPanel 同做法）
  const locale = useLocale();
  const srv = (msg: string) => translateServerMessage(locale, msg);
  const router = useRouter();
  const [form, setForm] = useState({ password: "", newPassword: "", newRepeat: "" });
  const [submitting, setSubmitting] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await fetch("/api/account/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // 2026-11-09 张老师：错误一律全局居中气泡（按钮旁不再渲染错误文字）
        toast(data.error ? srv(data.error) : t("修改失败"), "error");
        return;
      }
      // 与 ProfileForm 同口径：气泡走完停留+淡出即表达成功，按钮旁不重复显示文字
      toast(t("密码修改成功"), "success");
      setForm({ password: "", newPassword: "", newRepeat: "" });
      router.refresh();
    } finally {
      setSubmitting(false);
    }
  }

  const rows: [string, keyof typeof form][] = [
    ["原密码", "password"],
    ["新密码", "newPassword"],
    ["重复新密码", "newRepeat"],
  ];

  return (
    <form id="password-form" onSubmit={submit}>
      <table className="form" cellPadding={0} cellSpacing={0}>
        <tbody>
          {rows.map(([label, key]) => (
            <tr key={key}>
              <th>{t(label)}</th>
              <td>
                <div>
                  <input
                    type="password"
                    size={20}
                    maxLength={20}
                    value={form[key]}
                    onChange={(e) => setForm({ ...form, [key]: e.target.value })}
                  />
                </div>
              </td>
            </tr>
          ))}
          <tr>
            <th></th>
            <td>
              <button type="submit" className="button active" disabled={submitting}>
                {t("保存")}</button>
            </td>
          </tr>
        </tbody>
      </table>
    </form>
  );
}

// 绑定邮箱（2026-10-15）：老用户登录名非邮箱，忘记密码时唯一自助找回途径。
// 2026-10-15 张老师改版（提交后不再显示表单）：三态——
//   已验证 → 绿对勾确认态；已发信未验证（刷新回来或刚提交）→ 大绿对勾 + 「一封邮件
//   已发送到 xxx，请登录邮箱进行验证」+ 重发按钮（附「更换邮箱」退回表单）；无草稿 → 表单。
// 重发 = 再次 POST 覆盖草稿并生成新 token（24 小时有效）。

// 发送成功态的大对勾图标（绿圈 + 对勾）
function EmailBindCheck() {
  return (
    <svg width="72" height="72" viewBox="0 0 72 72" aria-hidden="true" style={{ display: "block" }}>
      <circle cx="36" cy="36" r="35" fill="#4caf50" opacity="0.14" />
      <circle cx="36" cy="36" r="27" fill="none" stroke="#4caf50" strokeWidth="3" />
      <path
        d="M24 37.5 L32.5 46 L48 28"
        fill="none"
        stroke="#4caf50"
        strokeWidth="4.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function EmailBindForm({ currentEmail, verified }: { currentEmail: string; verified: boolean }) {
                                                                                                        const t = useT();
  // 服务端报错文案是中文模板，英文站显示前经 translateServerMessage 译出（与 LoginPanel 同做法）
  const locale = useLocale();
  const srv = (msg: string) => translateServerMessage(locale, msg);
  // 已发过验证邮件（页面刷新回来）或刚提交成功 → 直接进「已发送」态
  const [sentEmail, setSentEmail] = useState<string | null>(currentEmail !== "" && !verified ? currentEmail : null);
  const [email, setEmail] = useState("");
  const [focus, setFocus] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function send(mail: string) {
    setError("");
    setBusy(true);
    try {
      const res = await fetch("/api/account/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: mail }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ? srv(data.error) : t("发送失败"));
        return;
      }
      setSentEmail(mail);
      toast(t("验证邮件已发送"), "success");
    } finally {
      setBusy(false);
    }
  }

  if (verified) {
    return (
      <div style={{ padding: "36px 20px", textAlign: "center" }}>
        <div style={{ display: "flex", justifyContent: "center" }}>
          <EmailBindCheck />
        </div>
        <p style={{ margin: "18px 0 0", lineHeight: "24px" }}>
          {t("邮箱")}<b>{currentEmail}</b> {t("已验证，忘记密码时可通过邮箱自助找回")}</p>
      </div>
    );
  }

  if (sentEmail) {
    return (
      <div style={{ padding: "36px 20px", textAlign: "center" }}>
        <div style={{ display: "flex", justifyContent: "center" }}>
          <EmailBindCheck />
        </div>
        <p style={{ margin: "18px 0 0", lineHeight: "24px" }}>
          {t("一封邮件已发送到")}<b>{sentEmail}</b>
          <br />
          {t("请登录邮箱进行验证（24 小时内有效）")}</p>
        <button type="button" className="button active" style={{ marginTop: 20 }} disabled={busy} onClick={() => send(sentEmail)}>
          {busy ? t("发送中…") : t("重发验证邮件")}
        </button>
        <div style={{ marginTop: 14 }}>
          <a
            href="#"
            onClick={(e) => {
              e.preventDefault();
              setSentEmail(null);
              setError("");
            }}
            style={{ color: "#75715e", fontSize: 13 }}
          >
            {t("填错了？更换邮箱")}</a>
        </div>
        {error && (
          <p className="error" style={{ marginTop: 12 }}>
            {error}
          </p>
        )}
      </div>
    );
  }

  return (
    <form
      id="email-bind-form"
      onSubmit={(e) => {
        e.preventDefault();
        void send(email);
      }}
    >
      <table className="form" cellPadding={0} cellSpacing={0}>
        <tbody>
          <tr className={focus ? "focus" : ""}>
            <th>{t("邮箱")}</th>
            <td>
              <div>
                <input
                  type="text"
                  className="email_input"
                  size={30}
                  maxLength={64}
                  placeholder={t("填写您常用的邮箱")}
                  value={email}
                  onFocus={() => setFocus(true)}
                  onBlur={() => setFocus(false)}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>
              <span className="hintMessage">{t("请输入常用邮箱，点击验证邮件中的链接完成绑定")}</span>
            </td>
          </tr>
          <tr>
            <th></th>
            <td>
              <button type="submit" className="button active" disabled={busy || !email}>
                {busy ? t("发送中…") : t("发送验证邮件")}
              </button>
              {error && (
                <div className="error" style={{ marginTop: 8 }}>
                  {error}
                </div>
              )}
            </td>
          </tr>
        </tbody>
      </table>
      <p className="email_intro">{t("绑定邮箱后，忘记密码可直接通过邮箱自助找回。绑定需点击邮件中的验证链接确认归属。")}</p>
    </form>
  );
}
