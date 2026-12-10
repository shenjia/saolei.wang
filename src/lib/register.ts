// 注册：字段校验 + 创建用户
// 流程参考 2008 ASP 版（Player/Register*.asp），校验规则移植 2013 PHP 版 RegisterForm：
// - username=邮箱（新站登录/找回密码同口径），全站唯一
// - 密码 6~20 位，落库 md5(密码+salt)，兼容全部老账号
// - 中文姓名 2~6 汉字；姓名拼音每字首字母大写、词数须与姓名字数一致
// - 英文站注册（2026-12-10 张老师需求）：不填中文名，只填 Full name；中文名由服务端
//   自动翻译得出（lib/name-translate.ts）。Full name 不套拼音规则（见 FULL_NAME_RE），
//   先选国家——选 China 才出现省级区，其他国家 area 落「海外」
// 建表与扫码注册（api/auth/oauth/register）同构：事务内 user/user_auth/user_stat 同 id

import { randomBytes, createHash } from "crypto";
import { prisma } from "./db";
import { hashPassword } from "./auth";
import { AREA_LIST, NEWS_TYPE } from "./config";
import { publishNews } from "./news";
import { COUNTRY_CN, isCountryCode } from "./countries";

export interface RegisterInput {
  email: string;
  password: string;
  confirm: string;
  chineseName: string;
  englishName: string;
  sex: number;
  area: string;
  /** 国家码（ISO 3166-1 alpha-2）；中文站注册不传，服务端按国内口径落 CN */
  country?: string;
}

/** 注册入口的语言口径：中文站＝填中文名+拼音；英文站＝只填 Full name（中文名自动翻译） */
export type RegisterLang = "zh" | "en";

const EMAIL_RE = /^[\w.+-]+@[\w-]+(\.[\w-]+)+$/;
// 2026-11-02 导出：后台「编辑玩家资料」与注册同一套姓名校验
export const CHINESE_NAME_RE = /^[\u4e00-\u9fa5]{2,6}$/;
// 2013 版：([A-Z][a-z]{0,5}\s?){2,6}，每词首字母大写，词间单个空格
export const ENGLISH_NAME_RE = /^([A-Z][a-z]{0,5} ?){2,6}$/;
/** 英文站 Full name（2026-12-10 张老师定「放宽」）：2~48 字符，只允许字母（含变音与
 *  连写）、空格、连字符、撇号、句点——覆盖 Jean-Luc Picard、D'Angelo Russell、
 *  de la Cruz、Müller、Nguyễn 这类真实姓名；仍拦数字与其它符号（防乱填）。
 *  不再要求「每词首字母大写」（van der Berg 的小写前缀合法），也不限每词长度
 *  （Alexander、Fitzgerald 都超 6 字母），更不做「词数=中文名字数」校验（英文名无此语义）。
 *  ⚠️ 上限 48 与 user.english_name 列宽 Char(48) 对齐（同批把列从 32 加宽）——
 *  STRICT_TRANS_TABLES 下超长会 ERROR 1406，校验上限绝不能大于列宽。 */
export const FULL_NAME_MAX = 48;
/** 一个字母：含变音符号（Müller、Nguyễn），但**排除 CJK**（汉字/假名/韩文）——英文站
 *  Full name 是给外国玩家填的，填中文等于绕过「中文名自动翻译」，也违背「英文版注册
 *  不填中文名」的产品口径；要填中文名去中文站。 */
const NAME_LETTER_RE = /(?![\u3400-\u9FFF\u{20000}-\u{2A6DF}\u3040-\u30FF\uAC00-\uD7AF\uF900-\uFAFF])\p{L}\p{M}?/u;
/** 同上的全局匹配版（逐段取字母用；模块加载时编译一次） */
const NAME_LETTERS_G_RE = new RegExp(NAME_LETTER_RE.source, "gu");

/** 姓名的一个「字母段」是否合法（非空、逐字符都是姓名字母）。O'Brien → "O" 与 "Brien" 两段。 */
function isNameSegment(seg: string): boolean {
  if (!seg) return false;
  const letters = seg.match(NAME_LETTERS_G_RE) ?? [];
  return letters.join("") === seg;
}

/** 一个「词」是否合法。词内可用连字符或撇号分成多段（Jean-Luc、O'Brien、D'Angelo），
 *  段间分隔符只出现一个、不在词首词尾；词尾可带一个点（缩写：St. / A. / J.）。
 *  返回该词里的最长字母段长度（用于整名约束），不合法返回 -1。 */
function nameWordMaxSeg(word: string): number {
  let w = word;
  if (w.endsWith(".")) w = w.slice(0, -1); // 结尾缩写点
  if (!w) return -1;
  // 切出所有字母段；段之间必须恰好是一个 ' 或 -
  const parts = w.split(/['\-]/);
  if (parts.some((p) => !isNameSegment(p))) return -1;
  // 段数比分隔符数多 1；分隔符连续（O''Brien）或落在首尾（'Ob / Ob'）都会产生空段，已被上一行拒绝
  return Math.max(...parts.map((p) => [...p].length));
}

/** Full name 归一化与校验（2026-12-10 张老师定「放宽」）：2~48 字符，只允许字母、空格、
 *  连字符、撇号与结尾缩写点——覆盖 Jean-Luc Picard、D'Angelo Russell、de la Cruz、
 *  Müller、Nguyễn、A. B. Cee、Nguyễn Văn A 这类真实姓名；仍拦数字与其它符号（防乱填）。
 *  不要求「每词首字母大写」（van der Berg 的小写前缀合法）、不限每词长度（Alexander、
 *  Fitzgerald 都超 6 字母）、不做「词数=中文名字数」校验（英文名无此语义）。
 *  步骤：NFKC（全角字母→半角、弯撇号统一）→ 去首尾空白 → 合并连续空白 → 逐词校验 →
 *  整名须含至少一个「≥2 字母的段」（拒掉 A B / X Y 这类纯单字母组合；但「Nguyễn Văn A」
 *  这种多字母名 + 结尾单字母是真实越南姓名，照常放行）。
 *  ⚠️ 上限 48 与 user.english_name 列宽 Char(48) 对齐（同批把列从 32 加宽）——
 *  STRICT_TRANS_TABLES 下超长会 ERROR 1406，校验上限绝不能大于列宽。
 *  返回 null＝不合法。 */
export function normalizeFullName(raw: string): string | null {
  let s: string;
  try {
    s = raw.normalize("NFKC").replace(/\u2019/g, "'");
  } catch {
    s = raw;
  }
  s = s.trim().replace(/\s+/g, " ");
  const len = [...s].length;
  if (len < 2 || len > FULL_NAME_MAX) return null;
  let maxSeg = 0;
  for (const word of s.split(" ")) {
    const m = nameWordMaxSeg(word);
    if (m < 0) return null;
    if (m > maxSeg) maxSeg = m;
  }
  return maxSeg >= 2 ? s : null;
}

// 保留字（2026-10-19 防假冒官方号）：中文名含即拦（「我是管理员」也不行），
// 英文名按词全等比对（避免 Madison 之类误伤）
const RESERVED_CHINESE = ["管理员", "官方", "裁判", "站长", "版主", "扫雷网", "系统", "网站"];
const RESERVED_ENGLISH = new Set(["admin", "administrator", "moderator", "system", "root"]);

/** 保留字检查，返回命中的提示文案（空串=通过）；邮箱注册与 OAuth 扫码注册共用 */
export function checkReservedNames(chineseName: string, englishName: string): string {
  const zh = chineseName.toLowerCase();
  for (const word of RESERVED_CHINESE) {
    if (zh.includes(word)) return `姓名中不能包含「${word}」`;
  }
  for (const word of englishName.trim().toLowerCase().split(/\s+/)) {
    if (RESERVED_ENGLISH.has(word)) return "英文名不能使用保留词";
  }
  return "";
}

/** 逐字段校验，返回 field → 错误文案（空对象=通过）；顺序与设计稿表格一致。
 *  lang（2026-12-10）：缺省 "zh"＝原口径（中文名+拼音），**行为与改造前逐字一致**；
 *  "en"＝英文站口径——不收中文名、姓名按 Full name 规则、先国家后地区。 */
export function validateRegister(
  input: RegisterInput,
  lang: RegisterLang = "zh",
): Record<string, string> {
  const errors: Record<string, string> = {};

  if (!input.email) errors.email = "请输入电子邮箱！";
  else if (input.email.length > 50 || !EMAIL_RE.test(input.email))
    errors.email = "您输入的电子邮箱不合法！";

  if (!input.password) errors.password = "请输入登录密码！";
  else if (input.password.length < 6 || input.password.length > 20)
    errors.password = "密码长度须为 6~20 位！";

  if (!input.confirm) errors.confirm = "请再次输入密码！";
  else if (input.password && input.confirm !== input.password)
    errors.confirm = "两次输入的密码不一致！";

  if (lang === "en") {
    // ---- 英文站：Full name + 国家/地区 ----
    // 中文名不由用户填写：留空（服务端随后自动翻译）；万一带了值也按中文名规则验一遍
    if (input.chineseName && !CHINESE_NAME_RE.test(input.chineseName))
      errors.chineseName = "您输入的中文姓名不合法（2~6 个汉字）！";

    if (!input.englishName) errors.englishName = "请输入姓名！";
    else if (!normalizeFullName(input.englishName))
      errors.englishName = "姓名格式不合法，请使用字母、空格、连字符或撇号（2~48 个字符）！";
  } else {
    // ---- 中文站：原口径（逐字未改）----
    if (!input.chineseName) errors.chineseName = "请输入中文姓名！";
    else if (!CHINESE_NAME_RE.test(input.chineseName))
      errors.chineseName = "您输入的中文姓名不合法（2~6 个汉字）！";

    if (!input.englishName) errors.englishName = "请输入姓名拼音！";
    else if (!ENGLISH_NAME_RE.test(input.englishName))
      errors.englishName = "姓名拼音格式不合法，请参考示范拼音！";
    else if (input.chineseName && CHINESE_NAME_RE.test(input.chineseName)) {
      const words = input.englishName.trim().split(/\s+/).length;
      if (words !== [...input.chineseName].length)
        errors.englishName = "拼音和姓名字数不同！";
    }
  }

  if (input.sex !== 0 && input.sex !== 1) errors.sex = "请选择性别！";

  if (lang === "en") {
    const country = input.country ?? "";
    if (!isCountryCode(country)) errors.area = "请选择国家！";
    else if (country === COUNTRY_CN) {
      // 中国：必须落到省级区白名单（含 香港/澳门/台湾 三个地区选项）
      if (!AREA_LIST.includes(input.area as (typeof AREA_LIST)[number]))
        errors.area = "请选择所在地区！";
    }
    // 非中国：area 由调用方落「海外」，这里不校验用户传的值
  } else {
    if (!AREA_LIST.includes(input.area as (typeof AREA_LIST)[number]))
      errors.area = "请选择所在地区！";
  }

  // 保留字：格式都过了才查，避免盖掉格式错误文案
  if (!errors.chineseName && !errors.englishName) {
    const reserved = checkReservedNames(input.chineseName, input.englishName);
    if (reserved) {
      // 英文站表单没有「中文名」这一行，错误挂到用户看得见的 Full name 行；中文站落键不变
      errors[lang === "en" ? "englishName" : "chineseName"] = reserved;
    }
  }

  return errors;
}

/** 创建用户（事务内 user/user_auth/user_stat 同 id），返回新用户 id；ip 用于防小号关联（2026-10-19） */
export async function createRegisteredUser(input: RegisterInput, ip = ""): Promise<number> {
  const now = BigInt(Math.floor(Date.now() / 1000));
  const salt = createHash("md5").update(randomBytes(16)).digest("hex");

  const user = await prisma.$transaction(async (tx) => {
    const u = await tx.user.create({
      data: {
        chineseName: input.chineseName,
        englishName: input.englishName.trim(),
        sex: input.sex,
        area: input.area,
        // 国家：中文站注册一律 CN；英文站由 route 传入已校验的 ISO 码
        country: input.country || COUNTRY_CN,
        registerIp: ip,
        createTime: now,
        updateTime: now,
      },
    });
    await tx.userAuth.create({
      data: {
        id: u.id, // 旧站约束：user_auth.id == user.id
        username: input.email,
        password: hashPassword(input.password, salt),
        salt,
        role: 0,
        createTime: now,
        updateTime: now,
      },
    });
    await tx.userStat.create({
      data: { id: u.id, loginTimes: 1, loginTime: now, createTime: now, updateTime: now },
    });
    // 「加入扫雷网」动态（2026-09-24 张老师要求；仅个人主页可见，不进首页新闻流）
    // 2026-10-17 称号快照制：新注册无成绩，快照 0/在榜（publishNews 内部自动取）
    await publishNews({
      tx,
      type: NEWS_TYPE.JOIN,
      userId: Number(u.id),
      createTime: Number(now),
    });
    return u;
  });

  return Number(user.id);
}
