// 世界地图（src/lib/world-map-geo.ts）国家名的英文译名（2026-12-10 英文站 i18n）。
//
// 为什么需要一张表：地图国家以 **ISO A3 三字母码**为 key，而运行时自带的
// `Intl.DisplayNames` 只认二字母码（传 A3 直接抛 RangeError），无法自动出英文名。
// 这里给「有名字」的 92 个国家（GEO_COUNTRIES 81 个 + GEO_MINI 11 个）各配一个
// ISO A2 码，英文名在运行时由 `Intl.DisplayNames("en")` 生成——**不手写国名**，
// 避免手抄 100 个国名出错，也跟随 ICU 的通行译法。
//
// A3 → A2 取 ISO 3166-1 标准对应。校验方式：scripts/…（见提交说明）用 ICU 自身核对——
//   ① 每个 A2 码 `Intl.DisplayNames("en")` 必须出英文名；
//   ② 同一 A2 码 `Intl.DisplayNames("zh")` 的中文名须与 world-map-geo.ts 既定译名吻合，
//      不吻合的单独列在 A3_TO_A2 注释里说明原因。
//
// 无 A2 对应的特例：
//   · 其余主图国在 world-map-geo.ts 里 `n: ""`（无中文名）→ 不进地图数据
//     （lib/worldtop.ts「无名的国家不进地图数据」），本表不需要收录。

/** A3 → A2（仅收录 world-map-geo.ts 中有中文名的国家） */
const A3_TO_A2: Record<string, string> = {
  // 与 world-map-geo.ts 中「有中文名」的国家一一对应（GEO_COUNTRIES 81 个 + GEO_MINI 11 个，共 92 个）
  ALB: "AL", ARE: "AE", ARG: "AR", ARM: "AM", AUS: "AU", AUT: "AT", BEL: "BE", BGD: "BD",
  BGR: "BG", BIH: "BA", BLR: "BY", BOL: "BO", BRA: "BR", CAN: "CA", CHE: "CH", CHL: "CL",
  CHN: "CN", COL: "CO", CRI: "CR", CUB: "CU", CYP: "CY", CZE: "CZ", DEU: "DE", DNK: "DK",
  DOM: "DO", DZA: "DZ", ECU: "EC", EGY: "EG", ESP: "ES", EST: "EE", FIN: "FI", FJI: "FJ",
  FRA: "FR", GBR: "GB", GRC: "GR", GTM: "GT", HRV: "HR", HUN: "HU", IDN: "ID", IND: "IN",
  IRL: "IE", IRN: "IR", IRQ: "IQ", ISL: "IS", ISR: "IL", ITA: "IT", JOR: "JO", JPN: "JP",
  KAZ: "KZ", KOR: "KR", LBN: "LB", LKA: "LK", LTU: "LT", LUX: "LU", MAR: "MA", MDG: "MG",
  MEX: "MX", MKD: "MK", MLT: "MT", MNE: "ME", MNG: "MN", MUS: "MU", MYS: "MY", NLD: "NL",
  NOR: "NO", NPL: "NP", NZL: "NZ", PAK: "PK", PER: "PE", PHL: "PH", POL: "PL", PRK: "KP",
  PRT: "PT", PSE: "PS", ROU: "RO", RUS: "RU", SGP: "SG", SRB: "RS", SVK: "SK", SVN: "SI",
  SWE: "SE", SYR: "SY", THA: "TH", TUN: "TN", TUR: "TR", UKR: "UA", URY: "UY", USA: "US",
  UZB: "UZ", VEN: "VE", VNM: "VN", ZAF: "ZA",
};

/** ICU 译名的措辞覆盖（仅纠正 ICU 的叫法，不改指向）：ICU 给的是
 *  "Bosnia & Herzegovina" / "Palestinian Territories"——排行榜语境更通行的是
 *  "Bosnia and Herzegovina" / "Palestine"（与 minesweepergame.com 等国际榜一致）。 */
const OVERRIDE: Record<string, string> = {
  BIH: "Bosnia and Herzegovina",
  PSE: "Palestine",
};

let cache: Record<string, string> | null = null;

/** 各国英文名（A3 → 英文名）。只含 world-map-geo.ts 里有名字的国家；
 *  ICU 缺名时回落 undefined，调用处自行回落中文。 */
export function worldCountryEnNames(): Record<string, string> {
  if (cache) return cache;
  let dn: Intl.DisplayNames | null = null;
  try {
    dn = new Intl.DisplayNames(["en"], { type: "region" });
  } catch {
    dn = null;
  }
  const out: Record<string, string> = {};
  for (const [a3, a2] of Object.entries(A3_TO_A2)) {
    try {
      const v = dn?.of(a2);
      if (v && v !== a2) out[a3] = v;
    } catch {
      /* 该码 ICU 无名：保持缺省，调用处回落中文 */
    }
  }
  Object.assign(out, OVERRIDE);
  cache = out;
  return out;
}
