// 多语言（i18n）核心：语言判定 + 词典 + 翻译（2026-12-09 张老师需求：网站支持 i18n，暂只适配英语）
//
// ⚠️ 本文件是「纯函数层」，服务端与客户端共用：不得 import 任何 next/* 的服务端 API
//    （headers/cookies 等）。需要读请求的入口在 ./server.ts。
//
// ── 形态：按域名分语言，同一套代码同一套路由 ──
// · https://saolei.wang      → 简体中文（源语言）
// · https://minesweepers.cn  → English
// 选型理由（对比 /en 子路径与 cookie 切换）：
//   ① URL 不带语言前缀——全部路由零搬迁，旧站 301 / API / sitemap 不受影响；
//   ② nginx 游客整页缓存的键本来就含 $host，两种语言天然隔离，无需改缓存层
//      （cookie 方案会让英文访客命中中文缓存页，或被迫绕过页缓存直打源站）；
//   ③ 英文链接可直接分享、被搜索引擎按语言收录。
//
// ── 翻译模型：中文是源语言，英文词典按「中文原文」做键 ──
// 现有中文文案逐字不动、完全不经过翻译层（中文站零回归）；英文词典缺键时
// 回落中文原文——因此可以逐页推进翻译，而不是必须一次翻完才能上线。
//   t("录像") → "Videos"（en）/ "录像"（zh，原样返回）

import enDictRaw from "./locales/en.json";
// 域名唯一事实来源在 lib/site-config.ts（零依赖、客户端可用）；本文件不再自带域名常量
import { HOSTS, ORIGINS, hostBelongsTo, normalizeHost } from "../site-config";

export { hostBelongsTo, normalizeHost };

const enDict: Record<string, string> = enDictRaw;

export type Locale = "zh" | "en";

/* ── 军衔缩写（2026-12-09 张老师定）：英文站所有军衔名显示缩写（LTG/PV2 式），
   全称只在 TitleBadge 的 hover 气泡里出现。键=中文军衔名（与 TITLE_CLASSES 同源）。
   取缩写规则：美军标准缩写优先（PV2/MAJ/LTG…）；中文名多出的「大X」档按
   G+下一级构成（大将 GGEN/大元帅 GMAR）；总司令 CDR。
   大校例外（2026-12-10 张老师定全称 Senior Colonel）：不再用 Grand Colonel 造的 GCOL，
   改用 Senior Colonel 的通行缩写 SC——全称与缩写须同源。
   军士三级按美军衔对齐（2026-12-10 张老师定）：上士 Staff Sergeant (SSG) / 中士 Sergeant (SGT) /
   下士 Corporal (CPL)——原「上士 SFC / 中士 SSG / 下士 SGT」整体下移一档后，下士落为 CPL。 */
export const RANK_ABBR: Record<string, string> = {
  总司令: "CDR",
  大元帅: "GMAR",
  元帅: "MAR",
  大将: "GGEN",
  上将: "GEN",
  中将: "LTG",
  少将: "MG",
  大校: "SC",
  上校: "COL",
  中校: "LTC",
  少校: "MAJ",
  上尉: "CPT",
  中尉: "LT",
  少尉: "2LT",
  上士: "SSG",
  中士: "SGT",
  下士: "CPL",
  上等兵: "PV1",
  一等兵: "PV2",
  二等兵: "PV3",
  列兵: "PVT",
  新兵: "RCT",
  // 预备役（2026-12-11 张老师定）：全称 Reserve、缩写 RES——原译 Unranked 与
  // 「非排行模式」撞词，且列表处回落全称后 8 个字母比 MAR 还长，不成体统
  预备役: "RES",
};

/** 英文站军衔显示名：有缩写用缩写，否则返回 null（调用方回落 t(全名)）。
 *  中文站恒 null（显示原中文，零回归）。 */
export function rankAbbr(locale: Locale, title: string): string | null {
  if (locale === DEFAULT_LOCALE) return null;
  return RANK_ABBR[title] ?? null;
}


export const DEFAULT_LOCALE: Locale = "zh";

/** 各语言的主域（不带 www、dev 等前缀） */
export const LOCALE_HOST: Record<Locale, string> = { zh: HOSTS.zh, en: HOSTS.en };

/** 两个语言的**生产**站点 Origin —— 仅用于没有请求上下文可依的场合（sitemap、邮件链接等）。
 *  有请求上下文时请用 siteOriginsFor(host)：它会把 dev./www. 前缀带到对面域名上，
 *  这样在 dev.minesweepers.cn 上切语言会回到 dev.saolei.wang，而不是跳出本机预览。 */
export const SITE_ORIGIN: Record<Locale, string> = {
  zh: ORIGINS.zh,
  en: ORIGINS.en,
};

/** 按主机名判定语言（纯函数，proxy / 服务端组件 / 测试共用）：
 *  Host 是 minesweepers.cn 或其任意子域 → en，其余 → zh。 */
export function localeOfHost(host: string | null | undefined): Locale {
  return hostBelongsTo(normalizeHost(host), LOCALE_HOST.en) ? "en" : "zh";
}

/** 给定当前请求的主机名，推出「切换到某语言后应去的 Origin」。
 *  规则：把当前主机名在「主域部分相同」的前提下换成对面语言的主域，**保留子域前缀**：
 *    saolei.wang          ↔ minesweepers.cn
 *    www.saolei.wang      ↔ www.minesweepers.cn
 *    dev.saolei.wang      ↔ dev.minesweepers.cn
 *  当前语言那一侧＝当前主机名原样（在 dev.minesweepers.cn 上点 English 就留在本机）。
 *  未知主机名（如 localhost / 127.0.0.1，不属于任何一个主域）：切中文时保留当前协议与
 *  主机（本地直接调试不跳出本机），切英文时回落到生产英文站。 */
export function siteOriginsFor(host: string | null | undefined, protocol = "https"): Record<Locale, string> {
  const h = normalizeHost(host);
  // 把 h 的主域部分从 from 换成 to，保留子域前缀；h 不属于 from 时返回 null
  const { zh: ZH, en: EN } = LOCALE_HOST;
  const swapDomain = (from: string, to: string) => (hostBelongsTo(h, from) ? h.slice(0, -from.length) + to : null);
  const zhHost = swapDomain(EN, ZH) ?? (hostBelongsTo(h, ZH) ? h : null);
  const enHost = swapDomain(ZH, EN) ?? (hostBelongsTo(h, EN) ? h : null);
  return {
    // 未知主机（localhost / IP）回落「留在当前主机」时必须用**原始 Host 含端口**——
    // normalizeHost 为做域名匹配剥掉了端口，直接用它会把 localhost:3100 指成 80 口
    zh: zhHost ? `${protocol}://${zhHost}` : `${protocol}://${(host ?? "").trim() || LOCALE_HOST.zh}`,
    en: enHost ? `${protocol}://${enHost}` : SITE_ORIGIN.en,
  };
}

/** dev 预览的调试参数：?lang=en（⚠️ 仅 NODE_ENV=development 生效，生产恒按 Host 判定）。
 *  用途：在 dev.saolei.wang 上预览英文效果（正式做法是用 dev.minesweepers.cn 域名，按真实 Host 判定）。
 *  RSC 渲染期读不到 URL 查询串，dev 下的调试语言由 proxy.ts 写进这个请求头带进来。 */
export const DEV_LANG_HEADER = "x-saolei-dev-lang";

/** 后台页面标记头（2026-12-10 张老师定「后台应是纯中文，不管 cookie 里存什么语言」）：
 *  proxy 对 /admin 路径（页面文档与页面 RSC）设为 "1"，getLocale 见头即恒 zh——
 *  不看语言 cookie、不看 ?lang=、也不看域名（minesweepers.cn/admin 同样中文）。
 *  仅页面请求带它；/api/admin/** 不带（前台 VideoReplay / ReviewEntry 也在调，语言照常）。 */
export const ADMIN_PAGE_HEADER = "x-saolei-admin-page";

export function isLocale(v: unknown): v is Locale {
  return v === "zh" || v === "en";
}

// ---------------------------------------------------------------------------
// 词典
// ---------------------------------------------------------------------------

/** 词典表：zh 是源语言（空表——中文文案不经过翻译层），en 的键＝**中文原文**、值＝英文译文。
 *  JSON 不支持注释，词典里以 "@" 开头的键是分组说明——构造时剔除，不参与翻译。 */
function loadDict(raw: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k.startsWith("@")) continue;
    out[k] = v;
  }
  return out;
}

const DICTIONARIES: Record<Locale, Record<string, string>> = { zh: {}, en: loadDict(enDict) };

/** 取某语言的整份词典 */
export function getDictionary(locale: Locale): Record<string, string> {
  return DICTIONARIES[locale] ?? DICTIONARIES[DEFAULT_LOCALE];
}

/** 翻译：中文原文 → 目标语言。缺键回落中文原文（纯函数，服务端与客户端共用） */
export function translate(locale: Locale, zhText: string): string {
  if (locale === DEFAULT_LOCALE) return zhText;
  return DICTIONARIES[locale]?.[zhText] ?? zhText;
}

/** 带参翻译：译文里的 {name} 占位用 params 替换。
 *  例：translateWith("en", "共{n}条", { n: 12 }) → "12 items in total"
 *  译文未翻译（回落中文）时占位同样替换，中文站调用方传入原文即原样。 */
/** 语境键展示后缀（2026-12-10 02:23 张老师；2026-12-25 改专用括号）：站内同文异译的
 *  语境键用「原文⟦语境⟧」命名（如「实力⟦雷达标题⟧」「发表⟦动态筛选⟧」），后缀只是
 *  词典键名区分手段，绝不能显示在界面上——zh 原文直出前统一剥掉；en 值本身干净。
 *  ⚠️ 标记必须用数学括号 ⟦⟧（U+27E6/U+27E7），绝不能用全角（）：旧实现
 *  /（[^（）]*）$/ 会把真实文案尾括号段一并剥掉——「（任选 {hours} 小时）」整句被剥成
 *  空串、「按成绩排列（快在前）」只剩「按成绩排列」（2026-12-25 张老师报比赛页任选窗口
 *  文案消失的根因）。真实文案里不出现 ⟦⟧，零误判。 */
const CTX_SUFFIX_RE = /⟦[^⟦⟧]*⟧$/;

const displayZh = (k: string) => k.replace(CTX_SUFFIX_RE, "");

export function translateWith(
  locale: Locale,
  zhText: string,
  params: Record<string, string | number>
): string {
  const rendered = translate(locale, zhText).replace(/\{(\w+)\}/g, (m, k: string) =>
    Object.prototype.hasOwnProperty.call(params, k) ? String(params[k]) : m
  );
  return locale === "zh" ? displayZh(rendered) : rendered;
}

/** 翻译函数签名：(中文原文, 可选占位参数) → 目标语言文本 */
export type TFunction = (zhText: string, params?: Record<string, string | number>) => string;

/** 「中文里嵌着数字」的动态文案翻译：先把数字归一成 {n} 再查词典，最后把数字填回译文。
 *  用于在查询层/服务端拼好、无法在拼接处知道语言的文案（如活跃状态「已46天未登录」——
 *  它出自 unstable_cache 包裹的查询结果，绝不能在查询层按语言分叉，否则会被跨语言缓存）。
 *  词典键写成带 {n} 的模板：「已{n}天未登录」→ "Inactive for {n}d"。
 *  找不到对应模板时回落原文。 */
const NUM_IN_TEXT = /\d+/;
export function translateNumbered(locale: Locale, text: string): string {
  if (locale === DEFAULT_LOCALE) return text;
  // ① 先按原文直接查（「7天内传过录像」这类含数字的**固定句**在词典里有完整键）
  const direct = DICTIONARIES[locale]?.[text];
  if (direct !== undefined) return direct;
  // ② 再把数字归一成 {n} 查模板（「已46天未登录」→「已{n}天未登录」）
  if (!NUM_IN_TEXT.test(text)) return text;
  // 数字须整体识别（含小数点）：2026-12-09 张老师报 /records 气泡「Held for 1.9 个月」漏译——
  // 原 \d+ 把「1.9 个月」切成 1 + 「.9 个月」，拼出的键「{n}.9 个月」查不到 → 回落中文。
  // 改为 \d+(?:\.\d+)? 后「1.9」整体是数字；整数文本（无小数点）匹配结果与原来逐字相同。
  const m = text.match(/^(.*?)\d+(?:\.\d+)?(.*)$/);
  if (!m) return text;
  const key = `${m[1]}{n}${m[2]}`;
  const tpl = DICTIONARIES[locale]?.[key];
  if (!tpl) return text;
  return tpl.replace(/\{n\}/g, () => text.slice(m[1].length, text.length - m[2].length));
}

/** 服务端返回给客户端显示的报错/提示文案翻译（2026-12-09 i18n）。
 *  接口（登录/注册/发帖…）返回的 `{ error, hint }` 是在服务端按中文拼的；英文站客户端显示前
 *  用本函数译出。做法：把文案里的「变量段」归一成占位符后查模板词典——
 *    · 邮箱              → {email}   （您已绑定 a***@qq.com 邮箱…）
 *    · 全角括号段        → {detail}  （该账号已被封禁（至 2026-12-20 12:00），…）
 *    · 数字              → {n}
 *  找不到模板回落原文。占位符在译文里按名字回填。 */
const VAR_EMAIL = /[^\s，。,.（(）)]*@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const VAR_PAREN_FULL = /（[^（）]*）/;
export function translateServerMessage(locale: Locale, text: string): string {
  if (locale === DEFAULT_LOCALE || !text) return text;
  const direct = DICTIONARIES[locale]?.[text];
  if (direct !== undefined) return direct;
  let key = text;
  const vars: Record<string, string> = {};
  const email = text.match(VAR_EMAIL);
  if (email) { vars.email = email[0]; key = key.replace(email[0], "{email}"); }
  const paren = key.match(VAR_PAREN_FULL);
  if (paren) { vars.detail = paren[0]; key = key.replace(paren[0], "{detail}"); }
  if (!Object.keys(vars).length) {
    // 无具名变量：退回数字模板归一
    return translateNumbered(locale, text);
  }
  const tpl = DICTIONARIES[locale]?.[key];
  if (!tpl) return text;
  return tpl.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? vars[k] : m));
}

/** 造一个绑定语言的翻译函数（服务端/客户端通用的工厂）。
 *  按语言缓存实例：同一语言恒返回同一个函数引用，useT() 的结果可安全放进
 *  useEffect/useMemo 依赖数组（否则每次渲染新函数会触发无谓重跑）。
 *  ⚠️ 中文站同样要做占位符替换：带 {name} 的整句（如版权行）在 zh 下不查表但必须
 *     替换参数，否则页面会直接显示字面量 "{year}"（2026-12-09 实测踩过）。 */
const tFns: Record<Locale, TFunction> = {
  zh: (zhText, params) => (params ? translateWith("zh", zhText, params) : displayZh(zhText)),
  en: (zhText, params) => (params ? translateWith("en", zhText, params) : translate("en", zhText)),
};
export function makeT(locale: Locale): TFunction {
  return tFns[locale] ?? tFns[DEFAULT_LOCALE];
}

/** 当前请求是否英文站（菜单打勾、条件渲染用） */
export function isEnglish(locale: Locale): boolean {
  return locale === "en";
}

// ---------------------------------------------------------------------------
// 玩家名
// ---------------------------------------------------------------------------

/** 可带双名的最小数据形状（user 表的 chinese_name / english_name 两列） */
export interface PlayerNames {
  chineseName?: string | null;
  englishName?: string | null;
}

/** 玩家显示名（2026-12-09 张老师定「英文版下玩家名默认显示英文名」）：
 *  · 英文站：englishName 有值用英文名，为空回落 chineseName
 *  · 中文站：chineseName（现状不变）
 *  · opts.compact（2026-12-16 张老师定，四字名省字防超框）：英文站下中文名 ≥4 字
 *    且英文名是拼音形态（按空格分词数 ≥ 字数−1 且 ≥2——复合姓「欧阳/公孙」拼音合
 *    成一词时词数=字数−1，如「欧阳香香」→ "Ouyang Xiang Xiang"）时，末词省略为「…」
 *    ——首页热门录像/稀有地图等窄列长拼音超框的根治口径。
 *    自定义英文名（词数过少对不上，如「测试勿删」→ "Test"）不省；全名仍看玩家 hover
 *    气泡（PlayerTip 双名）。
 *  ⚠️ 只能在**渲染层**调用，不能在查询层调——queries.ts 有 19 处 unstable_cache，缓存结果
 *     中英两站共用，在查询层按语言挑字段会把某一语言的名字固化进缓存。
 *     compact 也只给紧凑单元格组件用（AvatarCell/RankingName），页面标题/消息/API 载荷不用。 */
export function playerDisplayName(
  locale: Locale,
  p: PlayerNames | null | undefined,
  opts?: { compact?: boolean }
): string {
  const cn = p?.chineseName ?? "";
  if (locale === "en") {
    const en = p?.englishName ?? "";
    if (!en) return cn;
    if (opts?.compact) {
      const chars = [...cn].length;
      const words = en.trim().split(/\s+/);
      if (chars >= 4 && words.length >= 2 && words.length >= chars - 1) {
        return words.slice(0, -1).join(" ") + "…";
      }
    }
    return en;
  }
  return cn;
}

// ---------------------------------------------------------------------------
// 后台录入的双语内容（比赛名/简称/规则/分配方案）
// ---------------------------------------------------------------------------

/** 英文站显示后台录入的双语文本（2026-12-10 张老师需求：比赛英文全名/缩写/规则/分配方案）。
 *  · 英文站：英文版有值用英文版，为空回落中文原文（存量比赛不必补录）
 *  · 中文站：恒中文原文（现状不变）
 *  ⚠️ 与 playerDisplayName 同例——只能在**渲染层**调用，不能在查询层调（缓存结果跨语言共享）。 */
export function localizedText(locale: Locale, zhText: string, enText: string | null | undefined): string {
  if (locale === "en") {
    const en = (enText ?? "").trim();
    if (en) return en;
  }
  return zhText;
}
