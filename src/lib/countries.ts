// 国家列表（2026-12-10 张老师需求：英文版注册先选国家，选 China 再出现省级区）
//
// 用途：英文站注册页「Country」下拉 + 个人资料/后台展示。存库为 ISO 3166-1 alpha-2
//       大写代码（user.country，Char(2)，空串=未填）；国内用户一律 CN。
//
// ── 为什么国名不手写 ──
// 沿用 world-map-names.ts 的做法：码表是**静态数据**，国名由运行时 Intl.DisplayNames
// 按语言生成（跟随 ICU 通行译法，不手抄 246 个国名出错）。与那张表不同的是，
// 本表的码**必须静态写死**——绝不能运行时遍历 AA~ZZ 枚举：客户端浏览器的 ICU 与
// 服务端 Node 的 ICU 版本不一致，枚举结果会不同，造成 SSR/水合列表不一致；且枚举
// 会把 EU（欧盟）、EZ（欧元区）、XK（科索沃）这类非主权/非正式码一并带出。
//
// ── 清单口径（程序化核对过，勿凭印象增删）──
// ISO 3166-1 官方正式赋码共 249 个，减去 3 个 = 本表 246 个：
//   · **HK / MO / TW 不在本表**——它们是中国的省级区（中国香港/中国澳门/中国台湾），
//     不是国家。站点既有口径即如此：AREA_LIST 把「香港/澳门/台湾」列为 China 下的
//     地区，areaDisplay() 显示为「中国香港」等；世界地图（worldtop.ts）也把
//     chinese-taipei 并入 CHN、不单列。注册页选 China 后在「Province」下拉里出现。
//   · 不收 ISO 已废止的过渡码（AN/BU/CS/DD/DY/HV/NH/SU/UK/VD/YD/YU/ZR）与
//     CLDR 扩展码（EU/EZ/IC/EA/AC/CP/CQ/DG/QO/RH/TA/TP/UN/XA/XB/ZZ）——它们不是国家。
//   · XK（科索沃）事实独立但非 ISO 正式码，保守不收。
// 核验法（Node 22 / ICU 78.3 实测）：246 个码 Intl.DisplayNames("en") 全部出名、零重复。
//
// ⚠️ 本文件保持「零内部依赖、纯常量 + 纯函数」：会打进客户端 bundle（注册页下拉）。

/** 国家码全集（ISO 3166-1 alpha-2，升序）。修改前先读文件头的清单口径。 */
export const COUNTRY_CODES: readonly string[] = [
  "AD", "AE", "AF", "AG", "AI", "AL", "AM", "AO", "AQ", "AR",
  "AS", "AT", "AU", "AW", "AX", "AZ", "BA", "BB", "BD", "BE",
  "BF", "BG", "BH", "BI", "BJ", "BL", "BM", "BN", "BO", "BQ",
  "BR", "BS", "BT", "BV", "BW", "BY", "BZ", "CA", "CC", "CD",
  "CF", "CG", "CH", "CI", "CK", "CL", "CM", "CN", "CO", "CR",
  "CU", "CV", "CW", "CX", "CY", "CZ", "DE", "DJ", "DK", "DM",
  "DO", "DZ", "EC", "EE", "EG", "EH", "ER", "ES", "ET", "FI",
  "FJ", "FK", "FM", "FO", "FR", "GA", "GB", "GD", "GE", "GF",
  "GG", "GH", "GI", "GL", "GM", "GN", "GP", "GQ", "GR", "GS",
  "GT", "GU", "GW", "GY", "HM", "HN", "HR", "HT", "HU", "ID",
  "IE", "IL", "IM", "IN", "IO", "IQ", "IR", "IS", "IT", "JE",
  "JM", "JO", "JP", "KE", "KG", "KH", "KI", "KM", "KN", "KP",
  "KR", "KW", "KY", "KZ", "LA", "LB", "LC", "LI", "LK", "LR",
  "LS", "LT", "LU", "LV", "LY", "MA", "MC", "MD", "ME", "MF",
  "MG", "MH", "MK", "ML", "MM", "MN", "MP", "MQ", "MR", "MS",
  "MT", "MU", "MV", "MW", "MX", "MY", "MZ", "NA", "NC", "NE",
  "NF", "NG", "NI", "NL", "NO", "NP", "NR", "NU", "NZ", "OM",
  "PA", "PE", "PF", "PG", "PH", "PK", "PL", "PM", "PN", "PR",
  "PS", "PT", "PW", "PY", "QA", "RE", "RO", "RS", "RU", "RW",
  "SA", "SB", "SC", "SD", "SE", "SG", "SH", "SI", "SJ", "SK",
  "SL", "SM", "SN", "SO", "SR", "SS", "ST", "SV", "SX", "SY",
  "SZ", "TC", "TD", "TF", "TG", "TH", "TJ", "TK", "TL", "TM",
  "TN", "TO", "TR", "TT", "TV", "TZ", "UA", "UG", "UM", "US",
  "UY", "UZ", "VA", "VC", "VE", "VG", "VI", "VN", "VU", "WF",
  "WS", "YE", "YT", "ZA", "ZM", "ZW",
];

/** 中国（注册页选它才出现省级区下拉） */
export const COUNTRY_CN = "CN";

/** 国家码是否合法（在清单内） */
export function isCountryCode(v: string): boolean {
  return COUNTRY_CODES.includes(v);
}

/** 国名显示（按语言）。ICU 缺名或环境不支持 Intl.DisplayNames 时回落代码本身。
 *  中英文都交给 ICU：zh 出「美国」「英国」等通行中文国名，en 出英文名。 */
export function countryName(code: string, locale: "zh" | "en"): string {
  if (!code) return "";
  try {
    return new Intl.DisplayNames([locale], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** 国家下拉选项：[{ code, name }]，按**显示名**排序（各语言各按自己的国名排，
 *  中国用户看到「中国」混在 Z 中间、英文用户看到 China 按 C 排，各自自然）。
 *  China 永远排第一（英文站注册的主体场景之一，避免在 246 项里翻找）。 */
export function countryOptions(locale: "zh" | "en"): { code: string; name: string }[] {
  const rows = COUNTRY_CODES.filter((c) => c !== COUNTRY_CN).map((code) => ({
    code,
    name: countryName(code, locale),
  }));
  rows.sort((a, b) => a.name.localeCompare(b.name, locale === "zh" ? "zh-Hans-CN" : "en"));
  return [{ code: COUNTRY_CN, name: countryName(COUNTRY_CN, locale) }, ...rows];
}
