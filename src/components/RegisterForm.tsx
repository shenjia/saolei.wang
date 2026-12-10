// 注册表单（2013 版 table.form 行为复刻）：
// - 行 class 驱动 legacy-2013.css：focus 行显示 hint（绿）、error 行显示 errorMessage（红）
// - 性别用 .radioButton 雪碧图 span（/images/form/radioButton.png），与 2013 版一致
// - 提交走 /api/auth/register，字段错误按行标红；成功后切换为「注册成功」视图（2008 Register_OK 骨架）
// - 图形验证码（2026-10-19 防小号）：/api/auth/captcha 取图，填错自动换一张并清空输入
// - 多语言（2026-12-10 英文站注册，张老师需求）：全部文案经 t()。中文站 t() 原样返回，
//   渲染结果与改造前**逐字一致**。英文站口径：
//   · 不填中文名——「姓名拼音」行变为 Full name，中文名由服务端自动翻译
//   · 先选国家（Country）；选 China 才出现省级区（Province），其他国家/地区不问省份
//   · 语言标记 lang=en **显式随请求体传**：/account/* 被 proxy 的匿名闸 matcher 豁免，
//     ?lang= 与 saolei_lang cookie 在这里都不生效，服务端在 API 侧拿不到语言信号
//   · 服务端报错文案是中文模板，显示前经 translateServerMessage 译出（与 LoginPanel 同做法）
"use client";

import { useLocale, useT } from "./LocaleProvider";
import { translateServerMessage } from "@/lib/i18n/core";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { AREA_LIST, areaDisplay } from "@/lib/config";
import { COUNTRY_CN } from "@/lib/countries";

type FieldKey = "email" | "password" | "confirm" | "chineseName" | "englishName";

/** 服务端算好的国家下拉项（page.tsx 传入）：国名由 Node 侧 Intl.DisplayNames 生成。
 *  必须由服务端算——客户端 Chrome 与服务端 Node 的 CLDR 数据版本不同（如 FK
 *  「Falkland Islands (Islas Malvinas)」vs「Falkland Islands」），客户端自算会水合不匹配。 */
export default function RegisterForm({ countryOptions }: { countryOptions: { code: string; name: string }[] }) {
  const t = useT();
  const locale = useLocale();
  const isEn = locale === "en";
  // 服务端按中文拼的报错（validateRegister 的文案）：存进 state 前译成当前语言
  const srv = (msg: string) => translateServerMessage(locale, msg);
  const [values, setValues] = useState<Record<FieldKey, string>>({
    email: "",
    password: "",
    confirm: "",
    chineseName: "",
    englishName: "",
  });
  const [sex, setSex] = useState(1);
  const [area, setArea] = useState<(typeof AREA_LIST)[number]>("北京");
  // 英文站：国家码（ISO 3166-1 alpha-2）；空＝未选
  const [country, setCountry] = useState("");
  const [focus, setFocus] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [fatal, setFatal] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{
    chineseName: string;
    englishName: string;
    oauthBound?: boolean;
    /** 英文站：中文名是否为自动译出的（false＝暂存 Full name，待管理员补译） */
    translated?: boolean;
    nameSource?: string;
  } | null>(null);
  // 图形验证码：id/svg 由服务端发放；答案大小写不敏感
  const [captcha, setCaptcha] = useState<{ id: string; svg: string } | null>(null);
  const [captchaText, setCaptchaText] = useState("");

  // 取一张验证码（只取图，不动输入框）
  const fetchCaptcha = useCallback(async () => {
    try {
      const res = await fetch("/api/auth/captcha");
      if (res.ok) setCaptcha(await res.json());
    } catch {
      /* 取图失败静默，提交时服务端会拦 */
    }
  }, []);

  // 「换一张」/「填错自动换」：换图并清空输入框（事件回调与异步续体里 setState 合法）
  const loadCaptcha = useCallback(async () => {
    setCaptchaText("");
    await fetchCaptcha();
  }, [fetchCaptcha]);

  // 首次加载取图（输入框初值即空串，无需清空）。setState 发生在 fetch 的 await 之后，
  // 是「请求外部系统 → 落结果」的标准写法；react-hooks/set-state-in-effect 对 async 函数
  // 整体报错属误报（基线既有，CI 无 lint 步骤故一直未拦），此处显式豁免。
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- setState 在 await 之后
    void fetchCaptcha();
  }, [fetchCaptcha]);

  // 国家下拉：page.tsx 服务端算好传入（见组件注释），客户端不再自算
  const countries = countryOptions;
  // 是否显示省级区：中文站恒显示；英文站仅选 China 时显示
  const showProvince = !isEn || country === COUNTRY_CN;

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    // 前端预检：仅挡最常见手误，权威校验在服务端
    if (values.password !== values.confirm) {
      setErrors({ confirm: srv("两次输入的密码不一致！") });
      return;
    }
    setBusy(true);
    setErrors({});
    setFatal("");
    const res = await fetch("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...values,
        sex,
        area: showProvince ? area : "",
        // 英文站才带国家与语言标记；中文站不传（服务端按国内口径落 CN）
        ...(isEn ? { country, lang: "en" } : {}),
        captchaId: captcha?.id ?? "",
        captchaText,
      }),
    });
    setBusy(false);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (data.errors) setErrors(Object.fromEntries(Object.entries(data.errors as Record<string, string>).map(([k, v]) => [k, srv(v)])));
      else setFatal(srv(data.error ?? "注册失败，请稍候再试！"));
      if (data.captcha) await loadCaptcha(); // 验证码一次性，错了自动换一张并清空输入
      return;
    }
    setDone({
      chineseName: data.chineseName,
      englishName: data.englishName,
      oauthBound: data.oauthBound,
      translated: data.translated,
      nameSource: data.nameSource,
    });
  }

  // ---------- 注册成功（2008 版 Register_OK.asp 骨架） ----------
  if (done) {
    return (
      <div className="reg_ok">
        <div className="flash">
          {isEn ? (
            // 英文站：英文名在前，译出的中文名放括号里（与站内玩家名展示口径一致）
            <>
              {done.englishName}
              {done.translated ? ` (${done.chineseName})` : ""}，{t("注册成功了，恭喜您！")}
            </>
          ) : (
            <>
              {done.chineseName}（{done.englishName}），{t("注册成功了，恭喜您！")}
            </>
          )}
        </div>
        {isEn && !done.translated && (
          <p>{t("您的中文译名暂未生成，已暂存姓名原文，稍后由管理员补译，不影响使用。")}</p>
        )}
        {done.oauthBound && <p>{t("您的 QQ 已自动关联本账号，今后点登录框的企鹅图标即可登录。")}</p>}
        <p>
          {isEn ? (
            <>
              {t("您已自动登录。上传录像前，请先在 Minesweeper Arbiter 中按")} <b>F5</b>{" "}
              {t("设置您的录像标识文字（建议使用姓名拼音，如")} <b>{done.englishName}</b>
              {t("），上传时系统会按标识文字核对录像归属。")}
            </>
          ) : (
            <>
              您已自动登录。上传录像前，请先在 Minesweeper Arbiter 中按 <b>F5</b>{" "}
              设置您的录像标识文字（建议使用姓名拼音，如 <b>{done.englishName}</b>），
              上传时系统会按标识文字核对录像归属。
            </>
          )}
        </p>
        <Link className="button active" href="/page/help">
          {t("如何加入排行")}
        </Link>
        <Link className="button" href="/">
          {t("返回首页")}
        </Link>
      </div>
    );
  }

  // 文本行定义：中文站五项（含中文姓名），英文站去掉中文姓名、姓名拼音改 Full name。
  // 中文站的 label/hint 是**硬编码原文**不经 t()（与改造前逐字节一致）；英文站经 t() 译出。
  const textFields: { key: FieldKey; label: string; type: "text" | "password"; hint: ReactNode; autoComplete: string }[] = isEn
    ? [
        {
          key: "email",
          label: t("电子邮箱"),
          type: "text",
          autoComplete: "email",
          hint: (
            <>
              {t("请输入常用邮箱作为登录名")}
              <em>{t("注册后不可更改")}</em>
            </>
          ),
        },
        {
          key: "password",
          label: t("登录密码"),
          type: "password",
          autoComplete: "new-password",
          hint: t("请输入 6~20 位密码"),
        },
        {
          key: "confirm",
          label: t("重复密码"),
          type: "password",
          autoComplete: "new-password",
          hint: t("请再次输入密码"),
        },
        {
          key: "englishName",
          label: t("姓名拼音"),
          type: "text",
          autoComplete: "name",
          // label 英文站显示 Full name：词典键「姓名拼音」的 en 值即 Full name
          hint: (
            <>
              {t("Your full name as on your ID, in Latin letters, e.g.")} <em>Jean-Luc Picard</em>
              {t("；中文译名由系统自动生成")}
            </>
          ),
        },
      ]
    : [
        {
          key: "email",
          label: "电子邮箱",
          type: "text",
          autoComplete: "email",
          hint: (
            <>
              请输入常用邮箱作为登录名<em>（注册后不可更改）</em>
            </>
          ),
        },
        { key: "password", label: "登录密码", type: "password", autoComplete: "new-password", hint: "请输入 6~20 位密码" },
        { key: "confirm", label: "重复密码", type: "password", autoComplete: "new-password", hint: "请再次输入密码" },
        {
          key: "chineseName",
          label: "中文姓名",
          type: "text",
          autoComplete: "off",
          hint: (
            <>
              本站要求实名注册<em>（注册后不可更改）</em>
            </>
          ),
        },
        {
          key: "englishName",
          label: "姓名拼音",
          type: "text",
          autoComplete: "off",
          hint: (
            <>
              字与字空格分隔、首字母大写，如：<em>Zhang Shen Jia</em>
            </>
          ),
        },
      ];

  // 服务端错误落行：英文站「area」键挂在当前显示的那个下拉上（Country 或 Province）
  const areaError = errors.area ? srv(errors.area) : "";
  const countryError = isEn && country !== COUNTRY_CN ? areaError : "";
  const provinceError = showProvince && isEn && country === COUNTRY_CN ? areaError : "";

  return (
    <form onSubmit={onSubmit}>
      <table className="form" cellPadding={0} cellSpacing={0}>
        <tbody>
          {textFields.map((f) => (
            <tr
              key={f.key}
              className={[focus === f.key ? "focus" : "", errors[f.key] ? "error" : ""]
                .filter(Boolean)
                .join(" ")}
            >
              <th>{f.label}</th>
              <td>
                <div>
                  <input
                    type={f.type}
                    value={values[f.key]}
                    autoComplete={f.autoComplete}
                    // 48 字符上限只加在英文站 Full name 上（与服务端 FULL_NAME_MAX 一致）；
                    // 中文站拼音行保持原样不设 maxLength（零回归）
                    maxLength={isEn && f.key === "englishName" ? 48 : undefined}
                    onFocus={() => setFocus(f.key)}
                    onBlur={() => setFocus("")}
                    onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
                  />
                </div>
                <span className="hintMessage">{f.hint}</span>
                <span className="errorMessage">{errors[f.key] ? srv(errors[f.key]) : ""}</span>
              </td>
            </tr>
          ))}
          <tr>
            <th>{isEn ? t("性别") : "性　　别"}</th>
            <td className="middle">
              <span
                className={"radioButton" + (sex === 1 ? " checked" : "")}
                onClick={() => setSex(1)}
              >
                {t("男")}
              </span>
              <span
                className={"radioButton" + (sex === 0 ? " checked" : "")}
                onClick={() => setSex(0)}
              >
                {t("女")}
              </span>
            </td>
          </tr>
          {/* 国家（英文站）：选 China 才出现下面的省级区；其他国家/地区不问省份 */}
          {isEn && (
            <tr className={countryError ? "error" : ""}>
              <th>{t("国家")}</th>
              <td className="middle">
                <div>
                  <select value={country} onChange={(e) => setCountry(e.target.value)}>
                    <option value="">{t("请选择国家")}</option>
                    {countries.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <span className="errorMessage">{countryError}</span>
              </td>
            </tr>
          )}
          {showProvince && (
            <tr className={(!isEn || country === COUNTRY_CN) && (isEn ? !!provinceError : !!errors.area) ? "error" : ""}>
              <th>{isEn ? t("所在地区") : "所在地区"}</th>
              <td className="middle">
                <div>
                  <select
                    value={area}
                    onChange={(e) => setArea(e.target.value as (typeof AREA_LIST)[number])}
                  >
                    {AREA_LIST.map((a) => (
                      <option key={a} value={a}>
                        {isEn ? t(areaDisplay(a)) : a}
                      </option>
                    ))}
                  </select>
                </div>
                <span className="errorMessage">{isEn ? provinceError : errors.area ? srv(errors.area) : ""}</span>
              </td>
            </tr>
          )}
          <tr className={focus === "captcha" ? "focus" : ""}>
            <th>{isEn ? t("验 证 码") : "验 证 码"}</th>
            <td className="middle">
              <div className="reg_captcha">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  className="reg_captcha_img"
                  src={captcha?.svg ? `data:image/svg+xml;utf8,${encodeURIComponent(captcha.svg)}` : ""}
                  alt={t("验证码")}
                  title={t("看不清？点击换一张")}
                  onClick={() => void loadCaptcha()}
                />
                <input
                  type="text"
                  className="reg_captcha_input"
                  maxLength={4}
                  value={captchaText}
                  placeholder={t("输入图中字符")}
                  autoComplete="off"
                  onFocus={() => setFocus("captcha")}
                  onBlur={() => setFocus("")}
                  onChange={(e) => setCaptchaText(e.target.value)}
                />
                <a
                  href="#"
                  className="reg_captcha_refresh"
                  onClick={(e) => (e.preventDefault(), void loadCaptcha())}
                >
                  {t("换一张")}
                </a>
              </div>
              <span className="hintMessage">
                {isEn ? (
                  <>
                    {t("不区分大小写")}
                    <em>{t("看不清？点击图片或「换一张」")}</em>
                  </>
                ) : (
                  <>
                    不区分大小写<em>看不清？点击图片或「换一张」</em>
                  </>
                )}
              </span>
            </td>
          </tr>
        </tbody>
      </table>

      <hr className="down" />
      <button className="button active" type="submit" disabled={busy}>
        {busy ? (isEn ? t("翻译中…") : "提交中…") : t("完成注册")}
      </button>
      <span className="reg_login">
        {t("已有账号？")}
        <Link href="/account/login">{t("马上登录")}</Link>
      </span>
      {fatal && <p className="error">{fatal}</p>}
    </form>
  );
}
