// 后台写操作统一入口（2026-09-24 管理后台）
//
// 所有管理端写操作都收敛到 runOp(op, params, actor, ip)：
// · 权限按 op 声明式校验（OP_LEVELS），不信任前端传参；
// · 参数逐个白名单校验 + 类型转换，非法值直接拒绝；
// · 每个 op 成功后写一条 admin_log（谁、对谁、做了什么）。
//
// 接口层只管 JSON 解析与错误码，业务规则全在这里。

import { randomBytes } from "crypto";
import path from "node:path";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { hashPassword, revokeUserSessions } from "@/lib/auth";
import type { SessionUser } from "@/lib/auth";
import { USER_ROLE, VIDEO_STATUS, VIDEO_LEVELS, isManager, NEWS_TYPE, countsInTotal, RANK_BAN_DURATIONS, RANK_BAN_PERMANENT, AREA_LIST, AREA_OVERSEAS } from "@/lib/config";
import { decodeLegacyEntities, formatDate } from "@/lib/format";
import { CHINESE_NAME_RE, ENGLISH_NAME_RE, normalizeFullName } from "@/lib/register";
import { COUNTRY_CN, isCountryCode } from "@/lib/countries";
import { parseTourClients } from "@/lib/tour-clients";
import { parseDigitCountItem, type DigitCountItemKey } from "@/lib/tour-metric";
import { AVATAR_REVIEW_STATUS, isDefaultAvatar } from "@/lib/avatar";
import { generateAvatarSizes } from "@/lib/small-avatar-gen";
import { publishNews } from "@/lib/news";
import { reviewVideo, syncRecordNewsChain } from "@/lib/review";
import { refreshHomeNewsCache } from "@/lib/homenews-refresh";
import { markHomeBoardsStale, refreshStaleBoards } from "@/lib/queries";
import { canPostSubCongrats, commentSubCongratsBatch } from "@/lib/congrats-comment";
import { banUntilFromKey, unbanUser } from "@/lib/ban";
import { broadcast, sendSystemMessage, retractReplyNotice, retractPostNotices, retractVideoCommentNotice, MESSAGE_CONTENT_LIMIT } from "@/lib/message";
import { notifyUserUnread } from "@/lib/message-bus";
import { ensureTodaySnapshot } from "@/lib/ranksnap";
import { rankEnter, rankLeave, safeRankOp, applyRankAreaChange } from "@/lib/userrank";
import { refreshUserStnb, refreshUserStnbNf } from "@/lib/userstnb";
import { refreshUserBvCollection } from "@/lib/userbvcollection";
import { setMaintenance } from "@/lib/maintenance";
import { normalizeSiteUpdateDate } from "@/lib/site-updates";
import { genUniqueTourCode, addTourEvent, ensureTourEntry, bumpTourRankRev, getTourFinishersBulk, TOUR_EVENT_JOIN_OPEN, TOUR_EVENT_SCORE, revalidateTourPrizeCache, rescanTourRaceLinks } from "@/lib/tournament";
import { invalidateVideoDetailCache } from "@/lib/videocache";
import {
  loadPrizeSnapshot,
  savePrizeSnapshot,
  autofillPrizes,
  roundAmount,
  isValidPrizeAmount,
  PRIZE_COL_NAME_MAX,
  MAX_CUSTOM_COLUMNS,
} from "@/lib/tournament-prize";
import { translateTourFields, TOUR_EN_FIELD_LABELS } from "@/lib/tour-ai-translate";
import { translateSiteUpdateContent } from "@/lib/update-ai-translate";

/** 比赛标识参数校验（2026-11-18 张老师需求）：默认留空（null=不设置/保持不变）；
 *  手填时 1-10 位数字+大小写字母（与列宽 varchar(10) 一致），全库查重防撞（唯一索引兜底） */
async function parseCompCode(v: unknown, excludeId?: number): Promise<string | null | { error: string }> {
  const s = String(v ?? "").trim();
  if (!s) return null; // 默认留空
  if (!/^[0-9A-Za-z]{1,10}$/.test(s)) {
    return { error: "比赛标识应为 1-10 位数字或大小写字母" };
  }
  const hit = await prisma.tournament.findFirst({
    where: { code: s, ...(excludeId ? { id: { not: BigInt(excludeId) } } : {}) },
    select: { id: true, name: true },
  });
  if (hit) return { error: `比赛标识 ${s} 已被「${hit.name}」（#${hit.id}）占用，请换一个` };
  return s;
}

/** 比赛代号参数校验（2026-11-19 张老师定）：默认留空（null=不设置/保持不变）；
 *  手填时 2-20 位字母/数字/下划线/连字符（列宽 varchar(20)），全库查重（唯一索引兜底） */
async function parseCompAlias(v: unknown, excludeId?: number): Promise<string | null | { error: string }> {
  const s = String(v ?? "").trim();
  if (!s) return null; // 默认留空
  if (!/^[0-9A-Za-z_-]{2,20}$/.test(s)) {
    return { error: "比赛代号应为 2-20 位字母、数字、下划线或连字符" };
  }
  const hit = await prisma.tournament.findFirst({
    where: { alias: s, ...(excludeId ? { id: { not: BigInt(excludeId) } } : {}) },
    select: { id: true, name: true },
  });
  if (hit) return { error: `比赛代号 ${s} 已被「${hit.name}」（#${hit.id}）占用，请换一个` };
  return s;
}

/** 收录录像级别参数解析（张老师 2026-11-13：可多选，默认初中高都有）。
 *  接受数组或逗号分隔串；非法键剔除，全空回退全级别。返回落库串（逗号分隔） */
function parseIncludeLevels(v: unknown): string {
  const VALID = ["beg", "int", "exp"];
  const raw = Array.isArray(v) ? v.map(String) : String(v ?? "").split(",");
  const picked = VALID.filter((k) => raw.map((s) => s.trim()).includes(k));
  return (picked.length ? picked : VALID).join(",");
}

/** 支持客户端参数解析（2026-12-11 张老师需求）：多选勾选（Saolei.wang/元扫雷/Arbiter/Vienna）。
 *  非法键剔除、恒按注册表顺序落库；空=落 ""（前台「支持软件」行不显示）。
 *  键=video_info.software 规范软件名，注册表见 lib/tour-clients.ts */
function parseTourClientsParam(v: unknown): string {
  return parseTourClients(v).join(",");
}

/** 比赛英文版字段（2026-12-10 张老师需求：英文站比赛页显示用）。
 *  四列落库口径：非空串=已填；空串=未填（英文站渲染层回落对应中文原文）。
 *  2026-12-10 追加：留空的项由 AI 按中文字段自动翻译后再落库（见 fillTourEnByAI）。
 *  ⚠️ edit 语义与 code/alias 同例——**参数缺省（undefined）=保持原值不动**：改版前
 *  的浏览器旧 bundle 提交 edit 时不带这四个键，若按空串落库会把已填译文静默清空
 *  （2026-11-28 「旧 bundle 继续打旧路径」同类事故）。缺省的键也不触发 AI 翻译。 */
const TOUR_EN_LIMITS = { nameEn: 200, shortNameEn: 30, prizePlanEn: 1000, rulesEn: 2000 } as const;
type TourEnFields = Record<keyof typeof TOUR_EN_LIMITS, string>;

/** add：四字段取值（缺省/非串一律归一成空串） */
function parseTourEnAdd(p: Record<string, unknown>): TourEnFields {
  return {
    nameEn: toText(p.nameEn, TOUR_EN_LIMITS.nameEn),
    shortNameEn: toText(p.shortNameEn, TOUR_EN_LIMITS.shortNameEn),
    prizePlanEn: toText(p.prizePlanEn, TOUR_EN_LIMITS.prizePlanEn),
    rulesEn: toText(p.rulesEn, TOUR_EN_LIMITS.rulesEn),
  };
}

/** edit：只返回「显式传入」的字段（undefined 的键不出现在返回值里 → update 不触碰该列） */
function parseTourEnEdit(p: Record<string, unknown>): Partial<TourEnFields> {
  const out: Partial<TourEnFields> = {};
  (Object.keys(TOUR_EN_LIMITS) as (keyof typeof TOUR_EN_LIMITS)[]).forEach((k) => {
    if (p[k] !== undefined) out[k] = toText(p[k], TOUR_EN_LIMITS[k]);
  });
  return out;
}

/** 英文字段留空 → AI 自动翻译（2026-12-10 张老师需求：「后台英文字段留空后，会根据中文字段自动翻译」）。
 *
 *  哪些字段参与翻译（与 parseTourEnAdd / parseTourEnEdit 的口径严格对齐）：
 *  · 候选键 = 本次请求**显式处理**的英文键（add＝四个全算；edit＝只算传了的键）；
 *  · 其中值为空、且对应中文非空 → 送去翻译；管理员填了的英文项**不动**；中文也空的保持空。
 *  ⚠️ edit 场景绝不能把「缺省键」算进来——旧 bundle 提交不带这四键，若缺省也翻译＝每次保存都
 *     重新调模型并覆盖已有译文（既花钱又可能把人工润色过的译文冲掉）。
 *
 *  失败降级口径（与奖金 autofill「失败即拒」不同，这里刻意选择放行）：发起/编辑比赛是重操作，
 *  AI 抖动（超时/限流）不该让管理员填好的整张表单白填。翻译失败的字段**保持空**（英文站回落
 *  中文原文），照常落库，并在回执里明确告知哪几项没翻、可重试或手填。
 *
 *  返回：合并后的落库值 + 给管理员看的附注（成功/失败都写进 message，会随 runOp 落 admin_log）。 */
async function fillTourEnByAI(
  en: Partial<TourEnFields>,
  zh: { name: string; shortName: string; prizePlan: string; rules: string }
): Promise<{ values: Partial<TourEnFields>; note: string }> {
  const zhOf: Record<keyof typeof TOUR_EN_LIMITS, string> = {
    nameEn: zh.name,
    shortNameEn: zh.shortName,
    prizePlanEn: zh.prizePlan,
    rulesEn: zh.rules,
  };
  // 只翻「本次显式处理 + 英文为空 + 对应中文非空」的键；中文也空的保持空（也不进回执，没翻就别说翻了）
  const want = (Object.keys(TOUR_EN_LIMITS) as (keyof typeof TOUR_EN_LIMITS)[]).filter(
    (k) => k in en && !(en[k] ?? "").trim() && zhOf[k].trim() !== ""
  );
  if (!want.length) return { values: { ...en }, note: "" };
  const r = await translateTourFields(zh, want);
  // 成功的用译文，失败的保持空串（这两个键本次是显式处理的，必须出现在落库值里）
  const values: Partial<TourEnFields> = { ...en };
  for (const k of want) values[k] = r.fields[k] ?? "";
  const labels = TOUR_EN_FIELD_LABELS;
  if (!r.failed.length) {
    return { values, note: `；已由 AI 自动翻译：${want.map((k) => labels[k]).join("、")}` };
  }
  const okKeys = want.filter((k) => r.fields[k]);
  console.warn(`[tournament] AI 翻译未完成（${r.source}）：${r.failed.join(",")} — ${r.reason}`);
  return {
    values,
    note:
      (okKeys.length ? `；已由 AI 自动翻译：${okKeys.map((k) => labels[k]).join("、")}` : "") +
      `；⚠️ AI 翻译未成功（留空，英文站暂显示中文）：${r.failed.map((k) => labels[k]).join("、")}` +
      "——可重新保存一次或手动填写",
  };
}

/** 成绩计算方式落库校验（张老师 2026-11-13 四期；2026-11-21 多数据项改造）：
 *  返回 [mode, configJSON] 或 null=非法。
 *  sum_topn={"metric":..,"desc":..,"beg":n,...,"floor":{"beg":x,...}}
 *  （n 0-99 至少一个>0；floor 与 metric 同单位的 score 域值 ×1000，0=不补保底；
 *  ⚠️ 客户端 config 已含 metric/desc 与 floor，服务端校验后**原样落库**——
 *  历史版本曾在此重建 config 丢掉 floor，导致保底永远不生效）；target_diff
 *  ={"metric":..,"desc":..,"target":正数}；digit_count（2026-12-18；2026-12-24 加 topn）
 *  ={"digit":0-9,"metrics":[...],"topn":{"beg":n,...}}（n 1-99，服务端归一化重建落库）；
 *  三种模式统一携带 cutoff={"beg":毫秒,...}（2026-12-25 关门成绩，缺省 999000=无限制）；
 *  mode=""（未配置）合法。 */
function parseScoreConf(
  v: unknown
): { mode: string; config: string } | { error: string } | null {
  const p = (v ?? {}) as Record<string, unknown>;
  const mode = String(p.scoreMode ?? "");
  // 客户端传 JSON 字符串（JSON.stringify 结果），服务端测试脚本可能直接传对象——两种形态都接
  let raw: unknown = p.scoreConfig;
  if (typeof raw === "string" && raw.trim()) {
    try {
      raw = JSON.parse(raw);
    } catch {
      return { error: "成绩计算参数 JSON 非法" };
    }
  }
  if (!mode) return { mode: "", config: "" };
  // 关门成绩（2026-12-25 张老师需求）：各级别 cutoff（score 域毫秒），三种模式
  // 统一透传——本函数各分支都重建 config（历史教训：曾丢 floor），新增字段必须
  // 显式携带。缺失/非正数回 999000=无限制；≥999s 归一 999s
  const rawCut = ((raw ?? {}) as Record<string, unknown>).cutoff ?? {};
  const cutoff: Record<string, number> = {};
  for (const lv of ["beg", "int", "exp"]) {
    const c = Number((rawCut as Record<string, unknown>)[lv]);
    cutoff[lv] = Number.isFinite(c) && c > 0 ? Math.min(Math.round(c), 999_000) : 999_000;
  }
  if (mode === "sum_topn") {
    const o = (raw ?? {}) as Record<string, unknown>;
    const conf: Record<string, number> = {};
    let any = false;
    for (const lv of ["beg", "int", "exp"]) {
      const n = Number(o[lv]);
      if (!Number.isInteger(n) || n < 0 || n > 99) return { error: "取局数应为 0-99 整数" };
      conf[lv] = n;
      if (n > 0) any = true;
    }
    if (!any) return { error: "成绩加总至少有一个级别取局数大于 0" };
    // floor：客户端传入的保底（score 域）原样带上；测试脚本直传对象可能缺 floor → 补 0（不补保底）
    const rawFloor = (o.floor ?? {}) as Record<string, unknown>;
    const floor: Record<string, number> = {};
    for (const lv of ["beg", "int", "exp"]) {
      const f = Number(rawFloor[lv]);
      floor[lv] = Number.isFinite(f) && f >= 0 ? Math.round(f) : 0;
    }
    return {
      mode,
      config: JSON.stringify({
        metric: String(o.metric ?? p.scoreMetric ?? "time"),
        desc: typeof o.desc === "boolean" ? o.desc : p.scoreDesc === true,
        ...conf,
        floor,
        cutoff,
      }),
    };
  }
  if (mode === "target_diff") {
    const o = (raw ?? {}) as Record<string, unknown>;
    const t = Number(o.target);
    if (!Number.isFinite(t) || t <= 0) return { error: "目标成绩应为正数" };
    return {
      mode,
      config: JSON.stringify({
        metric: String(o.metric ?? p.scoreMetric ?? "time"),
        desc: typeof o.desc === "boolean" ? o.desc : p.scoreDesc === true,
        target: t,
        cutoff,
      }),
    };
  }
  if (mode === "digit_count") {
    // 统计特定数字出现次数（2026-12-18 张老师需求）：digit 0-9 + 统计项多选
    // （time/3bv/3bvs/ioe/stnb/map，至少一项；服务端归一化重建 config 落库）；
    // topn=每级别最好 N 盘（2026-12-24 张老师定：1-99；旧客户端缺 topn 回退全 1）
    const o = (raw ?? {}) as Record<string, unknown>;
    const digit = Number(o.digit);
    if (!Number.isInteger(digit) || digit < 0 || digit > 9) return { error: "统计数字应为 0-9 整数" };
    const rawItems = Array.isArray(o.metrics) ? o.metrics : [];
    const items = [...new Set(rawItems.map(parseDigitCountItem).filter((x): x is DigitCountItemKey => x !== null))];
    if (!items.length) return { error: "至少选择一个统计项" };
    const rawTopn = (o.topn ?? {}) as Record<string, unknown>;
    const topn: Record<string, number> = {};
    for (const lv of ["beg", "int", "exp"]) {
      const n = Number(rawTopn[lv] ?? 1);
      if (!Number.isInteger(n) || n < 1 || n > 99) return { error: "取盘数应为 1-99 整数" };
      topn[lv] = n;
    }
    return { mode, config: JSON.stringify({ digit, metrics: items, topn, cutoff }) };
  }
  return { error: "未知的成绩计算方式" };
}
import { generateApiKey, sha256, invalidateApiKeyCache } from "@/lib/partner";
import { loadBlockedHistoryOf, lowTrustState } from "@/lib/lowtrust";
import { CHEAT_CONFIRM_NOTICE, CHEAT_DISMISS_NOTICE } from "@/lib/cheat-notice";
import { logAdmin } from "./log";
import type { AdminLevel } from "./guard";

// logDetail：落 admin_log 的说明与回显 message 不同时给（如签发 key / 重置密码——
// 日志页管理员（role≥10）可见，明文凭据只能出现在签发/操作人的响应里，不进日志）
export type OpResult =
  | { ok: true; message: string; logDetail?: string; done?: number; congrats?: number; remaining?: number; homeRefreshSeq?: number }
  | { ok: false; error: string };

/** 每个 op 的最低权限要求 */
export const OP_LEVELS: Record<string, AdminLevel> = {
  "user.setStatus": "administrator",
  "user.setRole": "administrator",
  // 重置密码（2026-12-29 张老师定）：普通管理员可重置普通玩家；目标角色限制在 dispatch 内校验
  "user.resetPassword": "manager",
  "user.delete": "administrator",
  // 账户合并（2026-11-01 张老师需求）：全数据并入目标账户后注销源账户；不可逆重操作，超管专属
  "user.merge": "administrator",
  // 可信用户组（2026-10-24）：组内用户录像分拣不检查 STNB 触发器；超管把关
  "user.setTrusted": "administrator",
  "user.clearCheatPenalty": "administrator",
  "user.setLowTrust": "administrator",
  "cheat.confirm": "administrator",
  "cheat.dismiss": "administrator",
  "user.setRankBan": "administrator",
  // 编辑玩家资料（2026-11-02 张老师需求）：处置面板可改玩家填写的资料（中文名/英文名等），超管专属
  "user.editProfile": "administrator",
  // 踢下线（2026-12-02 张老师定）：吊销全部会话 cookie，不动密码不封号，超管专属
  "user.kickSessions": "administrator",
  // 手动撤下头像（2026-11-19 张老师需求）：全站恢复默认图，实体文件保留，超管专属
  "user.removeAvatar": "administrator",
  // 给单个玩家发系统消息（2026-10-23）：manager 可用——与头像审核通知同级触达能力；
  // 全站广播 message.broadcast 仍是超管专属
  "user.sendSystemMessage": "manager",
  "video.review": "manager",
  "video.batchReview": "manager",
  "video.markWatched": "manager",
  "video.delete": "administrator",
  "comment.setStatus": "manager",
  "bbs.setPost": "manager",
  "bbs.deletePost": "manager",
  "bbs.deleteReply": "manager",
  "bbs.setReplyStatus": "manager",
  "news.delete": "manager",
  "message.broadcast": "administrator",
  "rank.snapshot": "manager",
  // （star.set 每日一星指定已随功能于 2026-10-13 移除）
  "avatar.review": "manager",
  // 赞助登记（2026-10-30）：收款线下到账后手动记账，管理员即可；删除笔误记录同权
  "donate.add": "manager",
  "donate.delete": "manager",
  // 编辑赞助（2026-10-30 张老师：防备写错日期/金额/人名，两边的记录都要能改）
  "donate.edit": "manager",
  // 支出登记（2026-10-30 收支管理）：用途+金额+凭据图（图先传 /api/admin/expense-evidence 拿 URL）
  "expense.add": "manager",
  "expense.delete": "manager",
  "expense.edit": "manager",
  // 更新历史维护（2026-11-02 /page/history 落库）：管理员即可增删改
  "siteupdate.add": "manager",
  "siteupdate.edit": "manager",
  "siteupdate.delete": "manager",
  // 比赛管理（2026-11-13 张老师需求：前台「比赛」页数据源）：发起/编辑/删除均管理员即可
  "tournament.add": "manager",
  "tournament.edit": "manager",
  "tournament.delete": "manager",
  // 比赛公开开关（2026-12-25 张老师需求）：不公开=草稿态仅后台可见，清单行快速切换
  "tournament.setPublic": "manager",
  // 重置玩家比赛数据（2026-12-25 张老师需求：玩家列表操作列，比赛结束前可用，
  // 断开全部挂接录像+清参赛态，玩家可重新参赛）
  "tournament.resetPlayer": "manager",
  // 随机生成比赛标识（2026-11-18：5 位含大小写字母+数字，服务端查重重抽）
  "tournament.genCode": "manager",
  // 比赛批量收录像（2026-11-13 三期：清单行「收录像」弹窗输入多个录像 ID 一次性挂接）
  "tournament.addVideos": "manager",
  // 录像挂接比赛（2026-11-13 二期：录像管理手动将录像加入比赛）
  "video.tournament": "manager",
  // 给比赛完赛名单发系统广播（2026-11-29 张老师需求）：后台比赛清单完赛名单弹层入口，
  // 收件人=该场完赛玩家（服务端重算，不信任前端传 UID）；触达面小于全站广播，与
  // 单发系统消息 user.sendSystemMessage 同级 manager 可用
  "tournament.broadcastFinishers": "manager",
  // 比赛奖金管理（2026-11-30 张老师需求）：后台已结束比赛「奖金管理」页——加/删自定义列、
  // 改单元格金额、切发放状态、一键填写（GLM 解读分配方案）。涉钱，仅超级管理员可用
  "tournament.prize.setColumns": "administrator",
  "tournament.prize.setCell": "administrator",
  "tournament.prize.setPaid": "administrator",
  "tournament.prize.autofill": "administrator",
  // 奖金名单广播（2026-12-03 张老师需求）：奖金管理页一键给名单里所有玩家发系统通知
  // （每人一条，带名次/金额/发放状态个性化文案）。涉钱口径的对外宣告，同列超管
  "tournament.prize.broadcast": "administrator",
  "site.setMaintenance": "administrator",
  // API key 管理（2026-10-24 公开 API 体系）：签发/吊销都是超管权限——
  // key 即数据出口凭据，签发对象需张老师把关
  "apikey.create": "administrator",
  "apikey.revoke": "administrator",
  "apikey.restore": "administrator",
  "apikey.delete": "administrator",
  "apikey.setRateLimit": "administrator",
  // 编辑/轮转（2026-12-02 张老师需求）：与既有 key 管理操作同级，仅超管
  "apikey.update": "administrator",
  "apikey.rotate": "administrator",
};

// ---------- 参数工具 ----------

const toId = (v: unknown): number | null => {
  const n = parseInt(String(v ?? ""), 10);
  return Number.isInteger(n) && n > 0 ? n : null;
};
const toBool = (v: unknown): boolean => v === true || v === "1" || v === 1 || v === "true";
const toText = (v: unknown, max: number): string => String(v ?? "").trim().slice(0, max);

/** 「YYYY-MM-DD HH:mm」按北京时间解析为 Unix 秒（比赛起止时间用）；非法返回 null */
const resolveCstMinute = (raw: unknown): number | null => {
  const s = String(raw ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(s)) return null;
  const t = Date.parse(`${s.replace(" ", "T")}:00+08:00`);
  return Number.isNaN(t) ? null : Math.floor(t / 1000);
};

/** 登记日期 → 落库时间（2026-10-30 张老师：赞助/支出登记可选日期，默认今天）。
 *  不传或传今天 = 沿用当前时刻；历史日期 = 该日北京时间 12:00（前台按 Y-m-d 展示，
 *  正午保证同日多笔排序稳定）；拒绝未来日期与非法格式。 */
const resolveRegTime = (raw: unknown): { t: bigint } | { error: string } => {
  const s = String(raw ?? "").trim();
  const todayCst = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  if (!s || s === todayCst) return { t: BigInt(now()) };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T12:00:00+08:00`))) {
    return { error: "参数错误：日期格式应为 YYYY-MM-DD" };
  }
  const sec = Math.floor(Date.parse(`${s}T12:00:00+08:00`) / 1000);
  if (sec > Math.floor(Date.now() / 1000)) return { error: "参数错误：日期不能超过今天" };
  return { t: BigInt(sec) };
};

const ROLE_NAMES: Record<number, string> = { 0: "普通玩家", 10: "管理员", 100: "超级管理员" };

// ---------- 主入口 ----------

export async function runOp(
  op: string,
  params: Record<string, unknown>,
  actor: SessionUser,
  ip: string
): Promise<OpResult> {
  const level = OP_LEVELS[op];
  if (!level) return { ok: false, error: `未知操作：${op}` };
  const allowed = level === "administrator" ? actor.role === USER_ROLE.ADMINISTRATOR : isManager(actor.role);
  if (!allowed)
    return {
      ok: false,
      error: level === "administrator" ? "权限不足：该操作仅超级管理员可用" : "权限不足：该操作仅管理员可用",
    };

  const res = await dispatch(op, params, actor);
  if (res.ok) {
    await logAdmin({
      user: actor.uid,
      action: op,
      target: op.split(".")[0],
      targetId: toId(params.id) ?? toId(params.userId) ?? 0,
      // 日志留档脱敏版（2026-10-27）：有 logDetail 用 logDetail，防明文凭据落日志页
      detail: res.logDetail ?? res.message,
      ip,
    });
  }
  return res;
}

/** 撤下 BBS 回复的评论动态（type=52，kind=bbs）——含无 cid 存量行退避（口径同 lib/bbs.ts commentNewsWhere） */
async function deleteReplyNews(tx: Prisma.TransactionClient, replyUser: bigint, postId: bigint, replyId: number) {
  await tx.news.deleteMany({
    where: {
      type: NEWS_TYPE.COMMENT,
      OR: [
        { user: replyUser, reference: postId, detailsData: { contains: `"cid":${replyId}}` } },
        { user: replyUser, reference: postId, detailsData: { contains: '"kind":"bbs"', not: { contains: '"cid"' } } },
      ],
    },
  });
}

async function dispatch(
  op: string,
  p: Record<string, unknown>,
  actor: SessionUser
): Promise<OpResult> {
  switch (op) {
    // ---------- 玩家 ----------
    case "user.setStatus": {
      const id = toId(p.id);
      const status = parseInt(String(p.status ?? ""), 10);
      if (!id) return { ok: false, error: "参数错误：缺少玩家 ID" };
      if (status !== 0 && status !== -1) return { ok: false, error: "参数错误：状态只能为 0（正常）或 -1（封禁）" };
      if (id === actor.uid) return { ok: false, error: "不能封禁自己" };
      const user = await prisma.user.findUnique({ where: { id: BigInt(id) } });
      if (!user) return { ok: false, error: "玩家不存在" };

      if (status === 0) {
        // 解封：连坐封禁的录像按 status_bak 精确恢复（2026-10-16 张老师拍板）
        const restored = await unbanUser(id);
        return {
          ok: true,
          message: `解封玩家 ${user.chineseName}（#${id}）${restored > 0 ? `，恢复连坐录像 ${restored} 部` : ""}`,
        };
      }

      // 封禁：时长（duration key，缺省永久）+ 可选连坐录像（banVideos）
      const duration = toText(p.duration ?? "0", 8) || "0";
      const banUntil = banUntilFromKey(duration);
      if (banUntil === null) return { ok: false, error: "参数错误：非法封禁时长" };
      const ts = BigInt(now());
      let bannedVideos = 0;
      if (toBool(p.banVideos)) {
        // 连坐：待审(10)/已通过(20) → 0，status_bak 记原值供解禁恢复；单独屏蔽(0) 的不动。
        // 审核人=执行封禁的管理员（2026-11-19 张老师定：谁封账号，连坐录像的审核人就填谁；
        // review_time 同步落——审核列表「审核人」列不再显示 —）。review_user 用 COALESCE
        // 保持「保留原值」语义兼容可能的人工审核史。
        const r = await prisma.$executeRaw`
          UPDATE video SET status_bak = status, status = ${VIDEO_STATUS.BANNED}, update_time = ${ts},
            review_user = COALESCE(review_user, ${BigInt(actor.uid)}), review_time = COALESCE(review_time, ${ts})
          WHERE user = ${BigInt(id)} AND status IN (${VIDEO_STATUS.NORMAL}, ${VIDEO_STATUS.REVIEWED})`;
        bannedVideos = Number(r);
      }
      await prisma.user.update({
        where: { id: BigInt(id) },
        data: { status: -1, banUntil: BigInt(banUntil), updateTime: ts },
      });
      // 名次落盘（2026-10-22 张老师定）：上榜用户被封 → 出榜，位次在后者前移；
      // 失败不阻断封禁，读取侧自愈兜底（未上榜用户 leave 为 no-op）
      await safeRankOp(() => rankLeave(prisma, BigInt(id)), `ban leave #${id}`);
      const durLabel = banUntil === 0 ? "永久" : `至 ${formatDate(banUntil, "Y-m-d H:i")}`;
      return {
        ok: true,
        message: `封禁玩家 ${user.chineseName}（#${id}），时长${durLabel}${bannedVideos > 0 ? `，同步封禁录像 ${bannedVideos} 部` : "，录像不动"}`,
      };
    }

    case "user.setRole": {
      const id = toId(p.id);
      const role = parseInt(String(p.role ?? ""), 10);
      if (!id) return { ok: false, error: "参数错误：缺少玩家 ID" };
      if (![USER_ROLE.PLAYER, USER_ROLE.MANAGER, USER_ROLE.ADMINISTRATOR].includes(role as 0 | 10 | 100)) {
        return { ok: false, error: "参数错误：角色只能为 0 / 10 / 100" };
      }
      if (id === actor.uid) return { ok: false, error: "不能修改自己的角色（防止误操作锁死后台）" };
      const auth = await prisma.userAuth.findUnique({ where: { id: BigInt(id) } });
      if (!auth) return { ok: false, error: "该玩家没有账号记录，无法调整角色" };
      await prisma.userAuth.update({
        where: { id: BigInt(id) },
        data: { role, updateTime: BigInt(now()) },
      });
      return { ok: true, message: `将 ${auth.username}（#${id}）角色改为「${ROLE_NAMES[role]}」` };
    }

    case "user.setTrusted": {
      const id = toId(p.id);
      if (!id) return { ok: false, error: "参数错误：缺少玩家 ID" };
      const trusted = toBool(p.trusted);
      const user = await prisma.user.findUnique({ where: { id: BigInt(id) }, select: { chineseName: true, trusted: true } });
      if (!user) return { ok: false, error: "玩家不存在" };
      if (user.trusted === trusted) {
        return { ok: false, error: trusted ? "该玩家已在可信用户组" : "该玩家本就不在可信用户组" };
      }
      await prisma.user.update({ where: { id: BigInt(id) }, data: { trusted } });
      // 联动重分拣该用户全部待审录像（量小，逐盘跑同一 triageVideo 口径）：
      // 加入 → 清掉仅 STNB 命中的标记；移出 → 补回 STNB 检查，池子即时对齐新口径
      const pending = await prisma.video.findMany({ where: { user: BigInt(id), status: VIDEO_STATUS.NORMAL }, select: { id: true } });
      const { triageVideo } = await import("@/lib/video-triage");
      for (const { id: vid } of pending) await triageVideo(Number(vid));
      return {
        ok: true,
        message: `${user.chineseName}（#${id}）已${trusted ? "加入" : "移出"}可信用户组${pending.length ? `，已重分拣其待审录像 ${pending.length} 部` : ""}`,
      };
    }

    case "user.clearCheatPenalty": {
      /* 移出低信任用户组（2026-10-27 张老师定，列表与详情页共用同一 op）：
         ① 清 rank_ban_until（练习页排名模式禁用）+ low_trust_until（反作弊标记）；
         ② 记 low_trust_exempt = 本次时刻（屏蔽史豁免：早于此刻的屏蔽录像不再作为入组依据，
            之后再有录像被屏蔽时弹窗选择「加入」才会重新入组）；
         ③ 可选 restoreBlocked：同时把名下独立屏蔽的录像恢复为「通过」（成绩回榜、参与排名），
            封禁连坐（status_bak≠0）的不动——那些由解禁流程负责恢复；
         ④ 重分拣其待审录像（低信任硬规则解除后可回免核定池） */
      const id = toId(p.id);
      if (!id) return { ok: false, error: "参数错误：缺少玩家 ID" };
      const restoreBlocked = toBool(p.restoreBlocked);
      const user = await prisma.user.findUnique({
        where: { id: BigInt(id) },
        select: { chineseName: true, rankBanUntil: true, lowTrustUntil: true, lowTrustExempt: true },
      });
      if (!user) return { ok: false, error: "玩家不存在" };
      const t = now();
      const blockedHistory = await loadBlockedHistoryOf(id);
      const state = lowTrustState(user, blockedHistory, t);
      const rankBanned = Number(user.rankBanUntil) > t;
      if (!state.member && !rankBanned) {
        return { ok: false, error: "该玩家不在低信任用户组（无生效标记、无未豁免的屏蔽史）" };
      }

      await prisma.user.update({
        where: { id: BigInt(id) },
        data: { rankBanUntil: BigInt(0), lowTrustUntil: BigInt(0), lowTrustExempt: BigInt(t) },
      });

      // 同时解除屏蔽（可选）：只处理独立屏蔽的录像，封禁连坐交给解禁流程
      let restored = 0;
      if (restoreBlocked) {
        const blocked = await prisma.video.findMany({
          where: { user: BigInt(id), status: VIDEO_STATUS.BANNED, statusBak: 0 },
          select: { id: true },
          orderBy: { id: "asc" },
        });
        for (const v of blocked) {
          // 已在处置面板人工确认过，跳过「先看后审」闸（那条闸防的是批量盲过免核定池）
          const r = await reviewVideo(actor.uid, actor.role, Number(v.id), VIDEO_STATUS.REVIEWED, {
            skipWatchCheck: true,
          });
          if (r.ok) restored += 1;
        }
      }

      const pending = await prisma.video.findMany({ where: { user: BigInt(id), status: VIDEO_STATUS.NORMAL }, select: { id: true } });
      const { triageVideo } = await import("@/lib/video-triage");
      for (const { id: vid } of pending) await triageVideo(Number(vid));

      const parts = ["已移出低信任用户组", "排名模式已恢复"];
      if (restored) parts.push(`已恢复被屏蔽录像 ${restored} 部`);
      if (state.blockedCount > 0 && !restored) parts.push(`名下 ${state.blockedCount} 部屏蔽录像保持屏蔽`);
      return { ok: true, message: `${user.chineseName}（#${id}）${parts.join("，")}` };
    }

    case "cheat.confirm": {
      /* 作弊核实（2026-10-27 张老师定）：探测命中只禁排名；管理员核实后
         在此转低信任（7 天：上传限 5/日 + 全量人工审），rank_ban 同步改为
         7 天（核实即实锤，从复核时刻重计——不复用命中期的 24h，两档时长
         必须在写库与玩家可见文案上一致） */
      const id = toId(p.reportId);
      if (!id) return { ok: false, error: "参数错误：缺少上报 ID" };
      const report = await prisma.cheatReport.findUnique({ where: { id: BigInt(id) } });
      if (!report) return { ok: false, error: "上报记录不存在" };
      const user = await prisma.user.findUnique({
        where: { id: report.user },
        select: { chineseName: true },
      });
      const t = now();
      // 核实成立＝封 7 天：低信任与排名禁用同一窗口（2026-10-27 张老师定）
      const BAN_SEC = 7 * 24 * 3600;
      await prisma.user.update({
        where: { id: report.user },
        data: {
          rankBanUntil: BigInt(t + BAN_SEC),
          lowTrustUntil: BigInt(t + BAN_SEC),
        },
      });
      await prisma.cheatReport.update({
        where: { id: BigInt(id) },
        data: { resolved: 1, resolver: BigInt(actor.uid), resolvedTime: BigInt(t) },
      });
      /* 系统消息（2026-10-27 张老师定：恢复发送）——核实成立要给玩家一个明确
         结论，文案与复核页按钮气泡「发送：xxxx」共用 CHEAT_CONFIRM_NOTICE 常量，
         保证看到的和收到的逐字一致。失败不阻断处置 */
      try {
        await sendSystemMessage(Number(report.user), CHEAT_CONFIRM_NOTICE);
      } catch { /* 消息失败不阻断 */ }
      const pending = await prisma.video.findMany({ where: { user: report.user, status: VIDEO_STATUS.NORMAL }, select: { id: true } });
      const { triageVideo } = await import("@/lib/video-triage");
      for (const { id: vid } of pending) await triageVideo(Number(vid));
      return {
        ok: true,
        message: `已确认「${user?.chineseName ?? report.user}」作弊：转低信任用户组（7 天限流+全量人工审），排名模式禁用 7 天，已发系统消息告知${pending.length ? `，重分拣待审录像 ${pending.length} 部` : ""}`,
      };
    }

    case "cheat.dismiss": {
      /* 误报解除（2026-10-27）：核实为误报（扩展类等）——清除排名禁用，
         上报标记已复核；低信任不受影响（本就未自动转入） */
      const id = toId(p.reportId);
      if (!id) return { ok: false, error: "参数错误：缺少上报 ID" };
      const report = await prisma.cheatReport.findUnique({ where: { id: BigInt(id) } });
      if (!report) return { ok: false, error: "上报记录不存在" };
      const user = await prisma.user.findUnique({
        where: { id: report.user },
        select: { chineseName: true },
      });
      const t = now();
      /* 误报＝完全恢复（2026-10-27 张老师定）：排名禁用 + 低信任标记一并清除
         （低信任虽不自动转入，但可能经其它路径存在——统一清零兜底），并发
         系统消息告知玩家已恢复 */
      await prisma.user.update({
        where: { id: report.user },
        data: { rankBanUntil: BigInt(0), lowTrustUntil: BigInt(0) },
      });
      await prisma.cheatReport.update({
        where: { id: BigInt(id) },
        data: { resolved: 2, resolver: BigInt(actor.uid), resolvedTime: BigInt(t) },
      });
      try {
        await sendSystemMessage(Number(report.user), CHEAT_DISMISS_NOTICE);
      } catch { /* 消息失败不阻断 */ }
      const pending = await prisma.video.findMany({ where: { user: report.user, status: VIDEO_STATUS.NORMAL }, select: { id: true } });
      const { triageVideo } = await import("@/lib/video-triage");
      for (const { id: vid } of pending) await triageVideo(Number(vid));
      return {
        ok: true,
        message: `已判定「${user?.chineseName ?? report.user}」为误报：排名模式禁用与低信任标记均已解除，已发系统消息告知${pending.length ? `，重分拣待审录像 ${pending.length} 部` : ""}`,
      };
    }

    case "user.setRankBan": {
      /* 排名模式开关（2026-10-27 张老师定；2026-10-29 时长可选）：账号处置面板直接管理——
         on=禁用（四档时长：24小时/7天/一个月/永久，缺省 24h 与探测命中同款），
         off=手动解禁；不动低信任。永久用远期哨兵 RANK_BAN_PERMANENT（0=未禁用） */
      const id = toId(p.id);
      const on = p.on === 1 || p.on === true;
      if (!id) return { ok: false, error: "参数错误：缺少玩家 ID" };
      const user = await prisma.user.findUnique({
        where: { id: BigInt(id) },
        select: { chineseName: true, rankBanUntil: true },
      });
      if (!user) return { ok: false, error: "玩家不存在" };
      const t = now();
      if (on) {
        const key = toText(p.duration ?? "24h", 8) || "24h";
        const opt = RANK_BAN_DURATIONS.find(([k]) => k === key);
        if (!opt) return { ok: false, error: "参数错误：非法禁用时长" };
        const [, label, sec] = opt;
        const until = sec > 0 ? t + sec : RANK_BAN_PERMANENT;
        await prisma.user.update({ where: { id: BigInt(id) }, data: { rankBanUntil: BigInt(until) } });
        return { ok: true, message: `${user.chineseName}（#${id}）排名模式已禁用（${label}）` };
      }
      if (Number(user.rankBanUntil) <= t) {
        return { ok: false, error: "该玩家排名模式未被禁用" };
      }
      await prisma.user.update({ where: { id: BigInt(id) }, data: { rankBanUntil: BigInt(0) } });
      return { ok: true, message: `${user.chineseName}（#${id}）排名模式已解禁` };
    }

    case "user.setLowTrust": {
      /* 手动加入低信任组（2026-10-27 张老师定）：封 7 天——低信任（上传限 5/日 + 全量
         人工审核）与排名禁用同一 7 天窗口，与 cheat.confirm 核实口径保持一致 */
      const id = toId(p.id);
      if (!id) return { ok: false, error: "参数错误：缺少玩家 ID" };
      const user = await prisma.user.findUnique({
        where: { id: BigInt(id) },
        select: { chineseName: true, lowTrustUntil: true },
      });
      if (!user) return { ok: false, error: "玩家不存在" };
      const t = now();
      if (Number(user.lowTrustUntil) > t) {
        return { ok: false, error: "该玩家已在低信任用户组（标记生效中）" };
      }
      const BAN_SEC = 7 * 24 * 3600;
      await prisma.user.update({
        where: { id: BigInt(id) },
        data: { lowTrustUntil: BigInt(t + BAN_SEC), rankBanUntil: BigInt(t + BAN_SEC) },
      });
      try {
        await sendSystemMessage(id, "经系统检测，您在排行模式中存在作弊行为，已将您移入低信任用户组（7 天内上传录像每日限 5 部且需人工审核），排行模式禁用 7 天。如有异议请联系管理员。");
      } catch { /* 消息失败不阻断 */ }
      const pending = await prisma.video.findMany({ where: { user: BigInt(id), status: VIDEO_STATUS.NORMAL }, select: { id: true } });
      const { triageVideo } = await import("@/lib/video-triage");
      for (const { id: vid } of pending) await triageVideo(Number(vid));
      return {
        ok: true,
        message: `${user.chineseName}（#${id}）已加入低信任用户组，排行模式已禁用，已发系统消息告知`,
      };
    }

    case "user.resetPassword": {
      const id = toId(p.id);
      if (!id) return { ok: false, error: "参数错误：缺少玩家 ID" };
      const auth = await prisma.userAuth.findUnique({ where: { id: BigInt(id) } });
      if (!auth) return { ok: false, error: "该玩家没有账号记录" };
      // 普通管理员（role 10）只能重置普通用户（role 0）密码，不能动自己或其他管理员/超管账号；
      // 超管（role 100）不受目标角色限制（2026-12-29 张老师定）
      if (actor.role !== USER_ROLE.ADMINISTRATOR && auth.role !== USER_ROLE.PLAYER) {
        return { ok: false, error: "权限不足：管理员只能重置普通用户的密码" };
      }
      const given = toText(p.password, 32);
      // 未指定则生成 10 位随机密码（去掉易混字符 0/O/1/l/I）
      const password = given || randomPassword(10);
      if (password.length < 6) return { ok: false, error: "密码至少 6 位" };
      await prisma.userAuth.update({
        where: { id: BigInt(id) },
        data: { password: hashPassword(password, auth.salt), updateTime: BigInt(now()) },
      });
      // 重置密码同步吊销全部旧会话（2026-12-02 张老师定）：与前台改密同口径，
      // 持有旧 cookie 的设备（含可能的盗号者）≤60s 内全部失效
      await revokeUserSessions(id);
      await prisma.passwordToken.deleteMany({ where: { user: BigInt(id) } });
      // 明文密码只回显给操作人（气泡提示）；日志只留事实，不落明文（2026-10-27 修复）
      return {
        ok: true,
        message: `重置 ${auth.username}（#${id}）密码为：${password}（全部已登录设备已吊销，需重新登录）`,
        logDetail: `重置 ${auth.username}（#${id}）的密码`,
      };
    }

    case "user.kickSessions": {
      /* 踢下线（2026-12-02 张老师定，张一零号被判例）：吊销该玩家已签发的全部
         会话 cookie——JWT 无服务端吊销，此前改密码也踢不掉存量 cookie。置
         session_valid_after=now 后，iat 早于它的会话（含存量无 iat 的旧 token）
         按 未登录 处理，≤60s（getSession 封禁探测缓存 TTL）全站生效。
         不动密码不封号：本人重新登录即可，适合「账号被别人挂着」的处置场景。 */
      const id = toId(p.id);
      if (!id) return { ok: false, error: "参数错误：缺少玩家 ID" };
      const user = await prisma.user.findUnique({
        where: { id: BigInt(id) },
        select: { chineseName: true },
      });
      if (!user) return { ok: false, error: "玩家不存在" };
      await revokeUserSessions(id);
      return {
        ok: true,
        message: `${user.chineseName}（#${id}）的全部已登录设备将在 1 分钟内被踢下线，需重新登录`,
        logDetail: `吊销 ${user.chineseName}（#${id}）的全部会话`,
      };
    }

    case "user.editProfile": {
      /* 编辑玩家资料（2026-11-02 张老师需求）：后台处置面板可修改玩家填写的全部资料——
         中文名/英文名/性别/地区（user 表）+ 昵称/QQ/鼠标/鼠标垫/爱好/生日（user_info 表）。
         校验口径：姓名与注册同规（2~6 汉字 + 拼音格式/词数），文本字段长度与前台
         「编辑资料」同限，地区白名单同 /api/account/profile（历史遗留值视为不改）。
         地区变化时 user 与 user_rank 同事务搬位（applyRankAreaChange，口径同前台）；
         变更摘要只列有变化的字段，全部一致则不刷库不落日志。 */
      const id = toId(p.id);
      if (!id) return { ok: false, error: "参数错误：缺少玩家 ID" };
      const [user, info] = await Promise.all([
        prisma.user.findUnique({ where: { id: BigInt(id) } }),
        prisma.userInfo.findUnique({ where: { id: BigInt(id) } }),
      ]);
      if (!user) return { ok: false, error: "玩家不存在" };

      // 中文名/英文名：中文站注册同旧规则；2026-12-10 起放宽——英文站注册用户的
      // Full name（Jean-Luc Picard 这类）也合法（normalizeFullName），此时中文名是
      // 系统译名，与拼音词数无对应关系，故「词数=字数」只在旧拼音规则通过时校验
      const chineseName = toText(p.chineseName, 12);
      const englishName = toText(p.englishName, 48); // 列宽已从 Char(32) 加宽到 Char(48)
      if (!CHINESE_NAME_RE.test(chineseName))
        return { ok: false, error: "参数错误：中文姓名不合法（2~6 个汉字）" };
      const pinyinOk = ENGLISH_NAME_RE.test(englishName);
      if (!pinyinOk && !normalizeFullName(englishName))
        return { ok: false, error: "参数错误：姓名格式不合法（拼音每词首字母大写，或 2~48 字符的 Full name）" };
      if (pinyinOk && englishName.trim().split(/\s+/).length !== [...chineseName].length)
        return { ok: false, error: "参数错误：拼音词数与姓名字数不一致" };

      const sex = parseInt(String(p.sex ?? ""), 10);
      if (sex !== 0 && sex !== 1) return { ok: false, error: "参数错误：性别不合法" };

      // 地区：白名单内才可写；不在白名单但等于库中现值（历史遗留「xx&xx」）视为不修改
      const areaRaw = toText(p.area, 12);
      const areaLegal = (AREA_LIST as readonly string[]).includes(areaRaw);
      if (!areaLegal && areaRaw !== user.area) return { ok: false, error: "参数错误：地区不合法" };

      // 国家（2026-12-10 英文站注册）：显式传非空才修改，留空=保持不变。
      // 联动：非 CN → 地区强制「海外」（名次搬位由下方 areaFinal 统一处理）；
      //        CN → 地区必须落在省级白名单（历史遗留值须重选）
      // 2026-12-11 张老师定口径：country 非 CN 一律 area=海外——含「country 留空
      // 不修改」情形（此前只在显式改国籍时强制，管理员单独改地区会把外国人
      // 搬进省级区、重新混入地区榜）。前注册/资料页两路径已是此口径。
      const countryRaw = toText(p.country, 2).toUpperCase();
      let countryFinal: string | undefined; // undefined=不修改
      if (countryRaw) {
        if (!isCountryCode(countryRaw)) return { ok: false, error: "参数错误：国家不合法" };
        if (countryRaw !== user.country) countryFinal = countryRaw;
      }
      const effectiveCountry = countryFinal ?? user.country;
      let areaFinal = areaRaw;
      if (effectiveCountry !== COUNTRY_CN) areaFinal = AREA_OVERSEAS;
      if (effectiveCountry === COUNTRY_CN && !areaLegal && areaRaw !== user.area)
        return { ok: false, error: "参数错误：国家为中国时地区必须是省级行政区" };
      const areaChanged = areaFinal !== user.area && (areaLegal || areaFinal === AREA_OVERSEAS);

      // user_info 文本字段：上限与前台「编辑资料」同口径
      const profileLimits = { nickname: 10, qq: 15, mouse: 30, pad: 30, interest: 50 } as const;
      const profileLabels = { nickname: "昵称", qq: "QQ", mouse: "鼠标", pad: "鼠标垫", interest: "爱好" };
      const profile: Record<string, string> = {};
      for (const [key, limit] of Object.entries(profileLimits)) {
        const v = toText(p[key], limit + 10);
        if ([...v].length > limit)
          return { ok: false, error: `参数错误：${profileLabels[key as keyof typeof profileLimits]} 不能超过 ${limit} 个字` };
        profile[key] = v;
      }

      // 生日：留空=不修改；填写须为合法且不晚于今天的日期
      let birthday: bigint | undefined;
      const birthdayRaw = toText(p.birthday, 10);
      if (birthdayRaw) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(birthdayRaw))
          return { ok: false, error: "参数错误：生日格式应为 YYYY-MM-DD" };
        const d = new Date(`${birthdayRaw}T12:00:00+08:00`);
        if (Number.isNaN(d.getTime()) || d.getFullYear() !== parseInt(birthdayRaw.slice(0, 4), 10))
          return { ok: false, error: "参数错误：生日不是有效日期" };
        if (d.getTime() > Date.now()) return { ok: false, error: "参数错误：生日不能是将来的日期" };
        birthday = BigInt(Math.floor(d.getTime() / 1000));
      }

      // 变更摘要：只列有变化的字段；全部一致则不刷库不落日志
      const changes: string[] = [];
      const diff = (name: string, prev: string | number, next: string | number) => {
        if (String(prev) !== String(next)) changes.push(`${name}「${prev || "空"}」→「${next || "空"}」`);
      };
      diff("中文名", user.chineseName, chineseName);
      diff("英文名", user.englishName, englishName);
      diff("性别", user.sex ? "男" : "女", sex ? "男" : "女");
      diff("地区", user.area, areaFinal);
      if (countryFinal !== undefined) diff("国家", user.country || "空", countryFinal);
      diff("昵称", info?.nickname ?? "", profile.nickname);
      diff("QQ", info?.qq ?? "", profile.qq);
      diff("鼠标", info?.mouse ?? "", profile.mouse);
      diff("鼠标垫", info?.pad ?? "", profile.pad);
      diff("爱好", info?.interest ?? "", profile.interest);
      const prevBirthday = info?.birthday ?? BigInt(0);
      if (birthday !== undefined) {
        if (birthday === prevBirthday) birthday = undefined;
        else
          changes.push(
            `生日「${prevBirthday ? formatDate(Number(prevBirthday), "Y-m-d") : "空"}」→「${formatDate(Number(birthday), "Y-m-d")}」`
          );
      }
      if (!changes.length) return { ok: false, error: "提交内容与当前资料一致，无需保存" };

      const ts = BigInt(now());
      await prisma.$transaction(async (tx) => {
        await tx.user.update({
          where: { id: BigInt(id) },
          data: {
            chineseName,
            englishName,
            sex,
            ...(areaChanged ? { area: areaFinal } : {}),
            ...(countryFinal !== undefined ? { country: countryFinal } : {}),
            updateTime: ts,
          },
        });
        await tx.userInfo.upsert({
          where: { id: BigInt(id) },
          create: {
            id: BigInt(id),
            nickname: profile.nickname,
            qq: profile.qq,
            mouse: profile.mouse,
            pad: profile.pad,
            interest: profile.interest,
            ...(birthday !== undefined ? { birthday } : {}),
            createTime: ts,
            updateTime: ts,
          },
          update: {
            nickname: profile.nickname,
            qq: profile.qq,
            mouse: profile.mouse,
            pad: profile.pad,
            interest: profile.interest,
            ...(birthday !== undefined ? { birthday } : {}),
            updateTime: ts,
          },
        });
        // 地区变化：user_rank 同事务搬位（名次落盘的 area/area_pos 跟着走，口径同前台改资料）
        if (areaChanged) await applyRankAreaChange(tx, id, user.area, areaFinal);
      });
      return { ok: true, message: `已更新 ${chineseName}（#${id}）的资料：${changes.join("、")}` };
    }

    case "user.removeAvatar": {
      /* 手动撤下头像（2026-11-19 张老师需求）：avatar 置 "0"（无头像态，全站按默认图渲染）。
         只清标记不动实体文件（/uploads/avatar/… 与 /images/player/{id}.jpg 都留在磁盘），
         用户随时重新上传即自然覆盖；photo 墙老用户的照片墙判据已收紧为 avatar==='1'
         （user/[id] 与 account 两处 hasWallPhoto 逻辑），置 0 后前台立即不显示。
         OAuth 外链头像也可撤（置 0 后 QQ/微信登录不会自动回写——hasOwnAvatarPhoto
         只认上传路径与 "1"，"0" 视为「还没传照片」才会同步，而同步走审核队列需人工通过，
         实际回写只发生在用户主动绑定/确认时）。 */
      const id = toId(p.id);
      if (!id) return { ok: false, error: "参数错误：缺少玩家 ID" };
      const user = await prisma.user.findUnique({ where: { id: BigInt(id) }, select: { chineseName: true, avatar: true } });
      if (!user) return { ok: false, error: "玩家不存在" };
      if (isDefaultAvatar(user.avatar)) return { ok: false, error: "该玩家本就没有头像" };
      const prev = user.avatar;
      await prisma.user.update({ where: { id: BigInt(id) }, data: { avatar: "0", updateTime: BigInt(now()) } });
      // 同步撤下其待审头像（若有）：撤的是「当前对外形象」，新传的那张不该再替上来
      await prisma.avatarReview.updateMany({
        where: { user: BigInt(id), status: AVATAR_REVIEW_STATUS.PENDING },
        data: {
          status: AVATAR_REVIEW_STATUS.REJECTED,
          reviewer: BigInt(actor.uid),
          reviewTime: BigInt(now()),
          reason: "管理员撤下头像",
        },
      });
      const prevLabel = prev === "1" ? "旧站照片墙照片" : prev.startsWith("http") ? "OAuth 外链头像" : "上传头像";
      return {
        ok: true,
        message: `已撤下 ${user.chineseName}（#${id}）的头像（${prevLabel}），全站恢复默认图`,
        logDetail: `撤下 ${user.chineseName}（#${id}）的头像（原值 ${prevLabel}），实体文件保留`,
      };
    }

    case "user.delete": {
      const id = toId(p.id);
      if (!id) return { ok: false, error: "参数错误：缺少玩家 ID" };
      if (id === actor.uid) return { ok: false, error: "不能删除自己的账号" };
      const auth = await prisma.userAuth.findUnique({ where: { id: BigInt(id) } });
      if (!auth) return { ok: false, error: "该玩家没有账号记录" };
      // 只有没有任何录像和论坛主题的玩家才能注销（2026-10-13 张老师定）；有内容的请改用封禁
      const [videoCount, postCount] = await Promise.all([
        prisma.video.count({ where: { user: BigInt(id) } }),
        prisma.bbsPost.count({ where: { user: BigInt(id) } }),
      ]);
      if (videoCount > 0 || postCount > 0) {
        return {
          ok: false,
          error: `不能注销：该玩家已有 ${videoCount} 部录像、${postCount} 篇论坛主题；请改用「封禁账号」`,
        };
      }
      // 仅注销登录凭据（保留 user/成绩/录像，避免破坏排行与历史引用），并封禁；
      // 录像标识一并释放（2026-11-05 张老师要求）：user_sig.signature 唯一索引管归属，
      // 删掉后该标识文字即可被其他玩家重新注册
      const sigCount = await prisma.userSig.count({ where: { user: BigInt(id) } });
      await prisma.$transaction([
        prisma.userAuth.delete({ where: { id: BigInt(id) } }),
        prisma.user.update({ where: { id: BigInt(id) }, data: { status: -1, updateTime: BigInt(now()) } }),
        prisma.userOauth.deleteMany({ where: { userId: BigInt(id) } }),
        prisma.passwordToken.deleteMany({ where: { user: BigInt(id) } }),
        prisma.userSig.deleteMany({ where: { user: BigInt(id) } }),
      ]);
      return {
        ok: true,
        message: `注销账号 ${auth.username}（#${id}），账号数据保留、无法再登录；释放录像标识 ${sigCount} 条`,
      };
    }

    case "user.merge": {
      /* 账户合并（2026-11-01 张老师需求）：把源账户的全部数据并入目标账户，然后注销源账户。
         搬迁范围：录像（含 video_scores_* 六池成绩）、评论、论坛主题/回复、动态、
         站内信（收发双方）、赞助记录、每日一星及感言投票、扫雷历程、地盘人气、bbs 最后回复人指位、
         邮箱绑定（目标未绑时随迁；源未绑邮箱但登录名本身是邮箱时，随迁为未验证草稿——
         2026-11-09 张老师明确口径，35627→12699 实证：登录名邮箱不随迁会凭空丢失）、
         第三方绑定（按 provider 逐类随迁；目标已绑同类型则该类不迁，源行按注销口径删除）。
         可选步骤（弹窗勾选，默认不选）：登录凭据同步——勾选后目标账户改用源账户的
         登录名/密码/邮箱绑定登录（2026-11-09 张老师需求：用户忘记目标密码注册新号的场景）。
         衍生重算（各自口径对齐）：
         · user_scores(_nf) 六池：源行（含老站遗产无录像纪录）与目标行逐格取优合并，源行清零防双计；
         · 名次落盘：源账户出榜，目标账户出旧位后按合并成绩回榜（rankLeave/rankEnter 契约）；
         · STNB 榜：目标 3 级×flag/NF 重算，源行清除；
         · 纪录动态链：以合并后的 video_scores 为真相重放目标 flag 链（对齐 or/cr）；
         · user_stat 录像计数：按前台可见口径（status<>0）重算。
         最后与 user.delete 同口径注销源账户（删登录凭据/找回链接、置封禁、保留 user 行；
         录像标识 user_sig 随合并迁至目标账户，撞唯一键的源行删除）。 */
      const id = toId(p.id);
      const targetId = toId(p.targetId);
      // 登录凭据同步（2026-11-09 张老师需求）：弹窗勾选项，默认不选。勾选后目标账户改用
      // 源账户的登录名与密码登录（含邮箱绑定状态）——典型场景：用户忘记目标密码注册了新号
      const syncCred = toBool(p.syncCredentials);
      if (!id || !targetId) return { ok: false, error: "参数错误：缺少玩家 ID 或目标 ID" };
      if (id === targetId) return { ok: false, error: "目标账户不能是当前账户自己" };
      if (id === actor.uid) return { ok: false, error: "不能合并自己当前登录的账号" };
      const [srcUser, tgtUser, srcAuth, tgtAuth] = await Promise.all([
        prisma.user.findUnique({ where: { id: BigInt(id) } }),
        prisma.user.findUnique({ where: { id: BigInt(targetId) } }),
        prisma.userAuth.findUnique({ where: { id: BigInt(id) } }),
        prisma.userAuth.findUnique({ where: { id: BigInt(targetId) } }),
      ]);
      if (!srcUser) return { ok: false, error: "玩家不存在" };
      if (!tgtUser) return { ok: false, error: `目标玩家 #${targetId} 不存在` };
      if (!srcAuth) return { ok: false, error: "该玩家没有登录凭据（已注销），无需合并" };
      if (!tgtAuth) return { ok: false, error: `目标账户 #${targetId} 没有登录凭据，无法作为合并目标` };
      if (srcAuth.role >= USER_ROLE.MANAGER) return { ok: false, error: "管理员账号不能执行账户合并" };
      if (tgtUser.status !== 0) return { ok: false, error: "目标账户处于封禁状态，无法作为合并目标" };

      // 结果消息用计数（事务外并行取）
      const [videoCount, commentCount, postCount, replyCount, newsCount, srcOauthRows, tgtOauthRows] = await Promise.all([
        prisma.video.count({ where: { user: BigInt(id) } }),
        prisma.comment.count({ where: { user: BigInt(id) } }),
        prisma.bbsPost.count({ where: { user: BigInt(id) } }),
        prisma.bbsReply.count({ where: { user: BigInt(id) } }),
        prisma.news.count({ where: { user: BigInt(id) } }),
        prisma.userOauth.findMany({ where: { userId: BigInt(id) }, select: { provider: true } }),
        prisma.userOauth.findMany({ where: { userId: BigInt(targetId) }, select: { provider: true } }),
      ]);
      const oauthCount = srcOauthRows.length;
      const oauthDropped = srcOauthRows.filter((o) => tgtOauthRows.some((t) => t.provider === o.provider)).length;
      // 邮箱随迁判定（2026-11-09 张老师明确）：优先取绑定邮箱；未绑但登录名本身是邮箱
      // （老站口径：登录名=邮箱，找回密码同认）时按草稿随迁。目标已绑则一律不迁。
      const srcEmail = srcAuth.email ?? (EMAIL_RE.test(srcAuth.username) ? srcAuth.username : null);
      const emailNote = !srcEmail
        ? tgtAuth.email
          ? "源账户未绑邮箱"
          : "双方均未绑邮箱"
        : tgtAuth.email
          ? "目标已绑邮箱，源邮箱未迁"
          : srcAuth.email
            ? "邮箱已随迁"
            : "邮箱已随迁为未验证草稿（源登录名即邮箱）";

      const src = BigInt(id);
      const tgt = BigInt(targetId);
      const ts = BigInt(now());
      await prisma.$transaction(async (tx) => {
        // ① 名次：双方先出榜（源账户永久出榜；目标账户合并后按新成绩回榜）
        await rankLeave(tx, src);
        await rankLeave(tx, tgt);

        // ② 唯一键冲突预处理：扫雷历程（user+month 唯一）/ 感言投票（date+user 唯一）——
        //    与目标撞键的源行直接删除（目标保留自己的记录，源行无搬移价值），
        //    其余源行随后统一搬迁（下方 updateMany）
        const srcHistory = await tx.history.findMany({ where: { user: src }, select: { id: true, month: true } });
        for (const h of srcHistory) {
          const clash = await tx.history.findFirst({ where: { user: tgt, month: h.month }, select: { id: true } });
          if (clash) await tx.history.delete({ where: { id: h.id } });
        }
        const srcVotes = await tx.starVote.findMany({ where: { user: src }, select: { id: true, date: true } });
        for (const v of srcVotes) {
          const clash = await tx.starVote.findFirst({ where: { user: tgt, date: v.date }, select: { id: true } });
          if (clash) await tx.starVote.delete({ where: { id: v.id } });
        }
        //    地盘人气 click（user+ip+date 唯一）：同一人两账户常在同一天同 IP 访问过——撞键源行删除
        //    （目标保留自己的访问计数），其余行随 updateMany 搬迁（2026-11-01 生产 P2002 实证）
        const [srcClicks, tgtClicks] = await Promise.all([
          tx.click.findMany({ where: { user: src }, select: { ip: true, date: true } }),
          tx.click.findMany({ where: { user: tgt }, select: { ip: true, date: true } }),
        ]);
        const clickKeys = new Set(tgtClicks.map((c) => `${c.ip}|${c.date}`));
        const clickClashes = srcClicks.filter((c) => clickKeys.has(`${c.ip}|${c.date}`));
        if (clickClashes.length)
          await tx.click.deleteMany({ where: { user: src, OR: clickClashes.map((c) => ({ ip: c.ip, date: c.date })) } });

        // ③ 数据归属搬迁（video.reviewUser 审核人指位保留——那是后台审计事实，不随账户走）
        await tx.video.updateMany({ where: { user: src }, data: { user: tgt } });
        await tx.videoScoresBeg.updateMany({ where: { user: src }, data: { user: tgt } });
        await tx.videoScoresBegNf.updateMany({ where: { user: src }, data: { user: tgt } });
        await tx.videoScoresInt.updateMany({ where: { user: src }, data: { user: tgt } });
        await tx.videoScoresIntNf.updateMany({ where: { user: src }, data: { user: tgt } });
        await tx.videoScoresExp.updateMany({ where: { user: src }, data: { user: tgt } });
        await tx.videoScoresExpNf.updateMany({ where: { user: src }, data: { user: tgt } });
        await tx.comment.updateMany({ where: { user: src }, data: { user: tgt } });
        await tx.bbsPost.updateMany({ where: { user: src }, data: { user: tgt } });
        await tx.bbsReply.updateMany({ where: { user: src }, data: { user: tgt } });
        await tx.bbsPost.updateMany({ where: { lastReplyUser: src }, data: { lastReplyUser: tgt } });
        await tx.news.updateMany({ where: { user: src }, data: { user: tgt } });
        await tx.message.updateMany({ where: { fromUser: src }, data: { fromUser: tgt } });
        await tx.message.updateMany({ where: { toUser: src }, data: { toUser: tgt } });
        await tx.star.updateMany({ where: { user: src }, data: { user: tgt } });
        await tx.donate.updateMany({ where: { user: src }, data: { user: tgt } });
        await tx.click.updateMany({ where: { user: src }, data: { user: tgt } });
        // 第三方绑定随迁（2026-11-09 张老师明确）：按 provider 逐类判断——目标已绑该类
        // （如已绑 QQ）则该类源行不迁、按注销口径删除；未绑的类整类搬迁
        for (const provider of new Set(srcOauthRows.map((o) => o.provider))) {
          if (tgtOauthRows.some((t) => t.provider === provider)) {
            await tx.userOauth.deleteMany({ where: { userId: src, provider } });
          } else {
            await tx.userOauth.updateMany({ where: { userId: src, provider }, data: { userId: tgt } });
          }
        }
        // 历程 / 感言投票：冲突行已删，剩余行安全搬迁（不与目标撞唯一键）
        await tx.history.updateMany({ where: { user: src }, data: { user: tgt } });
        await tx.starVote.updateMany({ where: { user: src }, data: { user: tgt } });
        // 录像标识随迁（2026-11-05 张老师要求）：signature 唯一——与目标撞名的源行
        // 直接删除（目标已持有同名标识，无需重复注册），其余随 updateMany 搬迁
        const srcSigs = await tx.userSig.findMany({ where: { user: src }, select: { id: true, signature: true } });
        if (srcSigs.length) {
          const tgtSigSet = new Set(
            (await tx.userSig.findMany({ where: { user: tgt }, select: { signature: true } })).map((s) => s.signature)
          );
          const sigClash = srcSigs.filter((s) => tgtSigSet.has(s.signature));
          if (sigClash.length) await tx.userSig.deleteMany({ where: { id: { in: sigClash.map((s) => s.id) } } });
          await tx.userSig.updateMany({ where: { user: src }, data: { user: tgt } });
        }

        // ④ 邮箱绑定随迁（2026-11-09 张老师明确）：目标未绑邮箱时随迁（目标已绑则不覆盖，
        //    源邮箱随凭据注销释放）。源绑定邮箱按原验证状态迁；源未绑邮箱但登录名本身是
        //    邮箱时，随迁为未验证草稿（email_verified=0，找回密码不认草稿，用户可走正常
        //    流程验证——验证通过后登录名会同步换成邮箱）。
        //    email / emailToken 均 @unique——必须先清源行再设目标行，否则唯一键互撞（P2002）
        if (srcEmail && !tgtAuth.email) {
          await tx.userAuth.update({ where: { id: src }, data: { email: null, emailVerified: BigInt(0), emailToken: null } });
          await tx.userAuth.update({
            where: { id: tgt },
            data: srcAuth.email
              ? { email: srcAuth.email, emailVerified: srcAuth.emailVerified, emailToken: srcAuth.emailToken }
              : { email: srcEmail, emailVerified: BigInt(0), emailToken: null },
          });
        }

        // ⑤ 成绩六池 best-of 合并（flag + NF）：源行并入目标行、源行清零；返回目标 expTime 供纪录链快照
        const expSnapshot = await mergeUserScores(tx, false, id, targetId);
        await mergeUserScores(tx, true, id, targetId);

        // ⑥ 目标回榜（rankEnter 自查 status=0 与 sumTime>0，不满足即 no-op）
        await rankEnter(tx, tgt);

        // ⑦ STNB 榜落盘：目标按合并后的录像重算；源行清除（录像已全部迁走）
        for (const lv of VIDEO_LEVELS) {
          await refreshUserStnb(targetId, lv, tx);
          await refreshUserStnbNf(targetId, lv, tx);
        }
        await tx.userStnbBest.deleteMany({ where: { user: src } });
        await tx.userStnbBestNf.deleteMany({ where: { user: src } });

        // ⑦b BV 收集榜落盘（2026-12-15）：目标按合并后的录像重算；源行清除（同 STNB 榜惯例）
        await refreshUserBvCollection(targetId, false, tx);
        await refreshUserBvCollection(targetId, true, tx);
        await tx.userBvCollection.deleteMany({ where: { user: src } });

        // ⑧ user_stat 录像计数：目标按前台可见口径重算；源计数清零
        await recomputeUserStatVideos(tx, targetId);
        await tx.userStat.updateMany({ where: { id: src }, data: { begVideos: 0, intVideos: 0, expVideos: 0 } });

        // ⑨ 纪录动态链对齐：以合并后的 video_scores 为真相，重放目标三个级别的 flag 链
        for (const lv of VIDEO_LEVELS) {
          await syncRecordNewsChain(tx, targetId, lv, { expTime: expSnapshot });
        }

        // ⑩ 注销源账户（user.delete 同口径：删凭据/找回链接、置封禁、保留 user 行；
        //    user_sig 已随合并迁走，源账户不再持有任何标识）
        await tx.userAuth.delete({ where: { id: src } });
        // ⑪ 登录凭据同步（弹窗勾选，默认不选）：把源账户的登录名/密码/邮箱绑定整体
        //    同步给目标账户。必须在源凭据行删除之后执行——username/email 均 @unique，
        //    源行删除即释放两个唯一键，目标才可安全接管。
        if (syncCred) {
          await tx.userAuth.update({
            where: { id: tgt },
            data: {
              username: srcAuth.username,
              password: srcAuth.password,
              salt: srcAuth.salt,
              updateTime: ts,
              // 源有邮箱绑定（或登录名本身是邮箱）时连同绑定状态一起同步，覆盖目标原有绑定；
              // 源完全没有邮箱时保留目标自己的邮箱不动
              ...(srcEmail
                ? {
                    email: srcEmail,
                    emailVerified: srcAuth.email ? srcAuth.emailVerified : BigInt(0),
                    emailToken: srcAuth.emailToken,
                  }
                : {}),
            },
          });
        }
        await tx.passwordToken.deleteMany({ where: { user: src } });
        await tx.user.update({ where: { id: src }, data: { status: -1, updateTime: ts } });
      });

      // 知会目标账户（失败不阻断）
      try {
        await sendSystemMessage(
          targetId,
          `管理员已将账号「${srcUser.chineseName}」（#${id}）合并到你的账号，其全部数据（录像、成绩、文章、评论等）已归入你的名下。`
        );
      } catch { /* 通知失败不阻断 */ }

      return {
        ok: true,
        message:
          `已将 ${srcUser.chineseName}（#${id}）合并到 ${tgtUser.chineseName}（#${targetId}）：` +
          `录像 ${videoCount} 部、评论 ${commentCount} 条、主题 ${postCount} 篇 / 回复 ${replyCount} 条、` +
          `动态 ${newsCount} 条、第三方绑定 ${oauthCount - oauthDropped} 个` +
          (oauthDropped ? `（目标已绑同类型，${oauthDropped} 个未迁、随注销释放）` : "") +
          `；${emailNote}` +
          (syncCred ? "；登录凭据已同步（目标账户改用源账户的登录名与密码登录）" : ""),
      };
    }

    case "video.markWatched": {
      // 后台播放器看过即标记（2026-10-19）：防盲审口径认 admin_watched；
      // 幂等，重复上报无副作用。
      // 2026-10-27 修正：不再对已审过（status≠待审）早退——已通过录像重审
      // 屏蔽同样要求「先看过」（reviewVideo 防盲审），早退会让「播放过了却
      // 不能屏蔽」（实证：#347849 status=20 播放后 admin_watched 仍 0）。
      const id = toId(p.id);
      if (!id) return { ok: false, error: "参数错误：缺少录像 ID" };
      const video = await prisma.video.findUnique({ where: { id: BigInt(id) }, select: { id: true } });
      if (!video) return { ok: false, error: "录像不存在" };
      const now = BigInt(Math.floor(Date.now() / 1000));
      // upsert：老数据可能缺 video_stat 行，update 会 P2025 崩 500
      await prisma.videoStat.upsert({
        where: { id: BigInt(id) },
        create: { id: BigInt(id), adminWatched: 1, createTime: now, updateTime: now },
        update: { adminWatched: 1, updateTime: now },
      });
      return { ok: true, message: `#${id} 已标记观看` };
    }

    // ---------- 录像 ----------
    case "video.review": {
      const id = toId(p.id);
      const status = parseInt(String(p.status ?? ""), 10);
      if (!id) return { ok: false, error: "参数错误：缺少录像 ID" };
      if (![VIDEO_STATUS.BANNED, VIDEO_STATUS.NORMAL, VIDEO_STATUS.REVIEWED].includes(status as 0 | 10 | 20)) {
        return { ok: false, error: "参数错误：非法状态" };
      }
      // 屏蔽 → 低信任分流（2026-10-28 张老师需求：录像处理与人处理分开）。
      // 前端屏蔽弹窗带「是否将上传者加入低信任用户组」勾选（2026-10-29 起默认不勾）：
      // 未传 lowTrust（脚本/内部路径）时维持旧行为（屏蔽史自动入组，从严）。
      const lowTrustParam = status === VIDEO_STATUS.BANNED && "lowTrust" in p ? toBool(p.lowTrust) : null;
      // 批量屏蔽该用户全部未审录像（2026-10-29 张老师需求）：选中后本次屏蔽 =
      // 对上传者名下全部待审录像（status=10，含当前这条）批量执行，全部跳过防盲审
      //（批量处置不再要求逐盘观看）。低信任勾选对整个用户只做一次 pre/post 分流。
      const banUserPending = status === VIDEO_STATUS.BANNED && "banUserPending" in p && toBool(p.banUserPending);
      if (banUserPending) {
        const self = await prisma.video.findUnique({
          where: { id: BigInt(id) },
          select: { user: true },
        });
        if (!self) return { ok: false, error: "录像不存在" };
        const uid = N(self.user);
        const pre = lowTrustParam !== null ? await preBanTrustUser(uid) : null;
        // 当前这条 + 名下其余全部待审（已通过/已屏蔽的不动）
        const rest = await prisma.video.findMany({
          where: { user: BigInt(uid), status: VIDEO_STATUS.NORMAL, id: { not: BigInt(id) } },
          select: { id: true },
          orderBy: { id: "asc" },
        });
        const targets = [id, ...rest.map((r) => Number(r.id))];
        let done = 0;
        const errors: string[] = [];
        for (const vid of targets) {
          const r = await reviewVideo(actor.uid, actor.role, vid, status, { skipWatchCheck: true, skipHomeRefresh: true });
          if (r.ok) done++;
          else errors.push(`#${vid}: ${r.error}`);
        }
        if (!done) return { ok: false, error: errors[0] ?? "全部失败" };
        // 批内不打首页缓存（逐条触发会让重算链空转 N 轮），整批收口一次并回传序号
        const homeRefreshSeq = refreshHomeNewsCache();
        const { note } =
          lowTrustParam !== null ? await postBanTrust(pre, lowTrustParam) : { note: "" };
        return {
          ok: true,
          message: `已批量屏蔽 ${done}/${targets.length} 条未审录像${errors.length ? `（${errors.length} 条失败：${errors[0]}）` : ""}${note}`,
          homeRefreshSeq,
        };
      }
      const pre = lowTrustParam !== null ? await preBanTrust(id) : null;
      /* 免核定单个通过同样跳过防盲审（2026-10-29 张老师报：批量能过、单个反被
         「先看后审」卡住）——口径对齐 video.batchReview：仅 autoFlag=1 且通过时跳过，
         需核定（0/2/-1）与屏蔽仍要求看过（下架是重动作）。动态导入同上方
         triageVideo 惯例：video-triage 连带 fs/videoradar 重依赖，不静态引。 */
      let skipWatch = false;
      if (status === VIDEO_STATUS.REVIEWED) {
        const { AUTO_FLAG } = await import("@/lib/video-triage");
        const row = await prisma.video.findUnique({ where: { id: BigInt(id) }, select: { autoFlag: true } });
        skipWatch = row?.autoFlag === AUTO_FLAG.EXEMPT;
      }
      const r = await reviewVideo(actor.uid, actor.role, id, status, { skipWatchCheck: skipWatch });
      if (!r.ok) return { ok: false, error: r.error ?? "审核失败" };
      const { note } =
        lowTrustParam !== null ? await postBanTrust(pre, lowTrustParam) : { note: "" };
      // homeRefreshSeq（2026-12-17）：客户端等全板块重算完成再刷新，杜绝屏蔽后头条/新闻短暂旧值
      return { ok: true, message: `录像 #${id} → ${statusName(status)}${note}`, homeRefreshSeq: r.homeRefreshSeq };
    }

    case "video.batchReview": {
      const ids = (Array.isArray(p.ids) ? p.ids : []).map(toId).filter((x): x is number => !!x);
      const status = parseInt(String(p.status ?? ""), 10);
      // pool 模式（2026-10-19 张老师需求）：ids=["all"] 时对「当前待审的全部免核定」执行——
      // 全选跨页：勾选框不再是本页 25 条，而是整个免核定池
      const poolAll = String(p.pool ?? "") === "exempt" && Array.isArray(p.ids) && p.ids.length === 1 && p.ids[0] === "all";
      if (!ids.length && !poolAll) return { ok: false, error: "请先勾选录像" };
      if (![VIDEO_STATUS.BANNED, VIDEO_STATUS.REVIEWED].includes(status as 0 | 20)) {
        return { ok: false, error: "批量只能「通过」或「屏蔽」" };
      }
      /* 分批滚动（2026-12-14 张老师需求）：首页一键过免核定池不再整池一单——
         limit>0 时按「成绩从优到劣」全局排序后取队首 limit 条为一批，客户端批批
         滚动直到 remaining=0。原 100+ 条整池单请求可达数分钟，容易超时/中断审不完。
         只对 poolAll 生效（后台勾选模式传明确 ids，无需分批）；上限 500 防误传。 */
      const limitRaw = parseInt(String(p.limit ?? "0"), 10);
      const limit = Number.isFinite(limitRaw) ? Math.min(500, Math.max(0, limitRaw)) : 0;
      /* 首页分批路径缓存收口（2026-12-14 张老师需求）：批内逐条 skipHomeRefresh 不打
         首页缓存，批结束后（整池清空时）统一打脏+重建一次——「所有录像全部审完之后
         再刷缓存」。后台整池模式不传此参，保持逐条 kickPreheat 合并窗口原行为。 */
      const deferHome = toBool(p.deferHomeRefresh);
      // 屏蔽 → 低信任分流（2026-10-28 张老师需求）：批量屏蔽弹窗同款勾选，语义同 video.review
      const lowTrustParam = status === VIDEO_STATUS.BANNED && "lowTrust" in p ? toBool(p.lowTrust) : null;
      // 自动分拣闸门（2026-10-19 方案 v2）：需核定录像（auto_flag=0/2/-1）只能逐条手审，
      // 拒绝批量通过（批量屏蔽仍放行——下架不受限）。机器只分拣不审批，铁闸在服务端。
      let targetIds = ids;
      if (poolAll) {
        if (limit > 0) {
          // 分批取队首（2026-12-14 张老师需求）：整池按 real_time 从优到劣排好序后
          // 截前 limit 条——跨批顺序与整池一次过审严格一致（同玩家同级别先优后劣，
          // 差成绩被 userScoresOnInsert 拦截不发纪录动态的语义不变）。
          const rows = await prisma.video.findMany({
            where: { status: VIDEO_STATUS.NORMAL, autoFlag: 1 },
            select: { id: true },
          });
          if (!rows.length) return { ok: false, error: "当前没有免核定录像" };
          const infos = await prisma.videoInfo.findMany({
            where: { id: { in: rows.map((r) => r.id) } },
            select: { id: true, realTime: true },
          });
          const rt = new Map(infos.map((r) => [Number(r.id), r.realTime]));
          targetIds = rows
            .map((r) => Number(r.id))
            .sort((a, b) => (rt.get(a) ?? Infinity) - (rt.get(b) ?? Infinity))
            .slice(0, limit);
        } else {
          const rows = await prisma.video.findMany({
            where: { status: VIDEO_STATUS.NORMAL, autoFlag: 1 },
            select: { id: true },
            orderBy: { id: "asc" },
          });
          targetIds = rows.map((r) => Number(r.id));
          if (!targetIds.length) return { ok: false, error: "当前没有免核定录像" };
        }
      } else if (status === VIDEO_STATUS.REVIEWED) {
        const flagged = await prisma.video.findMany({
          where: { id: { in: ids.map(BigInt) }, autoFlag: { not: 1 } },
          select: { id: true },
        });
        if (flagged.length) {
          const bad = flagged.map((f) => `#${Number(f.id)}`).join("、");
          return {
            ok: false,
            error: `以下 ${flagged.length} 条为「需核定」录像，只能逐条手审，不能批量通过：${bad}`,
          };
        }
      }
      // 屏蔽分流的预检：按上传者（去重）取屏蔽前低信任态，屏蔽完成后统一写豁免
      let preByUser: Map<number, BanTrustPre> | null = null;
      if (lowTrustParam !== null) {
        const rows = await prisma.video.findMany({
          where: { id: { in: targetIds.map(BigInt) } },
          select: { user: true },
        });
        preByUser = new Map();
        for (const uid of [...new Set(rows.map((r) => N(r.user)))]) {
          const pre = await preBanTrustUser(uid);
          if (pre) preByUser.set(uid, pre);
        }
      }
      let done = 0;
      const errors: string[] = [];
      /* 批量通过按成绩从优到劣过审（2026-11-01 张老师定：时间从快到慢）——
         同玩家同级别内「先优后劣」保证差成绩被 userScoresOnInsert 比较逻辑拦截不发纪录动态，
         从源头避免乱序审导致的纪录动态倒挂（or 链断裂/时间倒序）；跨玩家跨级别的相对顺序无关紧要，
         全局按 real_time 排序自动满足「同玩家同级别内成绩序」。3BV/s 链的交叉角落情形
         由 review.ts 的 syncRecordNewsChain（乱序触发重放）兜底。排序一次批量查询 + 内存排序，零额外审核开销。 */
      if (status === VIDEO_STATUS.REVIEWED) {
        const infos = await prisma.videoInfo.findMany({
          where: { id: { in: targetIds.map(BigInt) } },
          select: { id: true, realTime: true },
        });
        const rt = new Map(infos.map((r) => [Number(r.id), r.realTime]));
        targetIds = [...targetIds].sort((a, b) => (rt.get(a) ?? Infinity) - (rt.get(b) ?? Infinity));
      }
      /* 免核定批量通过跳过防盲审（2026-10-19 张老师报：免核池一键过被 2013 版
         「必须先下载」卡死 73 条）——能走到这里的通过请求必为全免核定：
         poolAll 服务端只取 autoFlag=1；ids 模式非免核定已被上面闸门整体拒绝。
         批量屏蔽不跳过（下架是重动作，仍要求看过）。 */
      const skipWatch = status === VIDEO_STATUS.REVIEWED;
      /* 分批过审（2026-11-22 张老师定：一次 100 条）——11-21 22:11 批量过审 6000+ 条与
         每分钟活跃快照重建（useractivity.ts 的 INSERT...SELECT 单事务全量替换）撞车，
         慢日志实证锁链：快照 INSERT 排队 50.4s、练习上报 8 条排队 17-47s、登录心跳
         3 条排队 20-48s，全部贴着 innodb_lock_wait_timeout=50 上限——批量过审的连续
         X 锁流让刷新事务排队满 50s，刷新持有的锁又反过来堵住前台小事务，22 时慢查询
         翻倍。每批之间停 1s 给分钟刷新与后台指标队列（ensureVideoMetrics 串行队列，
         与批量循环分连接并发跑、同样在抢 user_stnb_best 行锁）留出排队清空窗口。
         reviewVideo 本身逐条独立小事务，分批只改变调用节奏，不改变任何一条的
         审核语义与 done/errors 聚合口径。 */
      const BATCH_CHUNK = 100;
      for (let i = 0; i < targetIds.length; i += BATCH_CHUNK) {
        for (const id of targetIds.slice(i, i + BATCH_CHUNK)) {
          /* 单条兜底（2026-12-18 张老师报：批量审核总 500）：reviewVideo 内部事务
             极端情况下仍可能抛异常（如 P2028 事务超时），不接住会冲出整个请求 =
             「服务端异常，已记录日志」，已审完的条数也全被气泡吞掉。改为聚合到
             errors 继续审下一条——与 reviewVideo 返回 {ok:false} 的失败同口径。 */
          try {
            const r = await reviewVideo(actor.uid, actor.role, id, status, {
              skipWatchCheck: skipWatch,
              // 首页分批路径：批内不打首页缓存，收口见下方（2026-12-14 张老师需求）
              skipHomeRefresh: deferHome,
            });
            if (r.ok) done++;
            else errors.push(`#${id}: ${r.error}`);
          } catch (e) {
            errors.push(`#${id}: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        if (i + BATCH_CHUNK < targetIds.length) {
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
      }
      if (!done) return { ok: false, error: errors[0] ?? "全部失败" };
      // 剩余免核定数（2026-12-14 张老师需求：首页一键过按批滚动、批批更新待审数字）。
      // limit 分批路径才查（后台整池/勾选模式前端自己清零，省一次计数）。
      const remaining =
        poolAll && limit > 0
          ? await prisma.video.count({ where: { status: VIDEO_STATUS.NORMAL, autoFlag: 1 } })
          : undefined;
      // 首页分批路径缓存收口（2026-12-14 张老师需求）：「所有录像全部审完之后再刷缓存」
      // ——remaining=0（整池清空）才打脏+重建；批内零重建开销，中途停手由 5 分钟 TTL
      // 与下一批收口兜底。remaining=undefined（非分批路径）不在此收口。
      // 2026-12-17 张老师需求：收口改全板块「先算后换」（SWR 标脏+后台串行重算，
      // 访客零阻塞），返回收口序号回传客户端——前端轮询重算水位，完成后才自动刷新页面。
      const homeRefreshSeq = deferHome && remaining === 0 ? refreshHomeNewsCache() : undefined;
      // SUB 大关祝贺评论（2026-12-09 张老师需求）：批量**通过**全部审完后，对跨过 SUB 整数大关的
      // 录像以执行审核的管理员身份评论「恭喜SUBXX」。缺省开启（需求原话「默认」）——前端不传
      // congrats 即生效，传 congrats=false 关闭；屏蔽路径不触发。失败不影响审核结果。
      // 仅站长（uid=1）生效（2026-12-10 张老师定）：这是**服务端真闸**——别的管理员即使请求体
      // 带 congrats=true 也不发（后台对其不显示勾选框，但前端显隐不是安全边界，以这里为准）。
      let congrats = 0;
      if (
        status === VIDEO_STATUS.REVIEWED &&
        canPostSubCongrats(actor.uid) &&
        !("congrats" in p && !toBool(p.congrats))
      ) {
        congrats = (await commentSubCongratsBatch(targetIds, actor.uid)).posted;
      }
      // 屏蔽分流的写回（语义同单条）：勾选＝屏蔽史自然入组（零写入）；未勾选＝非成员写豁免
      let trustNote = "";
      if (lowTrustParam !== null && preByUser) {
        const added: string[] = [];
        const notAdded: string[] = [];
        for (const pre of preByUser.values()) {
          if (!pre) continue;
          if (lowTrustParam) {
            if (newlyJoined(pre)) added.push(pre.name);
          } else if ((await applyBanTrustExempt(pre)) !== "") {
            notAdded.push(pre.name);
          }
        }
        if (lowTrustParam) {
          if (added.length) trustNote = `（${namesBrief(added)}已加入低信任用户组）`;
        } else if (notAdded.length) {
          trustNote = `（${namesBrief(notAdded)}未加入低信任用户组）`;
        }
      }
      return {
        ok: true,
        // 实际成功条数（2026-11-09 首页一键过用：部分失败时气泡不虚报）
        done,
        // 实际新发的 SUB 祝贺评论条数（前端气泡用；0＝本批无跨大关录像）
        congrats,
        // 剩余免核定数（2026-12-14 张老师需求：首页一键过分批滚动，批批更新待审数字；
        // 仅 limit 分批路径回传，undefined＝非分批调用）
        remaining,
        // 首页全板块重算收口序号（2026-12-17 张老师需求：仅分批收口那批回传，
        // undefined＝本批未触发收口；前端轮询 /api/admin/home-recompute-status
        // 直到 done ≥ homeRefreshSeq 才 router.refresh，保证刷新拿到全部板块新值）
        homeRefreshSeq,
        message: `批量${statusName(status)} ${done}/${targetIds.length} 条${errors.length ? `（${errors.length} 条失败）` : ""}${congrats > 0 ? `，祝贺评论 ${congrats} 条` : ""}${trustNote}`,
      };
    }

    case "video.delete": {
      const id = toId(p.id);
      if (!id) return { ok: false, error: "参数错误：缺少录像 ID" };
      const video = await prisma.video.findUnique({ where: { id: BigInt(id) } });
      if (!video) return { ok: false, error: "录像不存在" };
      // 先按屏蔽回退成绩（复用审核管线，保证 user_scores 一致），再清理实体
      let homeRefreshSeq: number | undefined;
      if (video.status !== VIDEO_STATUS.BANNED) {
        const r = await reviewVideo(actor.uid, actor.role, id, VIDEO_STATUS.BANNED);
        if (!r.ok) return { ok: false, error: `成绩回退失败：${r.error}` };
        homeRefreshSeq = r.homeRefreshSeq;
      }
      const vid = BigInt(id);
      // 2026-10-29：物理删录像前先取评论行——录像删除后评论通知链接变死链，
      // 通知要按 (评论者, 评论id) 逐条撤回（锚点 ?comment=<cid>）
      const videoComments = await prisma.comment.findMany({
        where: { video: vid },
        select: { id: true, user: true },
      });
      await prisma.$transaction([
        prisma.video.delete({ where: { id: vid } }),
        prisma.videoInfo.deleteMany({ where: { id: vid } }),
        prisma.videoStat.deleteMany({ where: { id: vid } }),
        prisma.comment.deleteMany({ where: { video: vid } }),
        // 引用该录像的动态一并删除，避免详情页出现悬空链接
        prisma.news.deleteMany({ where: { reference: vid } }),
      ]);
      // 数组事务外逐条撤通知（物理删极少发生；失败仅留死链，不影响主流程）
      for (const c of videoComments) {
        await retractVideoCommentNotice(N(c.user), N(c.id));
      }
      // 详情 Redis 缓存失效（2026-12-18）：录像已物理删除，陈旧缓存会让详情页照常渲染
      void invalidateVideoDetailCache(id);
      return { ok: true, message: `彻底删除录像 #${id}（含解析信息 / 评论 / 引用动态）`, homeRefreshSeq };
    }

    // 录像挂接比赛（2026-11-13 二期张老师需求）：录像管理行内手动将录像加入某场比赛；
    // tournamentId=0 表示解除。挂接成功写一条「玩家更新成绩」比赛动态
    //（同录像换挂同一场不重复写）。成绩口径＝video_info.real_time，前台排名/成绩
    // 全部按挂接录像聚合，见 lib/tournament.ts getTourRanking。
    case "video.tournament": {
      const id = toId(p.id);
      if (!id) return { ok: false, error: "参数错误：缺少录像 ID" };
      // 0=解除挂接（合法值，不能用 toId 滤掉）
      const rawComp = parseInt(String(p.tournamentId ?? ""), 10);
      if (!Number.isInteger(rawComp) || rawComp < 0) {
        return { ok: false, error: "参数错误：缺少比赛 ID（0=解除挂接）" };
      }
      const video = await prisma.video.findUnique({
        where: { id: BigInt(id) },
        select: { id: true, user: true, tournamentId: true, level: true },
      });
      if (!video) return { ok: false, error: "录像不存在" };
      if (rawComp === 0) {
        if (!video.tournamentId) return { ok: false, error: "该录像未挂接比赛" };
        await prisma.video.update({ where: { id: BigInt(id) }, data: { tournamentId: null, compManual: false } });
        // 名次快照打脏（2026-11-28）：该录像退出原比赛排行
        await bumpTourRankRev(video.tournamentId);
        // 详情 Redis 缓存失效（2026-12-18）：比赛栏随挂接关系变化
        void invalidateVideoDetailCache(id);
        return { ok: true, message: `已解除录像 #${id} 的比赛挂接` };
      }
      const comp = await prisma.tournament.findUnique({
        where: { id: BigInt(rawComp) },
        select: { id: true, name: true, includeLevels: true },
      });
      if (!comp) return { ok: false, error: `比赛 #${rawComp} 不存在` };
      // 收录级别校验（张老师 2026-11-13：比赛设定可收录的录像级别，级别不符拒绝挂接）
      if (!comp.includeLevels.split(",").map((s) => s.trim()).includes(video.level)) {
        return { ok: false, error: `录像 #${id} 级别不符：「${comp.name}」只收录 ${comp.includeLevels.split(",").map((s) => ({ beg: "初级", int: "中级", exp: "高级" })[s] ?? s).join("、")} 录像` };
      }
      const changed = video.tournamentId !== BigInt(rawComp);
      await prisma.video.update({
        where: { id: BigInt(id) },
        data: { tournamentId: BigInt(rawComp), compManual: true },
      });
      // 名次快照打脏（2026-11-28）：新比赛必打；换挂时原比赛也要重建
      await bumpTourRankRev(rawComp);
      if (video.tournamentId && video.tournamentId !== BigInt(rawComp)) await bumpTourRankRev(video.tournamentId);
      if (changed) {
        // 挂接即补报名（2026-11-22 张老师定「有成绩就该有报名记录」）：统一计时赛
        // 补报名动态与成绩动态同秒、id 更小 → 先报名、再成绩
        await ensureTourEntry(rawComp, Number(video.user));
        await addTourEvent(rawComp, TOUR_EVENT_SCORE, Number(video.user));
      }
      // 详情 Redis 缓存失效（2026-12-18）：比赛栏随挂接关系变化（解除/换挂同失）
      void invalidateVideoDetailCache(id);
      return {
        ok: true,
        message: changed
          ? `录像 #${id} 已挂接到「${comp.name}」`
          : `录像 #${id} 本就挂在「${comp.name}」，未变更`,
      };
    }

    // ---------- 评论 ----------
    case "comment.setStatus": {
      const id = toId(p.id);
      const status = parseInt(String(p.status ?? ""), 10);
      if (!id) return { ok: false, error: "参数错误：缺少评论 ID" };
      // 0 正常 / 5 AI 待审 / -1 删除（2026-10-13 引入待审，见 config.CONTENT_STATUS）
      if (status !== 0 && status !== 5 && status !== -1) {
        return { ok: false, error: "参数错误：状态只能为 0（正常）/ 5（待审）/ -1（删除）" };
      }
      const row = await prisma.comment.findUnique({ where: { id: BigInt(id) } });
      if (!row) return { ok: false, error: "评论不存在" };
      await prisma.$transaction(async (tx) => {
        await tx.comment.update({ where: { id: BigInt(id) }, data: { status, updateTime: BigInt(now()) } });
        // 同步录像评论计数：只有「正常」计入，待审与删除都不计入
        const delta = (countsInTotal(status) ? 1 : 0) - (countsInTotal(row.status) ? 1 : 0);
        if (delta) {
          await tx.videoStat.updateMany({
            where: { id: row.video },
            data: { comments: { increment: delta }, updateTime: BigInt(now()) },
          });
        }
        // 2026-10-22 张老师要求：评论删除（-1）动态一并撤下；
        // 恢复正常（→0）时若动态缺失则补发（AI 转待审时撤下过）——
        // 补发行带录像信息快照（lv/tm/nf/vn，同 addComment 写入口径；cid 尾置）
        if (status === -1) {
          await tx.news.deleteMany({
            where: {
              type: NEWS_TYPE.COMMENT,
              user: row.user,
              reference: row.video,
              detailsData: { contains: `"cid":${id}}` },
            },
          });
          // 2026-10-29：删除态联动撤回录像评论通知（口径同前台 comment/delete）
          await retractVideoCommentNotice(N(row.user), id, tx);
        } else if (status === 0 && row.status !== 0) {
          const exists = await tx.news.findFirst({
            where: {
              type: NEWS_TYPE.COMMENT,
              user: row.user,
              reference: row.video,
              detailsData: { contains: `"cid":${id}}` },
            },
            select: { id: true },
          });
          if (!exists) {
            // 事务内顺序查询（不能 Promise.all 并行 tx——P2028，同 addComment 修复）
            const video = await tx.video.findUnique({ where: { id: row.video }, select: { level: true, user: true } });
            const info = await tx.videoInfo.findUnique({ where: { id: row.video }, select: { noflag: true, realTime: true } });
            const ownerName =
              (await tx.user.findUnique({
                where: { id: video?.user ?? BigInt(0) },
                select: { chineseName: true },
              }))?.chineseName ?? "";
            // 补发动态：时间回填评论原发时间（不冒充当下）。
            // 2026-10-24 自评守卫（同 addComment）：楼主自评不补发，只恢复他人评论的动态
            if (N(video?.user ?? 0) !== N(row.user)) {
              await publishNews({
                tx,
                type: NEWS_TYPE.COMMENT,
                userId: N(row.user),
                reference: N(row.video),
                details: {
                  kind: "video",
                  lv: video?.level ?? "",
                  tm: N(info?.realTime ?? 0),
                  nf: info?.noflag ? 1 : 0,
                  vn: ownerName.slice(0, 20),
                  vid: N(video?.user ?? 0),
                  cid: id,
                },
                createTime: N(row.createTime),
                expTimeOverride: N(row.expTime),
              });
            }
          }
        }
      });
      // 详情 Redis 缓存失效（2026-12-18）：评论状态改动影响评论计数与可见性
      void invalidateVideoDetailCache(N(row.video));
      return {
        ok: true,
        message: `${status === -1 ? "删除" : status === 5 ? "标记待审" : "通过"}评论 #${id}`,
      };
    }

    // ---------- 论坛 ----------
    case "bbs.setPost": {
      const id = toId(p.id);
      if (!id) return { ok: false, error: "参数错误：缺少主题 ID" };
      const data: Record<string, unknown> = { updateTime: BigInt(now()) };
      const changed: string[] = [];
      if ("isPinned" in p) { data.isPinned = toBool(p.isPinned); changed.push(`置顶=${toBool(p.isPinned) ? "是" : "否"}`); }
      // 2026-10-23（张老师）：取消论坛高亮设定——isTop 不再接受写入（历史值仅留库备查）
      if ("isNice" in p) { data.isNice = toBool(p.isNice); changed.push(`精华=${toBool(p.isNice) ? "是" : "否"}`); }
      if ("isLocked" in p) { data.isLocked = toBool(p.isLocked); changed.push(`锁定=${toBool(p.isLocked) ? "是" : "否"}`); }
      if ("board" in p) {
        const board = parseInt(String(p.board ?? ""), 10);
        if (![0, 1, 2, 3].includes(board)) return { ok: false, error: "参数错误：板块只能为 0-3" };
        data.board = board;
        changed.push(`板块=${board}`);
      }
      // 审核状态（2026-10-13）：0 通过 / 5 待审 / -1 删除；主题本身无冗余计数，故只改 status
      let st = 0;
      if ("status" in p) {
        st = parseInt(String(p.status ?? ""), 10);
        if (st !== 0 && st !== 5 && st !== -1) {
          return { ok: false, error: "参数错误：状态只能为 0（正常）/ 5（待审）/ -1（删除）" };
        }
        data.status = st;
        changed.push(`状态=${st === 0 ? "通过" : st === 5 ? "待审" : "删除"}`);
      }
      if (!changed.length) return { ok: false, error: "没有需要修改的属性" };
      const before = await prisma.bbsPost.findUnique({ where: { id: BigInt(id) }, select: { status: true, user: true } });
      await prisma.$transaction(async (tx) => {
        await tx.bbsPost.update({ where: { id: BigInt(id) }, data });
        // 2026-10-22 张老师要求：主题状态流转联动动态——
        // 删（→-1）：撤楼主 ARTICLE 动态 + 全部楼层 bbs 评论动态（口径同 lib/bbs.ts deletePost）；
        // 恢复（→0）：补发 ARTICLE 动态（缺失时；时间回填主题原发时间）
        if ("status" in p && st !== before?.status) {
          if (st === -1) {
            await tx.news.deleteMany({
              where: { type: NEWS_TYPE.ARTICLE, user: before!.user, reference: BigInt(id) },
            });
            await tx.news.deleteMany({
              where: { type: NEWS_TYPE.COMMENT, reference: BigInt(id), detailsData: { contains: '"kind":"bbs"' } },
            });
          } else if (st === 0 && before?.status !== 0) {
            const exists = await tx.news.findFirst({
              where: { type: NEWS_TYPE.ARTICLE, user: before!.user, reference: BigInt(id) },
              select: { id: true },
            });
            if (!exists) {
              const full = await tx.bbsPost.findUnique({
                where: { id: BigInt(id) },
                select: { title: true, createTime: true },
              });
              if (full) {
                await publishNews({
                  tx,
                  type: NEWS_TYPE.ARTICLE,
                  userId: N(before!.user),
                  reference: id,
                  details: { t: full.title.slice(0, 50), cid: id },
                  createTime: N(full.createTime),
                  expTimeOverride: undefined,
                });
              }
            }
          }
        }
      });
      return { ok: true, message: `主题 #${id} ${changed.join("，")}` };
    }

    case "bbs.deletePost": {
      const id = toId(p.id);
      if (!id) return { ok: false, error: "参数错误：缺少主题 ID" };
      const post = await prisma.bbsPost.findUnique({ where: { id: BigInt(id) }, select: { title: true, user: true } });
      if (!post) return { ok: false, error: "主题不存在" };
      // 2026-10-27：删帖级联撤动态 + 撤指向该帖的通知消息（口径同 lib/bbs.ts deletePost）
      const replyAuthors = await prisma.bbsReply.findMany({
        where: { post: BigInt(id) },
        select: { user: true },
        distinct: ["user"],
      });
      await prisma.$transaction(async (tx) => {
        await tx.bbsPost.update({ where: { id: BigInt(id) }, data: { status: -1, updateTime: BigInt(now()) } });
        await tx.bbsReply.updateMany({ where: { post: BigInt(id) }, data: { status: -1, updateTime: BigInt(now()) } });
        await tx.news.deleteMany({ where: { type: NEWS_TYPE.ARTICLE, user: post.user, reference: BigInt(id) } });
        await tx.news.deleteMany({
          where: { type: NEWS_TYPE.COMMENT, reference: BigInt(id), detailsData: { contains: '"kind":"bbs"' } },
        });
        for (const a of replyAuthors) {
          await retractPostNotices(N(a.user), id, tx);
        }
      });
      return { ok: true, message: `删除主题 #${id}「${decodeLegacyEntities(post.title)}」及其全部回复` };
    }

    case "bbs.deleteReply": {
      const id = toId(p.id);
      if (!id) return { ok: false, error: "参数错误：缺少回复 ID" };
      const reply = await prisma.bbsReply.findUnique({ where: { id: BigInt(id) } });
      if (!reply) return { ok: false, error: "回复不存在" };
      await prisma.$transaction(async (tx) => {
        await tx.bbsReply.update({ where: { id: BigInt(id) }, data: { status: -1, updateTime: BigInt(now()) } });
        // 只有「正常」态计入主题回复数；待审态此前已扣减过，这里不再扣
        if (countsInTotal(reply.status)) {
          await tx.bbsPost.update({
            where: { id: reply.post },
            data: { replies: { decrement: 1 }, updateTime: BigInt(now()) },
          });
        }
        // 2026-10-22 张老师要求：删回复联动撤评论动态（见 deleteReplyNews）
        await deleteReplyNews(tx, reply.user, reply.post, id);
        // 2026-10-27 张老师要求：删回复联动撤通知消息
        await retractReplyNotice(N(reply.user), id, tx);
      });
      return { ok: true, message: `删除回复 #${id}` };
    }

    // 回复审核状态（2026-10-13）：0 通过 / 5 待审 / -1 删除，同步维护主题回复数
    case "bbs.setReplyStatus": {
      const id = toId(p.id);
      const status = parseInt(String(p.status ?? ""), 10);
      if (!id) return { ok: false, error: "参数错误：缺少回复 ID" };
      if (status !== 0 && status !== 5 && status !== -1) {
        return { ok: false, error: "参数错误：状态只能为 0（正常）/ 5（待审）/ -1（删除）" };
      }
      const reply = await prisma.bbsReply.findUnique({ where: { id: BigInt(id) } });
      if (!reply) return { ok: false, error: "回复不存在" };
      await prisma.$transaction(async (tx) => {
        await tx.bbsReply.update({ where: { id: BigInt(id) }, data: { status, updateTime: BigInt(now()) } });
        const delta = (countsInTotal(status) ? 1 : 0) - (countsInTotal(reply.status) ? 1 : 0);
        if (delta) {
          await tx.bbsPost.update({
            where: { id: reply.post },
            data: { replies: { increment: delta }, updateTime: BigInt(now()) },
          });
        }
        // 2026-10-22 张老师要求：回复状态流转联动动态——删除撤下；恢复正常补发（缺失时，
        // 时间回填回复原发时间；标题从主题行取，恢复 t 字段口径）
        // 自评自己文章的楼层不补发（口径同 createReply：楼主本人的评论动态本就不产生）
        if (status === -1) {
          await deleteReplyNews(tx, reply.user, reply.post, id);
          // 2026-10-27 张老师要求：删除态联动撤通知消息
          await retractReplyNotice(N(reply.user), id, tx);
        } else if (status === 0 && reply.status !== 0) {
          const post = await tx.bbsPost.findUnique({
            where: { id: reply.post },
            select: { title: true, user: true },
          });
          const isSelfReply = post ? N(post.user) === N(reply.user) : false;
          if (!isSelfReply) {
            const exists = await tx.news.findFirst({
              where: {
                type: NEWS_TYPE.COMMENT,
                user: reply.user,
                reference: reply.post,
                detailsData: { contains: `"cid":${id}}` },
              },
              select: { id: true },
            });
            if (!exists) {
              await publishNews({
                tx,
                type: NEWS_TYPE.COMMENT,
                userId: N(reply.user),
                reference: N(reply.post),
                details: { kind: "bbs", t: (post?.title ?? "").slice(0, 50), cid: id },
                createTime: N(reply.createTime),
                expTimeOverride: N(reply.expTime),
              });
            }
            // 2026-10-27 张老师要求：恢复通过时补发楼主通知消息（AI 转待审曾把它撤下）——
            // 与动态补发对称，否则误判通过的评论楼主永远失去线索。锚点格式同发帖通知；
            // 幂等：仅当该回复的锚点通知不存在时补（避免重复通过/待审循环刷屏）
            const noticeExists = await tx.message.findFirst({
              where: {
                fromUser: reply.user,
                isSystem: false,
                OR: [
                  { content: { startsWith: "我评论了你的文章", contains: `?reply=${id}#reply-${id}` } },
                  { content: { startsWith: "我回复了你在", contains: `?reply=${id}#reply-${id}` } },
                ],
              },
              select: { id: true },
            });
            if (!noticeExists) {
              const now = BigInt(Math.floor(Date.now() / 1000));
              await tx.message.create({
                data: {
                  fromUser: reply.user,
                  toUser: post!.user,
                  content: `我评论了你的文章[url /bbs/${N(reply.post)}?reply=${id}#reply-${id}]《${decodeLegacyEntities(post!.title)}》[/url]`.slice(0, 200),
                  isRead: false,
                  isSystem: false,
                  createTime: now,
                  updateTime: now,
                },
              });
            }
          }
        }
      });
      return {
        ok: true,
        message: `${status === -1 ? "删除" : status === 5 ? "标记待审" : "通过"}回复 #${id}`,
      };
    }

    // ---------- 动态 ----------
    case "news.delete": {
      const id = toId(p.id);
      if (!id) return { ok: false, error: "参数错误：缺少动态 ID" };
      const row = await prisma.news.findUnique({ where: { id: BigInt(id) } });
      if (!row) return { ok: false, error: "动态不存在" };
      await prisma.news.delete({ where: { id: BigInt(id) } });
      return { ok: true, message: `删除动态 #${id}（玩家 #${Number(row.user)}）` };
    }

    // ---------- 站内信 ----------
    case "user.sendSystemMessage": {
      // 给单个玩家发系统通知（2026-10-23 张老师需求）：后台用户详情页入口，
      // is_system=1 无真实寄件人，收件人以「系统消息」呈现
      const id = toId(p.id);
      if (!id) return { ok: false, error: "参数错误：缺少玩家 ID" };
      const content = toText(p.content, 200);
      if (!content) return { ok: false, error: "请填写消息内容" };
      const user = await prisma.user.findUnique({
        where: { id: BigInt(id) },
        select: { chineseName: true },
      });
      if (!user) return { ok: false, error: "玩家不存在" };
      await sendSystemMessage(id, content);
      return {
        ok: true,
        message: `已向 ${user.chineseName}（#${id}）发送系统消息：「${content.slice(0, 30)}${content.length > 30 ? "…" : ""}」`,
      };
    }

    case "message.broadcast": {
      const content = toText(p.content, 200);
      if (!content) return { ok: false, error: "请填写广播内容" };
      const sent = await broadcast(actor.uid, content);
      return { ok: true, message: `已向 ${sent} 名玩家广播：「${content.slice(0, 30)}${content.length > 30 ? "…" : ""}」` };
    }

    // ---------- 排行 / 荣誉 ----------
    case "rank.snapshot": {
      // 2026-10-22 JSON 重构：force 重算当日名次并重写 delta（每人一行，ranks 滚动 31 天）
      await ensureTodaySnapshot(true);
      const c = await prisma.rankSnapshot.count();
      return { ok: true, message: `已重算排行快照（库内 ${c} 名玩家，30 天窗口名次已刷新）` };
    }

    // ---------- 赞助登记（2026-10-30 后台赞助管理） ----------
    // 款项线下到账（微信/支付宝收款码）后手动记账；ID 留空 = 匿名（user=0）。
    // amount 单位为元（输入框），落库转分（donate.amount BigInt），与 2013 版分口径一致。
    case "donate.add": {
      const idRaw = toText(p.id, 12);
      let uid = 0;
      if (idRaw) {
        const n = toId(idRaw);
        if (!n) return { ok: false, error: "参数错误：玩家 ID 必须是正整数" };
        uid = n;
      }
      if (uid) {
        const u = await prisma.user.findUnique({ where: { id: BigInt(uid) }, select: { id: true } });
        if (!u) return { ok: false, error: `玩家 #${uid} 不存在，请核对 ID（留空则为匿名赞助）` };
      }
      const cents = Math.round(parseFloat(String(p.amount ?? "").replace(/[,，\s]/g, "")) * 100);
      if (!Number.isFinite(cents) || cents <= 0 || cents > 100_000_000) {
        return { ok: false, error: "参数错误：金额必须是 0.01 ~ 1000000 元之间的数值" };
      }
      const rt = resolveRegTime(p.date);
      if ("error" in rt) return { ok: false, error: rt.error };
      const t = rt.t;
      await prisma.donate.create({ data: { user: BigInt(uid), amount: BigInt(cents), createTime: t, updateTime: t } });
      // 实名赞助给本人发系统通知（2026-11-02 张老师）：金额按元口语化（去尾零）；
      // 「账户设置」用站内信链接标记（MSG_LINK_RE 渲染可点击跳 /account）；匿名赞助不发
      if (uid) {
        const yuan = (cents / 100).toLocaleString("zh-CN", { maximumFractionDigits: 2 });
        await sendSystemMessage(
          uid,
          `已收到您的赞助款${yuan}元，感谢您支持扫雷网！您的个人资料页已展示赞助金额，如您不想展示金额，可到[url /account]账户设置[/url]中关闭。`
        );
      }
      const rowUser = uid
        ? await prisma.user.findUnique({ where: { id: BigInt(uid) }, select: { chineseName: true } })
        : null;
      const name = uid ? rowUser?.chineseName ?? `#${uid}` : "匿名雷友";
      return {
        ok: true,
        message: `已登记赞助：${name}${uid ? `（#${uid}）` : ""} ¥${(cents / 100).toFixed(2)}`,
      };
    }

    // 编辑赞助（2026-10-30 张老师）：ID 留空 = 改为匿名；金额/日期同人名一样可改
    case "donate.edit": {
      const id = toId(p.id);
      if (!id) return { ok: false, error: "参数错误：缺少赞助记录 ID" };
      const row = await prisma.donate.findUnique({ where: { id: BigInt(id) } });
      if (!row) return { ok: false, error: "赞助记录不存在" };
      const idRaw = toText(p.idText, 12);
      let uid = 0;
      if (idRaw) {
        const n = toId(idRaw);
        if (!n) return { ok: false, error: "参数错误：玩家 ID 必须是正整数" };
        uid = n;
      }
      if (uid) {
        const u = await prisma.user.findUnique({ where: { id: BigInt(uid) }, select: { id: true } });
        if (!u) return { ok: false, error: `玩家 #${uid} 不存在，请核对 ID（留空则为匿名赞助）` };
      }
      const cents = Math.round(parseFloat(String(p.amount ?? "").replace(/[,，\s]/g, "")) * 100);
      if (!Number.isFinite(cents) || cents <= 0 || cents > 100_000_000) {
        return { ok: false, error: "参数错误：金额必须是 0.01 ~ 1000000 元之间的数值" };
      }
      const rt = resolveRegTime(p.date);
      if ("error" in rt) return { ok: false, error: rt.error };
      const t = rt.t;
      await prisma.donate.update({
        where: { id: BigInt(id) },
        data: { user: BigInt(uid), amount: BigInt(cents), createTime: t, updateTime: BigInt(now()) },
      });
      const rowUser = uid
        ? await prisma.user.findUnique({ where: { id: BigInt(uid) }, select: { chineseName: true } })
        : null;
      const name = uid ? rowUser?.chineseName ?? `#${uid}` : "匿名雷友";
      return { ok: true, message: `已修改赞助记录 #${id}：${name} ¥${(cents / 100).toFixed(2)}` };
    }

    case "donate.delete": {
      const id = toId(p.id);
      if (!id) return { ok: false, error: "参数错误：缺少赞助记录 ID" };
      const row = await prisma.donate.findUnique({ where: { id: BigInt(id) } });
      if (!row) return { ok: false, error: "赞助记录不存在" };
      await prisma.donate.delete({ where: { id: BigInt(id) } });
      const name =
        Number(row.user) > 0
          ? (await prisma.user.findUnique({ where: { id: row.user }, select: { chineseName: true } }))?.chineseName ??
            `#${Number(row.user)}`
          : "匿名雷友";
      return { ok: true, message: `已删除赞助记录 #${id}（${name} ¥${(Number(row.amount) / 100).toFixed(2)}）` };
    }

    // ---------- 支出登记（2026-10-30 收支管理） ----------
    // evidence 为先经 /api/admin/expense-evidence 上传返回的站内 URL（/uploads/expense/…）；
    // 这里只收白名单前缀，防止把外链/任意路径写进前台 img src。
    case "expense.add": {
      const purpose = toText(p.purpose, 100);
      if (!purpose) return { ok: false, error: "参数错误：请填写支出用途" };
      const cents = Math.round(parseFloat(String(p.amount ?? "").replace(/[,，\s]/g, "")) * 100);
      if (!Number.isFinite(cents) || cents <= 0 || cents > 100_000_000) {
        return { ok: false, error: "参数错误：金额必须是 0.01 ~ 1000000 元之间的数值" };
      }
      const evidence = toText(p.evidence, 200);
      if (evidence && !evidence.startsWith("/uploads/expense/")) {
        return { ok: false, error: "参数错误：凭据必须是本站上传的图片" };
      }
      const rt = resolveRegTime(p.date);
      if ("error" in rt) return { ok: false, error: rt.error };
      const t = rt.t;
      await prisma.donateExpense.create({
        data: { purpose, amount: BigInt(cents), evidence, createTime: t, updateTime: t },
      });
      return { ok: true, message: `已登记支出：${purpose} ¥${(cents / 100).toFixed(2)}${evidence ? "（含凭据）" : ""}` };
    }

    // 编辑支出（2026-10-30 张老师）：用途/金额/日期/凭据均可改；evidence 不传则保留原凭据
    case "expense.edit": {
      const id = toId(p.id);
      if (!id) return { ok: false, error: "参数错误：缺少支出记录 ID" };
      const row = await prisma.donateExpense.findUnique({ where: { id: BigInt(id) } });
      if (!row) return { ok: false, error: "支出记录不存在" };
      const purpose = toText(p.purpose, 100);
      if (!purpose) return { ok: false, error: "参数错误：请填写支出用途" };
      const cents = Math.round(parseFloat(String(p.amount ?? "").replace(/[,，\s]/g, "")) * 100);
      if (!Number.isFinite(cents) || cents <= 0 || cents > 100_000_000) {
        return { ok: false, error: "参数错误：金额必须是 0.01 ~ 1000000 元之间的数值" };
      }
      const evidence = toText(p.evidence, 200);
      if (evidence && !evidence.startsWith("/uploads/expense/")) {
        return { ok: false, error: "参数错误：凭据必须是本站上传的图片" };
      }
      const rt = resolveRegTime(p.date);
      if ("error" in rt) return { ok: false, error: rt.error };
      const t = rt.t;
      await prisma.donateExpense.update({
        where: { id: BigInt(id) },
        data: { purpose, amount: BigInt(cents), evidence, createTime: t, updateTime: BigInt(now()) },
      });
      return { ok: true, message: `已修改支出记录 #${id}：${purpose} ¥${(cents / 100).toFixed(2)}` };
    }

    case "expense.delete": {
      const id = toId(p.id);
      if (!id) return { ok: false, error: "参数错误：缺少支出记录 ID" };
      const row = await prisma.donateExpense.findUnique({ where: { id: BigInt(id) } });
      if (!row) return { ok: false, error: "支出记录不存在" };
      await prisma.donateExpense.delete({ where: { id: BigInt(id) } });
      return { ok: true, message: `已删除支出记录 #${id}（${row.purpose} ¥${(Number(row.amount) / 100).toFixed(2)}）` };
    }

    // ---------- 更新历史（2026-11-02 /page/history 落库，后台可编辑）----------
    // 英文存档（2026-12-16 张老师需求，与比赛英文版同例但触发口径不同）：
    // 「每当中文变化后，都重新翻译」——add 恒翻；edit 仅 content 与库中旧值不同才重译覆盖；
    // content 没变（如只改日期）不调模型、原存档不动。英文无人工入口，失败降级＝照常保存 +
    // 回执告知（存档置空，英文站渲染层回落中文）。
    case "siteupdate.add": {
      const date = normalizeSiteUpdateDate(String(p.date ?? ""));
      if (!date) return { ok: false, error: "参数错误：日期格式应为 YYYY-MM-DD 或 Y.M.D" };
      const content = toText(p.content, 500);
      if (!content) return { ok: false, error: "参数错误：请填写更新内容" };
      const t = BigInt(now());
      const tr = await translateSiteUpdateContent(content);
      await prisma.siteUpdate.create({
        data: { date, content, contentEn: tr.en, createTime: t, updateTime: t },
      });
      const note = tr.ok
        ? "；已自动生成英文存档"
        : `；⚠️ 英文存档未生成（${tr.reason}），英文站暂显示中文`;
      return { ok: true, message: `已登记更新历史：${date} ${content}${note}` };
    }

    case "siteupdate.edit": {
      const id = toId(p.id);
      if (!id) return { ok: false, error: "参数错误：缺少更新历史 ID" };
      const date = normalizeSiteUpdateDate(String(p.date ?? ""));
      if (!date) return { ok: false, error: "参数错误：日期格式应为 YYYY-MM-DD 或 Y.M.D" };
      const content = toText(p.content, 500);
      if (!content) return { ok: false, error: "参数错误：请填写更新内容" };
      const row = await prisma.siteUpdate.findUnique({ where: { id: BigInt(id) } });
      if (!row) return { ok: false, error: "更新历史记录不存在" };
      // 中文变了才重译（张老师口径「每当中文变化后，都重新翻译」）；重译失败存档置空（旧译文
      // 对应的是旧中文，留着会文不对题），英文站回落中文原文
      const changed = content !== row.content;
      let contentEn = row.contentEn;
      let note = "";
      if (changed) {
        const tr = await translateSiteUpdateContent(content);
        contentEn = tr.en;
        note = tr.ok
          ? "；中文有变化，英文存档已重译"
          : `；⚠️ 中文有变化但英文存档重译失败（${tr.reason}），暂显示中文`;
      }
      await prisma.siteUpdate.update({
        where: { id: BigInt(id) },
        data: { date, content, contentEn, updateTime: BigInt(now()) },
      });
      return { ok: true, message: `已修改更新历史 #${id}：${date} ${content}${note}` };
    }

    case "siteupdate.delete": {
      const id = toId(p.id);
      if (!id) return { ok: false, error: "参数错误：缺少更新历史 ID" };
      const row = await prisma.siteUpdate.findUnique({ where: { id: BigInt(id) } });
      if (!row) return { ok: false, error: "更新历史记录不存在" };
      await prisma.siteUpdate.delete({ where: { id: BigInt(id) } });
      return { ok: true, message: `已删除更新历史 #${id}（${row.date} ${row.content}）` };
    }

    // ---------- 比赛（2026-11-13 张老师需求：前台「比赛」页数据源）----------
    // 发起：全名/简称/起止(北京时间 YYYY-MM-DD HH:mm)/规则/发起人ID/总奖金/分配方案；
    // 比赛标识 code 默认留空（2026-11-18 起：后台表单可手填或点「随机生成」）。
    // 英文版四列（2026-12-10）：nameEn/shortNameEn/prizePlanEn/rulesEn 可留空，英文站显示用。

    case "tournament.add": {
      const name = toText(p.name, 100);
      const shortName = toText(p.shortName, 10);
      const start = resolveCstMinute(p.startTime);
      const end = resolveCstMinute(p.endTime);
      const rules = toText(p.rules, 1000);
      const creatorId = toId(p.creatorId);
      const prizeTotal = Number(p.prizeTotal);
      const prizePlan = toText(p.prizePlan, 500);
      if (!name) return { ok: false, error: "参数错误：请填写比赛全名" };
      if (!shortName) return { ok: false, error: "参数错误：请填写比赛简称（3-4 字）" };
      if (start === null || end === null) {
        return { ok: false, error: "参数错误：起止时间格式应为 YYYY-MM-DD HH:mm（北京时间）" };
      }
      if (end <= start) return { ok: false, error: "参数错误：结束时间必须晚于开始时间" };
      if (!rules) return { ok: false, error: "参数错误：请填写比赛规则" };
      if (!creatorId) return { ok: false, error: "参数错误：请填写发起人 ID" };
      if (!Number.isInteger(prizeTotal) || prizeTotal < 0) {
        return { ok: false, error: "参数错误：总奖金应为非负整数（元）" };
      }
      const creator = await prisma.user.findUnique({ where: { id: BigInt(creatorId) }, select: { id: true } });
      if (!creator) return { ok: false, error: `发起人不存在（UID ${creatorId}）` };
      const sc = parseScoreConf(p);
      if (sc && "error" in sc) return { ok: false, error: `参数错误：${sc.error}` };
      // 比赛标识：默认留空（NULL=比赛开始时惰性自动生成），手填则查重
      const codeIn = await parseCompCode(p.code);
      if (codeIn !== null && typeof codeIn !== "string") return { ok: false, error: codeIn.error };
      const codeSet = codeIn as string | null; // error 形态已拦，收窄回 string|null
      // 计时模式（2026-11-19 张老师定）：windowHours>0=个人计时（任选窗口），0=统一计时
      const whRaw = Number(p.windowHours);
      const windowHours =
        p.windowHours !== undefined && Number.isInteger(whRaw) && whRaw > 0 ? Math.min(whRaw, 168) : 0;
      // 比赛代号（alias，2026-11-19 张老师定）：可留空，用作详情页链接
      const aliasIn = await parseCompAlias(p.alias);
      if (typeof aliasIn === "object" && aliasIn && "error" in aliasIn) return { ok: false, error: aliasIn.error };
      const aliasSet = aliasIn === null ? null : (aliasIn as string);
      // 英文版四列：留空的项由 AI 按中文字段自动翻译（2026-12-10 张老师需求）；
      // 放在全部参数校验之后——校验不过就不白花一次模型调用
      const enAdd = await fillTourEnByAI(parseTourEnAdd(p), { name, shortName, prizePlan, rules });
      const created = await prisma.tournament.create({
        data: {
          name,
          shortName,
          startTime: BigInt(start),
          endTime: BigInt(end),
          rules,
          creatorId: BigInt(creatorId),
          prizeTotal,
          prizePlan,
          code: codeSet,
          alias: aliasSet,
          windowHours,
          includeLevels: parseIncludeLevels(p.levels),
          // 公开开关（2026-12-25 张老师需求）：新建默认 false=不公开（草稿态仅后台可见），
          // 表单勾选「公开」才置 true
          isPublic: p.isPublic === true,
          clients: parseTourClientsParam(p.clients),
          scoreMode: sc?.mode ?? "",
          scoreConfig: sc?.config ?? "",
          createTime: BigInt(now()),
          ...enAdd.values,
        },
      });
      // 「报名开始」动态（2026-11-13 二期：详情页动态板块首条事件）
      await addTourEvent(Number(created.id), TOUR_EVENT_JOIN_OPEN);
      return { ok: true, message: `已发起比赛「${name}」${codeSet ? `，比赛标识 ${codeSet}` : ""}${enAdd.note}` };
    }

    case "tournament.edit": {
      const id = toId(p.id);
      if (!id) return { ok: false, error: "参数错误：缺少比赛 ID" };
      const name = toText(p.name, 100);
      const shortName = toText(p.shortName, 10);
      const start = resolveCstMinute(p.startTime);
      const end = resolveCstMinute(p.endTime);
      const rules = toText(p.rules, 1000);
      const creatorId = toId(p.creatorId);
      const prizeTotal = Number(p.prizeTotal);
      const prizePlan = toText(p.prizePlan, 500);
      if (!name) return { ok: false, error: "参数错误：请填写比赛全名" };
      if (!shortName) return { ok: false, error: "参数错误：请填写比赛简称（3-4 字）" };
      if (start === null || end === null) {
        return { ok: false, error: "参数错误：起止时间格式应为 YYYY-MM-DD HH:mm（北京时间）" };
      }
      if (end <= start) return { ok: false, error: "参数错误：结束时间必须晚于开始时间" };
      if (!rules) return { ok: false, error: "参数错误：请填写比赛规则" };
      if (!creatorId) return { ok: false, error: "参数错误：请填写发起人 ID" };
      if (!Number.isInteger(prizeTotal) || prizeTotal < 0) {
        return { ok: false, error: "参数错误：总奖金应为非负整数（元）" };
      }
      const row = await prisma.tournament.findUnique({ where: { id: BigInt(id) } });
      if (!row) return { ok: false, error: "比赛不存在" };
      const creator = await prisma.user.findUnique({ where: { id: BigInt(creatorId) }, select: { id: true } });
      if (!creator) return { ok: false, error: `发起人不存在（UID ${creatorId}）` };
      const scEdit = parseScoreConf(p);
      if (scEdit && "error" in scEdit) return { ok: false, error: `参数错误：${scEdit.error}` };
      // 比赛标识（2026-11-18）：参数缺省/空串=保持原值不动（编辑表单恒回填当前值，
      // 只有显式改动才更新）；手填新值则查重（排除自身）。清空标识暂不开放——
      // 如需撤销标识走「随机生成」换一个即可
      let codeUpdate: string | null | undefined = undefined;
      if (p.code !== undefined && String(p.code ?? "").trim() && String(p.code).trim() !== row.code) {
        const codeIn = await parseCompCode(p.code, id);
        if (codeIn === null || typeof codeIn === "string") codeUpdate = codeIn;
        else return { ok: false, error: codeIn.error };
      }
      // 比赛开始后统一标识不可改（2026-11-19 张老师定文案「比赛开始后不可更改」——
      // 后台同样拦：进行中/已结束的比赛 codeUpdate 恒 undefined）
      const nowSec = now();
      if (codeUpdate !== undefined && nowSec >= Number(row.startTime)) {
        return { ok: false, error: "比赛已开始，统一标识不可更改" };
      }
      // 计时模式（2026-11-19）：windowHours>0=个人计时，0=统一计时；
      // 比赛开始后改窗口时长会造成已开窗口与新窗口不一致——同样拦
      const whRaw = Number(p.windowHours);
      const windowHours =
        p.windowHours !== undefined && Number.isInteger(whRaw) && whRaw > 0 ? Math.min(whRaw, 168) : 0;
      if (windowHours !== (row.windowHours ?? 0) && nowSec >= Number(row.startTime)) {
        return { ok: false, error: "比赛已开始，计时模式不可更改" };
      }
      // 比赛代号（alias）：参数缺省=保持原值；填写则 2-20 位字母数字/_/-，查重
      let aliasUpdate: string | null | undefined = undefined;
      if (p.alias !== undefined) {
        const aliasIn = await parseCompAlias(p.alias, id); // 传 excludeId：查重排除自己（未变化时内部查到自己也报占用的根因）
        if (typeof aliasIn === "object" && aliasIn && "error" in aliasIn) return { ok: false, error: aliasIn.error };
        const next = aliasIn === null ? null : (aliasIn as string);
        if (next !== row.alias) {
          // 代号有变化才查重（2026-11-19 张老师反馈：未变化时也被「已被自己占用」误拦）
          if (next) {
            const dup = await prisma.tournament.findFirst({ where: { alias: next, id: { not: BigInt(id) } }, select: { id: true } });
            if (dup) return { ok: false, error: `比赛代号 ${next} 已被 #${dup.id} 占用` };
          }
          aliasUpdate = next;
        }
      }
      // 英文版四列：只处理显式传入的键（旧 bundle 不带键 → 保持原值、也不触发翻译）；
      // 传入且留空的 → 按本次提交的中文（不是库里的旧值）由 AI 自动翻译（2026-12-10）
      const enEdit = await fillTourEnByAI(parseTourEnEdit(p), { name, shortName, prizePlan, rules });
      await prisma.tournament.update({
        where: { id: BigInt(id) },
        data: {
          name,
          shortName,
          startTime: BigInt(start),
          endTime: BigInt(end),
          rules,
          creatorId: BigInt(creatorId),
          prizeTotal,
          prizePlan,
          ...(codeUpdate !== undefined ? { code: codeUpdate } : {}),
          ...(aliasUpdate !== undefined ? { alias: aliasUpdate } : {}),
          windowHours,
          includeLevels: parseIncludeLevels(p.levels),
          // 公开开关（2026-12-25 张老师需求）：参数缺省=保持原值不动（旧 bundle 提交不带
          // 本键，落 false 会把公开的比赛静默隐藏——同 clients/英文四列判例）；显式传入才更新
          ...(p.isPublic !== undefined ? { isPublic: p.isPublic === true } : {}),
          // 支持客户端（2026-12-11）：参数缺省=保持原值不动（改版前的旧 bundle 提交不带
          // 本键，落空串会把回填结果静默清空——同英文四列判例）；显式传入才更新
          ...(p.clients !== undefined ? { clients: parseTourClientsParam(p.clients) } : {}),
          scoreMode: scEdit?.mode ?? "",
          scoreConfig: scEdit?.config ?? "",
          ...enEdit.values,
        },
      });
      // 名次快照打脏（2026-11-28）：计分方式/收录级别/窗口/起止时刻任一变化都改排行
      await bumpTourRankRev(id);
      // 公开开关变化（2026-12-25）：首页比赛列表快照/头条/新闻流收口换新（同 setPublic 路径）
      if (p.isPublic !== undefined && p.isPublic !== row.isPublic) {
        const homeRefreshSeq = refreshHomeNewsCache();
        await markHomeBoardsStale();
        await refreshStaleBoards("rk-tour");
        console.log(`[tournament.edit] 比赛 #${id} 公开性变更为 ${p.isPublic}，首页缓存收口 seq=${homeRefreshSeq}`);
      }
      // 比赛归属显示列重扫（2026-12-18 张老师定）：起止日期/标识码/clients/收录级别任一变化
      // 都改归属判据——录像落库时已一次性判定 race_tour_id，此处把结果刷回（窗外摘除/
      // 新窗内补挂）。标识码候选传新旧并集（改码不丢历史盘）。量级小（几十行内），
      // 阻塞返回前执行；失败不阻断编辑主流程（下次改动会再扫）。
      if (
        start !== Number(row.startTime) ||
        end !== Number(row.endTime) ||
        codeUpdate !== undefined ||
        (p.clients !== undefined && parseTourClientsParam(p.clients) !== row.clients) ||
        (p.levels !== undefined && parseIncludeLevels(p.levels) !== row.includeLevels)
      ) {
        try {
          const n = await rescanTourRaceLinks(id, [codeUpdate ?? row.code, row.code].filter((c): c is string => !!c));
          if (n > 0) console.log(`[race-tour] 比赛 #${id} 重扫归属：改写 ${n} 条`);
        } catch (e) {
          console.error(`[race-tour] 比赛 #${id} 重扫失败:`, e);
        }
      }
      return { ok: true, message: `已修改比赛 #${id}「${name}」${enEdit.note}` };
    }

    // 公开开关（2026-12-25 张老师需求）：清单行快速切换「公开/取消公开」。
    // 不公开=草稿态，前台列表/详情/头条/搜索/报名/开赛全链路不可见（仅后台可见）；
    // 公开切换只改可见性，不动名次快照（rank_rev 不 bump）。首页头条缓存收口刷新
    // （getHeadlineCompRows 读取比赛清单，不刷新则头条 60s~5min 内仍可能露出旧态）。
    case "tournament.setPublic": {
      const id = toId(p.id);
      if (!id) return { ok: false, error: "参数错误：缺少比赛 ID" };
      const val = p.val === true;
      const row = await prisma.tournament.findUnique({ where: { id: BigInt(id) } });
      if (!row) return { ok: false, error: "比赛不存在" };
      if (row.isPublic === val) return { ok: true, message: `比赛 #${id}「${row.name}」已是${val ? "公开" : "不公开"}状态，无需更改` };
      await prisma.tournament.update({ where: { id: BigInt(id) }, data: { isPublic: val } });
      // 首页缓存收口：头条/新闻流 tag 失效 + home_board 全板块标脏（rk-tour 列表第一页
      // 走快照，不标脏则公开性变化最多滞后 10 分钟——同审核收口路径，访客零阻塞）；
      // 比赛板块 await 立即换新（标脏语义是保留旧值后台重算，不等一次的话
      // 「公开」后列表最长 10 分钟不出现）
      const homeRefreshSeq = refreshHomeNewsCache();
      await markHomeBoardsStale();
      await refreshStaleBoards("rk-tour");
      console.log(`[tournament.setPublic] 比赛 #${id} ${val ? "公开" : "不公开"}，首页缓存收口 seq=${homeRefreshSeq}`);
      return {
        ok: true,
        message: `比赛 #${id}「${row.name}」已${val ? "公开（前台可见）" : "设为不公开（仅后台可见）"}`,
      };
    }

    // 重置玩家比赛数据（2026-12-25 张老师需求）：比赛结束前可用。断开该玩家所有
    // 本场挂接录像 + 清空参赛态（报名行/窗口会话/名次快照/比赛动态/个人动态），
    // 让玩家可以重新报名/开赛参赛。窗口会话必须清——start 接口「一人一比赛只能
    // 开赛一次（含已过期会话一律拒绝）」铁律以本表为判据，不清则永远无法重开。
    case "tournament.resetPlayer": {
      const id = toId(p.id);
      const uid = toId(p.uid);
      if (!id || !uid) return { ok: false, error: "参数错误：缺少比赛 ID 或玩家 ID" };
      const comp = await prisma.tournament.findUnique({
        where: { id: BigInt(id) },
        select: { id: true, name: true, endTime: true },
      });
      if (!comp) return { ok: false, error: "比赛不存在" };
      if (now() >= Number(comp.endTime)) {
        return { ok: false, error: "比赛已结束，不能再重置玩家数据" };
      }
      const player = await prisma.user.findUnique({
        where: { id: BigInt(uid) },
        select: { id: true, chineseName: true, englishName: true },
      });
      if (!player) return { ok: false, error: "玩家不存在" };
      const pname = player.chineseName || player.englishName || `#${uid}`;
      // 断开该玩家所有本场录像挂接（先取 id 列表做详情缓存失效，再批量断链；
      // 同 video.tournament 解除口径：tournamentId=null + compManual=false）
      const hooked = await prisma.video.findMany({
        where: { tournamentId: BigInt(id), user: BigInt(uid) },
        select: { id: true },
      });
      if (hooked.length) {
        await prisma.video.updateMany({
          where: { id: { in: hooked.map((v) => v.id) } },
          data: { tournamentId: null, compManual: false },
        });
        void invalidateVideoDetailCache(...hooked.map((v) => Number(v.id)));
      }
      // 清参赛态（玩家可能只报名未传录像，四表无论如何都清）：
      // 报名行 / 窗口会话 / 名次快照行 / 比赛详情页动态（type=2 报名、4=更新成绩，
      // 主体=玩家；type 1/3/5 全站事件 userId=0 不受影响）
      await prisma.$transaction([
        prisma.tournamentEntry.deleteMany({ where: { tournamentId: BigInt(id), userId: BigInt(uid) } }),
        prisma.tournamentWindowSession.deleteMany({ where: { tournamentId: BigInt(id), userId: BigInt(uid) } }),
        prisma.tournamentRankSnapshot.deleteMany({ where: { tournamentId: BigInt(id), userId: BigInt(uid) } }),
        prisma.tournamentEvent.deleteMany({ where: { tournamentId: BigInt(id), userId: BigInt(uid) } }),
      ]);
      // 个人动态撤下（type=58 报名 / 59 完赛，reference=比赛 id）——动态文本含比赛名，
      // 断链后残留会显示成「已删除比赛」兜底文案，直接撤干净（重置=当没参加过）
      await prisma.news.deleteMany({
        where: {
          type: { in: [NEWS_TYPE.TOUR_JOIN, NEWS_TYPE.TOUR_FINISH] },
          user: BigInt(uid),
          reference: BigInt(id),
        },
      });
      // 名次快照打脏 + 首页新闻流/头条缓存收口（动态行已删，tag 失效换新）
      await bumpTourRankRev(id);
      const homeRefreshSeq = refreshHomeNewsCache();
      console.log(`[tournament.resetPlayer] 比赛 #${id} 重置玩家 #${uid}：断开 ${hooked.length} 条录像，首页缓存收口 seq=${homeRefreshSeq}`);
      return {
        ok: true,
        message: hooked.length
          ? `已重置「${pname}」本场比赛数据：断开 ${hooked.length} 条录像挂接，参赛状态已清空，可重新参赛`
          : `已重置「${pname}」本场比赛数据：该玩家无挂接录像，报名/开赛状态已清空，可重新参赛`,
      };
    }

    // 随机生成比赛标识（2026-11-18 张老师需求）：5 位数字+大小写字母，服务端查重重抽
    case "tournament.genCode": {
      const code = await genUniqueTourCode();
      return { ok: true, message: code };
    }

    case "tournament.delete": {
      const id = toId(p.id);
      if (!id) return { ok: false, error: "参数错误：缺少比赛 ID" };
      const row = await prisma.tournament.findUnique({ where: { id: BigInt(id) } });
      if (!row) return { ok: false, error: "比赛不存在" };
      // 报名记录与动态一并清掉（无成绩/奖金挂接，级联安全）
      await prisma.tournamentEvent.deleteMany({ where: { tournamentId: BigInt(id) } });
      await prisma.tournamentEntry.deleteMany({ where: { tournamentId: BigInt(id) } });
      await prisma.tournamentRankSnapshot.deleteMany({ where: { tournamentId: BigInt(id) } });
      // 挂接在本场比赛的录像解挂（比赛没了，competition_id 列 置回 NULL）
      await prisma.video.updateMany({ where: { tournamentId: BigInt(id) }, data: { tournamentId: null, compManual: false } });
      await prisma.tournament.delete({ where: { id: BigInt(id) } });
      return { ok: true, message: `已删除比赛 #${id}「${row.name}」（含报名记录）` };
    }

    // 批量收录像（2026-11-13 三期张老师需求）：清单行「收录像」弹窗输入多个录像 ID
    // 一次性挂接到本比赛。已挂其他比赛的静默转入（张老师原话口径）；本就在本比赛的不动
    // 不写动态；变更的逐条写「玩家更新成绩」比赛动态（同单条 video.tournament 口径）。
    case "tournament.addVideos": {
      const compId = toId(p.id);
      if (!compId) return { ok: false, error: "参数错误：缺少比赛 ID" };
      const comp = await prisma.tournament.findUnique({
        where: { id: BigInt(compId) },
        select: { id: true, name: true, includeLevels: true },
      });
      if (!comp) return { ok: false, error: `比赛 #${compId} 不存在` };
      // 支持逗号/空格/换行等任意分隔，去重；单次上限 500 条防误粘大段文本
      const ids = [
        ...new Set(
          String(p.ids ?? "")
            .split(/[^\d]+/)
            .filter(Boolean),
        ),
      ].slice(0, 500);
      if (ids.length === 0) return { ok: false, error: "请输入至少一个录像 ID" };
      const found = await prisma.video.findMany({
        where: { id: { in: ids.map((s) => BigInt(s)) } },
        select: { id: true, user: true, tournamentId: true, level: true },
      });
      const missing = ids.filter((s) => !found.some((v) => v.id.toString() === s));
      // 收录级别过滤（张老师 2026-11-13：比赛设定可收录的录像级别，级别不符不收录）
      const levelSet = new Set(comp.includeLevels.split(",").map((s) => s.trim()));
      const levelRejected = found.filter((v) => !levelSet.has(v.level));
      const matched = found.filter((v) => levelSet.has(v.level));
      const compBig = BigInt(compId);
      let moved = 0;
      let already = 0;
      // 名次快照打脏（2026-11-28）：循环外按场去重各打一次，不在循环内逐条 bump
      const touchedTours = new Set<bigint>([compBig]);
      for (const v of matched) {
        if (v.tournamentId === compBig) {
          already++;
          continue;
        }
        await prisma.video.update({ where: { id: v.id }, data: { tournamentId: compBig, compManual: true } });
        if (v.tournamentId) {
          moved++;
          touchedTours.add(v.tournamentId);
        }
        // 挂接即补报名（2026-11-22 同口径）；幂等，同一玩家多条录像只补一次
        await ensureTourEntry(compId, Number(v.user));
        await addTourEvent(compId, TOUR_EVENT_SCORE, Number(v.user));
      }
      for (const tid of touchedTours) await bumpTourRankRev(tid);
      const parts: string[] = [`已收录 ${matched.length - already} 条录像`];
      if (moved) parts.push(`${moved} 条从其他比赛转入`);
      if (already) parts.push(`${already} 条本就在本比赛`);
      if (levelRejected.length) parts.push(`级别不符未收录：${levelRejected.map((v) => v.id.toString()).join("、")}`);
      if (missing.length) parts.push(`未找到：${missing.join("、")}`);
      return { ok: true, message: `「${comp.name}」${parts.join("，")}` };
    }

    // 给完赛名单发系统广播（2026-11-29 张老师需求）：后台比赛清单「完赛人数」弹层底部
    // 输入框 + 「发送系统广播」按钮的落点。收件人按比赛 ID 服务端重算（getTourFinishersBulk
    // 与弹层同一份数据源，含 60s 缓存），不信任前端传来的 UID 列表——防伪造收件人。
    // 消息形态与全站广播 message.broadcast 一致：is_system=1、发件人=操作管理员
    // （MessageFeed 按发件人展示「【系统广播】」），正文截 200 字，分批 insert。
    case "tournament.broadcastFinishers": {
      const compId = toId(p.id);
      if (!compId) return { ok: false, error: "参数错误：缺少比赛 ID" };
      const content = toText(p.content, MESSAGE_CONTENT_LIMIT);
      if (!content) return { ok: false, error: "请填写广播内容" };
      const comp = await prisma.tournament.findUnique({
        where: { id: BigInt(compId) },
        select: { id: true, name: true },
      });
      if (!comp) return { ok: false, error: `比赛 #${compId} 不存在` };
      const finishers = (await getTourFinishersBulk([compId])).get(compId) ?? [];
      // 完赛名单只含 uid；收件人再与 user_auth 求交——账号已注销/不存在的 uid 不落行
      //（message.to_user 虽无外键，但给幽灵 uid 发信没有意义且污染统计）
      const uids = [...new Set(finishers)];
      if (!uids.length) return { ok: false, error: "该比赛暂无完赛玩家" };
      const BATCH = 500;
      let sent = 0;
      const actorBig = BigInt(actor.uid);
      for (let i = 0; i < uids.length; i += BATCH) {
        const chunk = uids.slice(i, i + BATCH);
        const users = await prisma.userAuth.findMany({
          where: { id: { in: chunk.map((n) => BigInt(n)) } },
          select: { id: true },
        });
        if (!users.length) continue;
        const ts = BigInt(now());
        await prisma.message.createMany({
          data: users.map((u) => ({
            fromUser: actorBig,
            toUser: u.id,
            content,
            isRead: false,
            isSystem: true,
            createTime: ts,
            updateTime: ts,
          })),
        });
        sent += users.length;
        for (const u of users) notifyUserUnread(Number(u.id));
      }
      return {
        ok: true,
        message: `已向「${comp.name}」的 ${sent} 名完赛玩家发送系统广播：「${content.slice(0, 30)}${content.length > 30 ? "…" : ""}」`,
        done: sent,
      };
    }

    // ---------- 比赛奖金管理（2026-11-30 张老师需求） ----------
    // 四个 op 共用同一套流程：读快照（顺带同步完赛名单/名次）→ 改 → 落库 → 刷前台累计缓存。
    // 写操作只动「本 op 该动的字段」，其余金额/发放状态原样保留；金额一律服务端
    // 校验（非负、有限、≤上限）后两位小数落库。全部 administrator 权限（涉钱）。

    /** 加/删自定义列：add=加列（传 name），remove=删列（传 key）。默认两列不可删不可改名 */
    case "tournament.prize.setColumns": {
      const compId = toId(p.id);
      if (!compId) return { ok: false, error: "参数错误：缺少比赛 ID" };
      const { snap } = await loadPrizeSnapshot(compId);
      const cols = snap.columns;
      if (toBool(p.remove)) {
        const key = toText(p.key, 8);
        if (!key.startsWith("c")) return { ok: false, error: "默认列不可删除" };
        const idx = cols.findIndex((c) => c.key === key);
        if (idx < 0) return { ok: false, error: "列不存在" };
        const name = cols[idx].name;
        const next = cols.filter((c) => c.key !== key);
        const rows = snap.rows.map((r) => {
          const amounts = { ...r.amounts };
          delete amounts[key];
          return { ...r, amounts };
        });
        await savePrizeSnapshot(compId, { columns: next, rows });
        return { ok: true, message: `已删除列「${name}」` };
      }
      // 加列
      const name = toText(p.name, PRIZE_COL_NAME_MAX);
      if (!name) return { ok: false, error: "请填写列名" };
      if (cols.some((c) => c.name === name)) return { ok: false, error: `列名「${name}」已存在` };
      if (cols.length >= 2 + MAX_CUSTOM_COLUMNS) return { ok: false, error: `自定义列最多 ${MAX_CUSTOM_COLUMNS} 个` };
      // 取最小未占用 c 序号（删过列后序号可复用）
      let n = 1;
      while (cols.some((c) => c.key === `c${n}`)) n++;
      const next = [...cols, { key: `c${n}`, name, builtin: false }];
      const rows = snap.rows.map((r) => ({ ...r, amounts: { ...r.amounts, [`c${n}`]: 0 } }));
      await savePrizeSnapshot(compId, { columns: next, rows });
      return { ok: true, message: `已添加列「${name}」` };
    }

    /** 改单元格：uid + key + amount（元） */
    case "tournament.prize.setCell": {
      const compId = toId(p.id);
      const uid = toId(p.uid);
      const key = toText(p.key, 8);
      const amount = Number(p.amount);
      if (!compId || !uid) return { ok: false, error: "参数错误：缺少比赛或选手 ID" };
      if (!isValidPrizeAmount(amount)) return { ok: false, error: "金额须为非负数字" };
      const { snap } = await loadPrizeSnapshot(compId);
      if (!snap.columns.some((c) => c.key === key)) return { ok: false, error: "列不存在" };
      const row = snap.rows.find((r) => r.uid === uid);
      if (!row) return { ok: false, error: "该选手不在完赛名单中" };
      const rows = snap.rows.map((r) => (r.uid === uid ? { ...r, amounts: { ...r.amounts, [key]: roundAmount(amount) } } : r));
      await savePrizeSnapshot(compId, { columns: snap.columns, rows });
      // 已发放行的金额变了，前台「累计奖金」要跟着变
      if (row.paid) await revalidateTourPrizeCache();
      return { ok: true, message: "已保存" };
    }

    /** 切发放状态：uid + paid(true/false) */
    case "tournament.prize.setPaid": {
      const compId = toId(p.id);
      const uid = toId(p.uid);
      const paid = toBool(p.paid);
      if (!compId || !uid) return { ok: false, error: "参数错误：缺少比赛或选手 ID" };
      const { snap } = await loadPrizeSnapshot(compId);
      const row = snap.rows.find((r) => r.uid === uid);
      if (!row) return { ok: false, error: "该选手不在完赛名单中" };
      if (row.paid === paid) return { ok: true, message: "状态未变" };
      // 发放时刻（Unix 秒）：标记已发放落库；改回未发放清掉（张老师 2026-12-01 加「发放时间」列）
      const paidAt = now();
      const rows = snap.rows.map((r) =>
        r.uid === uid ? { ...r, paid, paidTime: paid ? paidAt : undefined } : r
      );
      await savePrizeSnapshot(compId, { columns: snap.columns, rows });
      await revalidateTourPrizeCache();
      return { ok: true, message: paid ? "已标记为已发放" : "已标记为未发放" };
    }

    /** 一键填写：GLM 解读 prize_plan → 服务端复算 → 落库（只动 rank/finish 两列） */
    case "tournament.prize.autofill": {
      const compId = toId(p.id);
      if (!compId) return { ok: false, error: "参数错误：缺少比赛 ID" };
      const comp = await prisma.tournament.findUnique({
        where: { id: BigInt(compId) },
        select: { name: true, prizeTotal: true, prizePlan: true },
      });
      if (!comp) return { ok: false, error: `比赛 #${compId} 不存在` };
      const { snap } = await loadPrizeSnapshot(compId);
      const res = await autofillPrizes(comp, snap);
      if ("error" in res) return { ok: false, error: res.error };
      await savePrizeSnapshot(compId, res.snap, res.note);
      await revalidateTourPrizeCache();
      return {
        ok: true,
        message: `已按分配方案填写：${res.snap.rows.length} 人，合计 ¥${res.total.toLocaleString("en-US")}`,
      };
    }

    /**
     * 奖金名单广播（2026-12-03 张老师需求）：给奖金管理页名单里的玩家发系统通知，两种形态：
     *   · 不传 filter＝全量个性化广播（每人一条，带名次/金额/发放状态）：
     *     已发放且金额 >0＝恭喜 + 金额已发放；未发放但金额 >0＝提醒尽快领取 + 领取期限
     *     （比赛结束 7 天后的具体时刻，逾期仍未领取视为将奖金赞助给雷网——01:00 张老师定）；
     *     金额为 0＝只报名次与感谢参赛
     *   · filter=paid/unpaid＝筛选广播（01:01 张老师追加）：管理员自定义统一文案，
     *     只发给该发放状态子集（前台筛选器选中「已发放/未发放」时的广播入口）
     * 收件人＝奖金快照名单（服务端 loadPrizeSnapshot 重算，不信任前端传 UID）；
     * 消息形态同全站广播：is_system=1、发件人=操作管理员（MessageFeed 显示「【系统广播】」）。
     * 金额格式化：整数不带小数，否则两位小数（与奖金页 fmtAmt 同口径）。
     */
    case "tournament.prize.broadcast": {
      const compId = toId(p.id);
      if (!compId) return { ok: false, error: "参数错误：缺少比赛 ID" };
      const comp = await prisma.tournament.findUnique({
        where: { id: BigInt(compId) },
        select: { name: true, endTime: true },
      });
      if (!comp) return { ok: false, error: `比赛 #${compId} 不存在` };
      const { snap } = await loadPrizeSnapshot(compId);
      if (!snap.rows.length) return { ok: false, error: "奖金名单为空，暂无可通知的玩家" };
      // 筛选参数校验：缺省=null（个性化全量）；合法值 paid/unpaid（统一文案子集）
      const filterRaw = String(p.filter ?? "").trim();
      if (filterRaw !== "" && filterRaw !== "paid" && filterRaw !== "unpaid") {
        return { ok: false, error: "筛选参数非法" };
      }
      const filter = filterRaw === "" ? null : (filterRaw as "paid" | "unpaid");
      const custom = filter ? toText(p.content, MESSAGE_CONTENT_LIMIT) : "";
      if (filter && !custom) return { ok: false, error: "请填写广播内容" };
      const targets = filter ? snap.rows.filter((r) => (filter === "paid" ? r.paid : !r.paid)) : snap.rows;
      if (!targets.length) {
        return { ok: false, error: `奖金名单中没有「${filter === "paid" ? "已发放" : "未发放"}」的玩家` };
      }
      // 收件人与 user_auth 求交——账号已注销/不存在的 uid 不落行（同 broadcastFinishers 口径）
      const uidSet = new Set(targets.map((r) => r.uid));
      const users = await prisma.userAuth.findMany({
        where: { id: { in: [...uidSet].map((n) => BigInt(n)) } },
        select: { id: true },
      });
      if (!users.length) return { ok: false, error: "名单中的玩家账号均已注销，无可通知对象" };
      const alive = new Set(users.map((u) => Number(u.id)));
      const fmtAmt = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(2));
      // 领取期限＝比赛结束 7 天后（北京时间 YYYY-MM-DD HH:mm，与清单页时间显示同口径 UTC+8 固定偏移）
      const deadlineSec = Number(comp.endTime) + 7 * 86400;
      const d = new Date((deadlineSec + 8 * 3600) * 1000);
      const pad = (n: number) => String(n).padStart(2, "0");
      const deadlineStr = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
      const ts = BigInt(now());
      const actorBig = BigInt(actor.uid);
      let sent = 0;
      for (const r of targets) {
        if (!alive.has(r.uid)) continue;
        const link = `[url /tournaments/${compId}]比赛详情页[/url]`;
        // 筛选广播＝统一文案原样发；个性化广播＝逐人拼名次/金额/发放状态
        const content = filter
          ? custom
          : (() => {
              const total = roundAmount(Object.values(r.amounts).reduce((s, v) => s + v, 0));
              return r.paid && total > 0
                ? `恭喜！你在比赛「${comp.name}」中获得第 ${r.rank} 名，奖金 ¥${fmtAmt(total)} 已发放，详情见 ${link}`
                : total > 0
                  ? `你在比赛「${comp.name}」中获得第 ${r.rank} 名，奖金 ¥${fmtAmt(total)} 待发放，请尽快领取；若 ${deadlineStr}（比赛结束 7 天后）仍未领取，视为将奖金赞助给雷网。详情见 ${link}`
                  : `你在比赛「${comp.name}」中获得第 ${r.rank} 名，感谢参赛！详情见 ${link}`;
            })().slice(0, MESSAGE_CONTENT_LIMIT);
        await prisma.message.create({
          data: {
            fromUser: actorBig,
            toUser: BigInt(r.uid),
            content,
            isRead: false,
            isSystem: true,
            createTime: ts,
            updateTime: ts,
          },
        });
        notifyUserUnread(r.uid);
        sent++;
      }
      return {
        ok: true,
        message: filter
          ? `已向「${comp.name}」奖金名单中「${filter === "paid" ? "已发放" : "未发放"}」的 ${sent} 名玩家发送系统广播：「${custom.slice(0, 30)}${custom.length > 30 ? "…" : ""}」`
          : `已向「${comp.name}」奖金名单的 ${sent} 名玩家发送系统通知`,
        done: sent,
      };
    }

    // ---------- 头像审核（2026-09-24）----------
    // approve：把待审图写进 user.avatar 生效
    // reject ：标记驳回；**若这张图正在生效**（AI 自动放行过），一并回滚到上传前的头像
    // ignore ：忽略（2026-12-18 张老师定语义）＝**静默通过，不发消息**：头像直接生效
    //          （写 user.avatar），但不发站内信、不发「更换头像」动态；记录保留
    //          （status=通过、reviewer=操作者、reason 注明静默）供已通过列表回溯。
    //          仅待审行可忽略。
    case "avatar.review": {
      const id = toId(p.id);
      const action = String(p.action ?? "");
      if (!id) return { ok: false, error: "参数错误：缺少审核记录 ID" };
      if (action !== "approve" && action !== "reject" && action !== "ignore") {
        return { ok: false, error: "参数错误：动作只能为 approve / reject / ignore" };
      }
      const row = await prisma.avatarReview.findUnique({ where: { id: BigInt(id) } });
      if (!row) return { ok: false, error: "审核记录不存在" };

      const target = await prisma.user.findUnique({
        where: { id: row.user },
        select: { chineseName: true, avatar: true },
      });
      const name = target?.chineseName ?? `#${row.user}`;
      // 只有「这张图当前正在对外展示」时才允许回滚，否则会把用户后来换上的新头像冲掉
      const isLive = !!target && target.avatar === row.filepath;
      const ts = BigInt(now());
      const reason = toText(p.reason, 100);

      // ignore：静默通过（2026-12-18 张老师定语义）——头像生效但不发任何通知
      // （不 notifyAvatar、不发「更换头像」动态），与 approve 的区别只在「静默」。
      // 仅限待审行；记录保留，reason 注明静默通过，已通过列表可回溯。
      if (action === "ignore") {
        if (row.status !== AVATAR_REVIEW_STATUS.PENDING) {
          return { ok: false, error: "仅待审记录可忽略" };
        }
        await prisma.$transaction(async (tx) => {
          await tx.user.update({
            where: { id: row.user },
            data: { avatar: row.filepath, updateTime: ts },
          });
          await tx.avatarReview.update({
            where: { id: row.id },
            data: {
              status: AVATAR_REVIEW_STATUS.APPROVED,
              reviewer: BigInt(actor.uid),
              reviewTime: ts,
              reason: "忽略（静默通过，未通知）",
            },
          });
        });
        // 三档小图兜底生成（同 approve 分支口径，失败不阻塞）
        try {
          await generateAvatarSizes(path.join(process.cwd(), "public", row.filepath));
        } catch {
          /* 小图失败不阻塞 */
        }
        return {
          ok: true,
          message: `已忽略（静默通过）${name}（#${Number(row.user)}）的头像，未通知用户`,
        };
      }

      if (action === "approve") {
        if (row.status === AVATAR_REVIEW_STATUS.APPROVED) {
          return { ok: false, error: "该头像已是通过状态" };
        }
        await prisma.$transaction(async (tx) => {
          await tx.user.update({
            where: { id: row.user },
            data: { avatar: row.filepath, updateTime: ts },
          });
          await tx.avatarReview.update({
            where: { id: row.id },
            data: {
              status: AVATAR_REVIEW_STATUS.APPROVED,
              reviewer: BigInt(actor.uid),
              reviewTime: ts,
              // AI 的初审说明保留在 reason 里会给用户看到，人工通过时清掉更干净
              reason: "管理员已通过",
            },
          });
          // 「更换头像」动态（与 AI 自动放行同口径，仅个人主页可见）
          await publishNews({ tx, type: NEWS_TYPE.AVATAR, userId: Number(row.user) });
        });
        // 三档小图补生成（2026-11-10 全站头像 WebP 化）：QQ 导入的头像在送审时已生成过；
        // 这里兜底覆盖「上传时生成失败」的场景。失败不影响审核主流程（前端回退原图）
        try {
          await generateAvatarSizes(path.join(process.cwd(), "public", row.filepath));
        } catch {
          /* 小图失败不阻塞审核 */
        }
        await notifyAvatar(row.user, "你上传的头像已通过审核，已更新。");
        return { ok: true, message: `通过 ${name}（#${Number(row.user)}）的头像` };
      }

      // reject
      const revert = row.status === AVATAR_REVIEW_STATUS.APPROVED && isLive;
      const data = {
        status: AVATAR_REVIEW_STATUS.REJECTED,
        reviewer: BigInt(actor.uid),
        reviewTime: ts,
        reason: reason || "不符合头像要求",
      };
      await prisma.$transaction([
        ...(revert
          ? [
              prisma.user.update({
                where: { id: row.user },
                data: { avatar: row.prevAvatar, updateTime: ts },
              }),
            ]
          : []),
        prisma.avatarReview.update({ where: { id: row.id }, data }),
      ]);
      await notifyAvatar(
        row.user,
        `你上传的头像未通过审核（${data.reason}），请重新上传本人真实照片。`,
      );
      return {
        ok: true,
        message: `驳回 ${name}（#${Number(row.user)}）的头像${revert ? "，并已回滚到上一张" : ""}`,
      };
    }

    // ---------- 站点开关 ----------
    case "site.setMaintenance": {
      const on = toBool(p.on);
      await setMaintenance(on);
      return { ok: true, message: on ? "维护模式已开启：注册/上传/发帖/评论/私信已停" : "维护模式已关闭，站点恢复正常" };
    }

    // ---------- 公开 API key（2026-10-24） ----------
    case "apikey.create": {
      const name = toText(p.name, 50);
      const note = toText(p.note, 200);
      if (!name) return { ok: false, error: "参数错误：需提供合作方名称" };
      const dup = await prisma.apiKey.findFirst({ where: { name } });
      if (dup) return { ok: false, error: `已存在同名合作方「${name}」（#${dup.id}），请换名或复用原 key` };
      const key = generateApiKey();
      const ts = BigInt(now());
      const row = await prisma.apiKey.create({
        data: { name, note, keyHash: sha256(key), status: 1, createTime: ts, updateTime: ts },
      });
      invalidateApiKeyCache();
      // 明文 key 只随接口响应回传给签发人弹窗展示（ApiKeyDialog）；
      // admin_log 留档脱敏版——日志页管理员（role≥10）可见，不能落明文（2026-10-27 修复）
      return {
        ok: true,
        logDetail: `已为「${name}」签发 API key（#${row.id}），明文已在签发弹窗显示`,
        message: `已为「${name}」签发 API key（#${row.id}）：${key} —— 请立即复制保存，明文不再显示`,
      };
    }

    case "apikey.revoke": {
      const id = toId(p.id);
      if (!id) return { ok: false, error: "参数错误：缺少 key ID" };
      const row = await prisma.apiKey.findUnique({ where: { id: BigInt(id) } });
      if (!row) return { ok: false, error: "key 不存在" };
      if (row.status === 0) return { ok: false, error: "该 key 已是禁用状态" };
      await prisma.apiKey.update({
        where: { id: BigInt(id) },
        data: { status: 0, updateTime: BigInt(now()) },
      });
      invalidateApiKeyCache();
      return { ok: true, message: `已禁用「${row.name}」的 API key（#${id}），最迟 30 秒内生效` };
    }

    case "apikey.restore": {
      const id = toId(p.id);
      if (!id) return { ok: false, error: "参数错误：缺少 key ID" };
      const row = await prisma.apiKey.findUnique({ where: { id: BigInt(id) } });
      if (!row) return { ok: false, error: "key 不存在" };
      if (row.status === 1) return { ok: false, error: "该 key 已是启用状态" };
      await prisma.apiKey.update({
        where: { id: BigInt(id) },
        data: { status: 1, updateTime: BigInt(now()) },
      });
      invalidateApiKeyCache();
      return { ok: true, message: `已恢复「${row.name}」的 API key（#${id}）` };
    }

    // 彻底删除（2026-12-01 张老师需求）：硬删 key 行，不可恢复；行没了，审计轨迹只剩 admin_log
    // 分时用量一并清掉——留着会在走势图上出「key #N」孤儿聚合行（env 草案 key 记 0，不在本表，天然防误删）
    case "apikey.delete": {
      const id = toId(p.id);
      if (!id) return { ok: false, error: "参数错误：缺少 key ID" };
      const row = await prisma.apiKey.findUnique({ where: { id: BigInt(id) } });
      if (!row) return { ok: false, error: "key 不存在" };
      await prisma.$transaction([
        prisma.apiKeyUsage.deleteMany({ where: { key: BigInt(id) } }),
        prisma.apiKey.delete({ where: { id: BigInt(id) } }),
      ]);
      invalidateApiKeyCache();
      return {
        ok: true,
        logDetail: `已彻底删除「${row.name}」的 API key（#${id}）及其分时用量记录`,
        message: `已彻底删除「${row.name}」的 API key（#${id}），不可恢复`,
      };
    }

    // 手动个别限速（2026-11-07）：每分钟请求上限，0=不限速；变更最迟 30 秒生效（鉴权缓存）
    case "apikey.setRateLimit": {
      const id = toId(p.id);
      if (!id) return { ok: false, error: "参数错误：缺少 key ID" };
      const limit = Math.floor(Number(p.ratePerMin));
      if (!Number.isFinite(limit) || limit < 0 || limit > 6000) {
        return { ok: false, error: "限速值需为 0–6000 的整数（0=不限速）" };
      }
      const row = await prisma.apiKey.findUnique({ where: { id: BigInt(id) } });
      if (!row) return { ok: false, error: "key 不存在" };
      await prisma.apiKey.update({
        where: { id: BigInt(id) },
        data: { ratePerMin: limit, updateTime: BigInt(now()) },
      });
      invalidateApiKeyCache();
      const desc = limit === 0 ? "不限速" : `${limit} 次/分钟`;
      return {
        ok: true,
        logDetail: `已将「${row.name}」（#${id}）的 API 限速设为 ${desc}`,
        message: `已将「${row.name}」限速设为 ${desc}，最迟 30 秒生效`,
      };
    }

    // 编辑（2026-12-02 张老师需求）：只改合作方名称与备注，不动 key 本体；
    // 改名查重（同 create 口径），缓存里存了 name，改完一并失效
    case "apikey.update": {
      const id = toId(p.id);
      if (!id) return { ok: false, error: "参数错误：缺少 key ID" };
      const row = await prisma.apiKey.findUnique({ where: { id: BigInt(id) } });
      if (!row) return { ok: false, error: "key 不存在" };
      const name = toText(p.name, 50);
      const note = toText(p.note, 200);
      if (!name) return { ok: false, error: "参数错误：合作方名称不能为空" };
      if (name !== row.name) {
        const dup = await prisma.apiKey.findFirst({ where: { name } });
        if (dup) return { ok: false, error: `已存在同名合作方「${name}」（#${dup.id}），请换名` };
      }
      if (name === row.name && note === (row.note ?? "")) {
        return { ok: false, error: "内容未变化" };
      }
      await prisma.apiKey.update({
        where: { id: BigInt(id) },
        data: { name, note, updateTime: BigInt(now()) },
      });
      invalidateApiKeyCache();
      return {
        ok: true,
        logDetail: `已编辑 API key（#${id}）：「${row.name}」→「${name}」`,
        message: `已更新「${name}」（#${id}）的名称与备注`,
      };
    }

    // 轮转（2026-12-02 张老师需求）：重签明文、旧 key 立即作废（鉴权缓存最迟 30 秒）；
    // 名称/备注/限速/scopes/状态全部保留，只换 keyHash——与「删了重签」相比保留
    // key ID 与历史统计，合作方侧口径不变
    case "apikey.rotate": {
      const id = toId(p.id);
      if (!id) return { ok: false, error: "参数错误：缺少 key ID" };
      const row = await prisma.apiKey.findUnique({ where: { id: BigInt(id) } });
      if (!row) return { ok: false, error: "key 不存在" };
      const key = generateApiKey();
      await prisma.apiKey.update({
        where: { id: BigInt(id) },
        data: { keyHash: sha256(key), updateTime: BigInt(now()) },
      });
      invalidateApiKeyCache();
      return {
        ok: true,
        logDetail: `已轮转「${row.name}」的 API key（#${id}），旧 key 立即作废，新明文已在轮转弹窗显示`,
        message: `已为「${row.name}」轮转 API key（#${id}）：${key} —— 请立即复制保存，明文不再显示`,
      };
    }

    default:
      return { ok: false, error: `未实现的操作：${op}` };
  }
}

// ---------- 工具 ----------

function now(): number {
  return Math.floor(Date.now() / 1000);
}

const N = (v: bigint | number | null | undefined): number => Number(v ?? 0);

/** 事务客户端类型（与 userstnb.ts 同款推导） */
type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

// ---------- 账户合并：成绩六池 best-of 合并（user.merge 专用） ----------

// 登录名是否本身是邮箱（与 src/app/api/account/email/route.ts 同一口径）
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const MERGE_LEVELS = ["beg", "int", "exp"] as const;
const sField = (lv: string, order: "Time" | "3bvs", suffix = "") => `${lv}${order}${suffix}`;

/** user_scores(_nf) 委托联合的公共面（TS2349 → cast 委托接口，见 MEMORY 铁律） */
interface ScoresTbl {
  findUnique(args: { where: { id: bigint } }): Promise<Record<string, bigint | number | null> | null>;
  upsert(args: {
    where: { id: bigint };
    create: Record<string, unknown>;
    update: Record<string, unknown>;
  }): Promise<unknown>;
  update(args: { where: { id: bigint }; data: Record<string, unknown> }): Promise<unknown>;
}

/** 行 → 数值视图（去 id，BigInt→Number） */
function scoreRowNums(row: Record<string, bigint | number | null> | null): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  if (row) {
    for (const [k, v] of Object.entries(row)) {
      if (k === "id" || k === "createTime" || k === "updateTime") continue;
      out[k] = v == null ? null : Number(v);
    }
  }
  return out;
}

/** review.ts withSum 同款：时间三级齐全才合计；3BV/s 允许「有初级成绩但未达限界」按 0 参与合计 */
function withScoreSum(row: Record<string, number | null>): void {
  const hasBeg = (row[sField("beg", "Time")] ?? 0) > 0;
  if (hasBeg && row[sField("beg", "3bvs")] == null) row[sField("beg", "3bvs")] = 0;
  if (!hasBeg && row[sField("beg", "3bvs")] === 0) row[sField("beg", "3bvs")] = null;
  const t = MERGE_LEVELS.map((l) => row[sField(l, "Time")] ?? 0);
  const b = MERGE_LEVELS.map((l) => row[sField(l, "3bvs")] ?? 0);
  row.sumTime = t.every((x) => x > 0) ? t.reduce((a, c) => a + c, 0) : 0;
  row.sum3bvs = hasBeg && b[1] > 0 && b[2] > 0 ? b.reduce((a, c) => a + c, 0) : 0;
}

/** 数值视图 → 写库 data（BigInt 转换；时间戳列不写） */
function scoreData(row: Record<string, number | null>): Record<string, bigint | number | null> {
  const data: Record<string, bigint | number | null> = {};
  for (const [k, v] of Object.entries(row)) {
    if (v == null) {
      data[k] = null;
      continue;
    }
    data[k] = k.endsWith("Video") || k.endsWith("Date") ? BigInt(v) : v;
  }
  return data;
}

/** user_scores(_nf) 六池 best-of 合并：源行并入目标行（逐格取优）后源行清零，返回目标合并后 expTime。
 *  比较语义与 review.ts userScoresOnInsert 完全一致：时间更小 / 3BV/s 更大才覆盖；
 *  源行的老站遗产无录像纪录（无指针）同样参与取优——真值来源以行值为准，与
 *  repair-user-scores.ts「保留优于录像真值的遗产值」口径兼容。 */
async function mergeUserScores(tx: Tx, nf: boolean, srcId: number, tgtId: number): Promise<number> {
  const table = (nf ? tx.userScoresNf : tx.userScores) as unknown as ScoresTbl;
  const a = scoreRowNums(await table.findUnique({ where: { id: BigInt(srcId) } }));
  const b = scoreRowNums(await table.findUnique({ where: { id: BigInt(tgtId) } }));
  const merged: Record<string, number | null> = b ?? {};
  for (const lv of MERGE_LEVELS) {
    for (const order of ["Time", "3bvs"] as const) {
      const f = sField(lv, order);
      const av = a[f] ?? 0;
      if (av <= 0) continue;
      const cur = merged[f] ?? 0;
      const better = order === "Time" ? cur === 0 || av < cur : cur === 0 || av > cur;
      if (!better) continue;
      merged[f] = av;
      merged[sField(lv, order, "Video")] = a[sField(lv, order, "Video")] ?? null;
      merged[sField(lv, order, "Date")] = a[sField(lv, order, "Date")] ?? null;
    }
  }
  withScoreSum(merged);
  const ts = BigInt(now());
  await table.upsert({
    where: { id: BigInt(tgtId) },
    create: { id: BigInt(tgtId), ...scoreData(merged), createTime: ts, updateTime: ts },
    update: { ...scoreData(merged), updateTime: ts },
  });
  // 源行清零防双计：值格与指针格全部置空、合计归零（行不存在则无事发生）
  if (Object.keys(a).length) {
    const blank: Record<string, bigint | number | null> = {};
    for (const lv of MERGE_LEVELS) {
      for (const order of ["Time", "3bvs"] as const) {
        blank[sField(lv, order)] = null;
        blank[sField(lv, order, "Video")] = null;
        blank[sField(lv, order, "Date")] = null;
      }
    }
    blank.sumTime = 0;
    blank.sum3bvs = 0;
    await table.update({ where: { id: BigInt(srcId) }, data: blank });
  }
  return merged.expTime ?? 0;
}

/** user_stat 录像计数重算（前台可见口径 status<>0：待审 10 + 通过 20 计，屏蔽 0 不计）。
 *  upsert：行可能缺失（review.ts syncUserStatVideoCount 同款兜底） */
async function recomputeUserStatVideos(tx: Tx, userId: number): Promise<void> {
  const rows = await tx.video.groupBy({
    by: ["level"],
    where: { user: BigInt(userId), status: { not: VIDEO_STATUS.BANNED } },
    _count: { _all: true },
  });
  const c: Record<string, number> = { beg: 0, int: 0, exp: 0 };
  for (const r of rows) c[r.level] = r._count._all;
  const ts = BigInt(now());
  await tx.userStat.upsert({
    where: { id: BigInt(userId) },
    create: {
      id: BigInt(userId),
      begVideos: c.beg,
      intVideos: c.int,
      expVideos: c.exp,
      createTime: ts,
      updateTime: ts,
    },
    update: { begVideos: c.beg, intVideos: c.int, expVideos: c.exp, updateTime: ts },
  });
}

/* ---------- 屏蔽 → 低信任分流（2026-10-28 张老师需求：录像处理与人处理分开） ----------
 *
 * 后台屏蔽录像弹窗新增「是否将上传者加入低信任用户组」勾选（2026-10-29 起默认不勾）：
 * · 勾选 → 屏蔽史自然生效，上传者经 lowtrust.ts 既有推导自动入组（零写入，列表可溯源）；
 * · 不勾 → 屏蔽完成后写 low_trust_exempt=now，把「时刻早于本次屏蔽」的屏蔽史整体豁免，
 *   上传者不进组。判定端（lib/lowtrust.ts / 分拣 / 上传限流）零改动——豁免就是既有
 *   「人工移出」机制的字段复用，语义完全一致。
 * · 只对「屏蔽前还不是成员」的用户新写豁免：已在组的成员不受本次选择影响
 *  （在组是因为更早的屏蔽/反作弊标记，不该被本次「不加入」顺手移出）。
 * · 未传 lowTrust 参数的调用方（脚本 / user.clearCheatPenalty 恢复 / video.delete
 *   预屏蔽）维持旧行为：屏蔽史自动入组（从严），不打扰既有链路。
 */

interface BanTrustPre {
  userId: number;
  name: string;
  /** 屏蔽前是否已是低信任组成员（封禁账号恒 false——本就不入组） */
  member: boolean;
  /** 账号是否处于封禁状态（封禁不入组、组列表也不显示，提示省略） */
  accountBanned: boolean;
  /** 屏蔽前 low_trust_exempt 值（不加入路径只在非成员时整体前移，成员不动） */
  exemptAt: number;
}

/** 屏蔽前取上传者低信任态（单条 video.review 用） */
async function preBanTrust(videoId: number): Promise<BanTrustPre | null> {
  const video = await prisma.video.findUnique({
    where: { id: BigInt(videoId) },
    select: { user: true },
  });
  if (!video) return null;
  return preBanTrustUser(N(video.user));
}

async function preBanTrustUser(uid: number): Promise<BanTrustPre | null> {
  const user = await prisma.user.findUnique({
    where: { id: BigInt(uid) },
    select: { chineseName: true, status: true, lowTrustUntil: true, lowTrustExempt: true },
  });
  if (!user) return null;
  const blocked = await loadBlockedHistoryOf(uid);
  const state = lowTrustState(user, blocked, now());
  return {
    userId: uid,
    name: user.chineseName,
    member: state.member,
    accountBanned: user.status === -1,
    exemptAt: state.exemptAt,
  };
}

/** 「屏蔽后新入组」判定：原本不是成员、且不是封禁账号（封禁不入组），
 *  本次屏蔽经屏蔽史推导让其成为成员 */
function newlyJoined(pre: BanTrustPre): boolean {
  return !pre.member && !pre.accountBanned;
}

/** 屏蔽后写回（单条 video.review 用）：返回 note 供 message 拼接
 *  · 勾选加入 → 零写入，屏蔽史自然入组；新入组给提示
 *  · 不加入   → 非成员写 exempt=now 豁免本次屏蔽；已在组保持不动 */
async function postBanTrust(pre: BanTrustPre | null, lowTrust: boolean): Promise<{ note: string }> {
  if (!pre) return { note: "" };
  if (lowTrust) {
    return newlyJoined(pre) ? { note: `，${pre.name}（#${pre.userId}）已加入低信任用户组` } : { note: "" };
  }
  const applied = await applyBanTrustExempt(pre);
  return { note: applied ? `，${applied}` : "" };
}

/** 写豁免（不加入低信任组的路径）：非成员才写；返回 message 片段（空=无需动作） */
async function applyBanTrustExempt(pre: BanTrustPre): Promise<string> {
  if (pre.member || pre.accountBanned) return "";
  await prisma.user.update({
    where: { id: BigInt(pre.userId) },
    data: { lowTrustExempt: BigInt(now()) },
  });
  return `${pre.name}（#${pre.userId}）未加入低信任用户组`;
}

/** 批量消息用名列表：≤3 个全列，超过给「N 名玩家」 */
function namesBrief(names: string[]): string {
  if (!names.length) return "";
  if (names.length <= 3) return `${names.join("、")} `;
  return `${names.length} 名玩家 `;
}

function statusName(status: number): string {
  return status === VIDEO_STATUS.REVIEWED ? "已通过" : status === VIDEO_STATUS.BANNED ? "已屏蔽" : "待审核";
}

/** 随机密码：排除 0/O/1/l/I 等易混字符 */
function randomPassword(len: number): string {
  const chars = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const buf = randomBytes(len);
  return Array.from(buf, (b) => chars[b % chars.length]).join("");
}

/** 头像审核结果通知用户（站内信）。发信失败不阻断审核——结果已落库，不影响主流程。 */
async function notifyAvatar(userId: bigint, content: string): Promise<void> {
  try {
    await sendSystemMessage(Number(userId), content);
  } catch (e) {
    console.warn("[ops] 头像通知发送失败", e);
  }
}
