// 比赛奖金管理（2026-11-30 张老师需求）
//
// 后台比赛清单「操作」列 → 已结束比赛多一个「奖金管理」：页面＝已完赛选手按名次排序
// + 奖金列（名次奖励 / 完赛奖励为默认两列，后台可手动加列）+ 总计 + 每人「已发放/未发放」
// 胶囊开关；「一键填写」调大模型解读 prize_plan 自动分配（主要算名次奖励与完赛奖励）。
//
// 存储（schema TournamentPrize，一场比赛一行宽表）：
//   columns = [{ key, name, builtin }]   key 固定 rank / finish 为默认列，自定义列 c1/c2…
//   rows    = [{ uid, rank, amounts: { 列key: 元 }, paid }]
// 总计不落库（各行金额之和，读时算）；发放状态 paid 落每行。
//
// 名次口径：与 getTourRanking 严格同源（同一次排序的 index+1）；完赛口径：与
// getTourFinishersBulk 同源（finisherUidsOf）。名单只含「已完赛」玩家——有成绩但
// 没完赛的（缺级别录像/有保底成绩）不进奖金页，这是张老师原话「所有已完赛选手」。
//
// 前台展示（张老师 2026-11-30 追加）：只有 paid=true 的行才算「获得奖金」——
// 比赛详情页「成绩」板块「我的名次」下加「获得奖金」（金色）；/tournaments 列表页
// 「累计奖金」按已发放金额累加。未发放的不显示、不累计。

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getTourRanking, getTourFinishersBulk } from "@/lib/tournament";

/** 默认两列：名次奖励 / 完赛奖励 */
export const PRIZE_COL_RANK = "rank";
export const PRIZE_COL_FINISH = "finish";
export const DEFAULT_PRIZE_COLUMNS: PrizeColumn[] = [
  { key: PRIZE_COL_RANK, name: "名次奖励", builtin: true },
  { key: PRIZE_COL_FINISH, name: "完赛奖励", builtin: true },
];

/** 自定义列上限（防无限加列把表撑爆） */
export const MAX_CUSTOM_COLUMNS = 10;

/** 列定义 */
export interface PrizeColumn {
  /** 列 key（rank/finish 默认列；自定义列 c1/c2…） */
  key: string;
  /** 列名（后台填的列名，≤20 字） */
  name: string;
  /** 默认列=true（不可删、不可改名；自定义列可删/可改名） */
  builtin: boolean;
}

/** 单行（一名选手一行；金额单位元，最多两位小数） */
export interface PrizeRow {
  uid: number;
  rank: number;
  /** 各列金额（元）；缺键视为 0 */
  amounts: Record<string, number>;
  paid: boolean;
  /** 发放时刻（Unix 秒）——标记已发放时落库；改回未发放清掉（张老师 2026-12-01 加「发放时间」列） */
  paidTime?: number;
  /** ---- 以下两个为**读快照时现场附带、不落库**（savePrizeSnapshot 剥掉）----
   *  time=总成绩（score 域，getTourRanking 同源同值）；calc=计算过程明细（hover 气泡） */
  time?: number;
  calc?: { lv: string; n: number; real: number; fill: number; floorScore: number }[] | null;
}

/** 一次完整快照（落库整份 JSON） */
export interface PrizeSnapshot {
  columns: PrizeColumn[];
  rows: PrizeRow[];
}

/** 金额上限（元）：单格 1e6，防误填/防 AI 输出离谱值 */
export const PRIZE_MAX_AMOUNT = 1_000_000;

/** 列名上限（字） */
export const PRIZE_COL_NAME_MAX = 20;

export function emptyPrizeSnapshot(): PrizeSnapshot {
  return { columns: DEFAULT_PRIZE_COLUMNS.map((c) => ({ ...c })), rows: [] };
}

export function isValidPrizeColumnKey(k: string): boolean {
  return /^[a-z0-9_]{1,8}$/.test(k);
}

export function isValidPrizeAmount(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= PRIZE_MAX_AMOUNT;
}

/** 金额统一两位小数（AI 输出与手填都过一遍，防浮点尾差如 7.810000001） */
export function roundAmount(v: number): number {
  return Math.round(v * 100) / 100;
}

/** 列 key 唯一性 */
export function isValidPrizeColumns(columns: unknown): columns is PrizeColumn[] {
  if (!Array.isArray(columns) || columns.length < 2 || columns.length > 2 + MAX_CUSTOM_COLUMNS) return false;
  const seen = new Set<string>();
  for (let i = 0; i < columns.length; i++) {
    const c = columns[i] as Record<string, unknown>;
    if (!c || typeof c !== "object") return false;
    const key = typeof c.key === "string" ? c.key : "";
    const name = typeof c.name === "string" ? c.name.trim() : "";
    if (i < 2) {
      if (key !== DEFAULT_PRIZE_COLUMNS[i].key || name !== DEFAULT_PRIZE_COLUMNS[i].name) return false;
    } else {
      if (!/^c\d+$/.test(key) || !name || name.length > PRIZE_COL_NAME_MAX) return false;
    }
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

/**
 * 把列数组校验并规范化：
 *  · 必须是数组，长度 2..(2+MAX_CUSTOM_COLUMNS)
 *  · 前两项恒为默认两列（rank / finish），顺序固定、名称固定
 *  · 自定义列 key 匹配 ^c\d+$ 且不重复，列名非空 ≤20 字
 * 返回规范化后的新数组；非法返回 null。
 */
export function normalizeColumns(input: unknown): PrizeColumn[] | null {
  if (!isValidPrizeColumns(input)) return null;
  return input.map((c, i) => ({
    key: c.key,
    name: i < 2 ? c.name : c.name.trim(),
    builtin: i < 2,
  }));
}

/**
 * 把 rows 数组校验并规范化：uid/rank 为正整数、amounts 为各列金额（缺键补 0、
 * 非 finite/负数/超上限一律拒）、paid 为布尔。返回 { rows }；非法返回 null。
 * 只接受 columns 里存在的 key，多余 key 丢弃（删列后残留的金额自然清掉）。
 */
export function normalizeRows(input: unknown, columns: PrizeColumn[]): PrizeRow[] | null {
  if (!Array.isArray(input) || input.length > 2000) return null;
  const keys = columns.map((c) => c.key);
  const seen = new Set<number>();
  const rows: PrizeRow[] = [];
  for (const r of input) {
    if (!r || typeof r !== "object") return null;
    const row = r as Record<string, unknown>;
    const uid = row.uid;
    const rank = row.rank;
    if (typeof uid !== "number" || !Number.isInteger(uid) || uid <= 0) return null;
    if (typeof rank !== "number" || !Number.isInteger(rank) || rank <= 0) return null;
    if (seen.has(uid)) return null;
    seen.add(uid);
    const a = (row.amounts ?? {}) as Record<string, unknown>;
    const amounts: Record<string, number> = {};
    for (const k of keys) {
      const v = a[k] ?? 0;
      if (!isValidPrizeAmount(v)) return null;
      amounts[k] = rowTotal_amount(v);
    }
    rows.push({
      uid,
      rank,
      amounts,
      paid: row.paid === true,
      // 发放时刻只在已发放时保留（改回未发放的行即使 JSON 里残留也清掉）
      ...(row.paid === true && typeof row.paidTime === "number" && Number.isInteger(row.paidTime) && row.paidTime > 0
        ? { paidTime: row.paidTime }
        : {}),
    });
  }
  return rows;
}

function rowTotal_amount(v: number): number {
  return roundAmount(v);
}

/** 按名次升序（同名次按 uid 升序兜底）——落库前与读出后统一用它排 */
export function sortRows(rows: PrizeRow[]): PrizeRow[] {
  return [...rows].sort((a, b) => a.rank - b.rank || a.uid - b.uid);
}

/** 行总计（各列金额之和，两位小数） */
export function rowTotal(r: PrizeRow): number {
  return roundAmount(Object.values(r.amounts).reduce((s, v) => s + v, 0));
}

/** 列合计（页面「合计」行用） */
export function columnTotals(snap: PrizeSnapshot): Record<string, number> {
  return Object.fromEntries(
    snap.columns.map((c) => [c.key, roundAmount(snap.rows.reduce((s, r) => s + (r.amounts[c.key] ?? 0), 0))])
  );
}

/** 已发放总额（前台「累计奖金」用：只算 paid=true 的行） */
export function paidTotalOf(snap: PrizeSnapshot): number {
  return roundAmount(snap.rows.filter((r) => r.paid).reduce((s, r) => s + rowTotal(r), 0));
}

// ---------- 名单与名次（与排行榜/完赛名单同源） ----------

/** 已完赛选手的 uid + 名次 + 成绩（名次/成绩＝排行榜序号与总分，与 getTourRanking 同源；只保留完赛者） */
export async function loadFinisherRanks(compId: number): Promise<{ uid: number; rank: number; time: number; calc: PrizeRow["calc"] }[]> {
  const [ranked, finisherMap] = await Promise.all([
    getTourRanking(compId, null),
    getTourFinishersBulk([compId]),
  ]);
  const finishers = new Set(finisherMap.get(compId) ?? []);
  return ranked
    .filter((r) => finishers.has(r.uid))
    .map((r) => ({ uid: r.uid, rank: r.rank, time: r.time, calc: r.calc }));
}

/** 读快照：无行时列回默认、行按当前完赛名单与名次初始化（金额全 0、未发放）。
 *  每次读都同步名单：新完赛者补行、离开名单者（录像移出/审核变化）删行、名次刷新；
 *  已填金额与发放状态保留。dirty=true 表示名单与落库不同（调用方决定要不要回写）。 */
export async function loadPrizeSnapshot(compId: number): Promise<{
  snap: PrizeSnapshot;
  dirty: boolean;
  aiNote: string;
  updateTime: number;
}> {
  const row = await prisma.tournamentPrize.findUnique({ where: { tournamentId: BigInt(compId) } });
  const columns = row ? normalizeColumns(row.columns) ?? DEFAULT_PRIZE_COLUMNS.map((c) => ({ ...c })) : DEFAULT_PRIZE_COLUMNS.map((c) => ({ ...c }));
  const prevRows = row ? normalizeRows(row.rows, columns) ?? [] : [];
  const ranks = await loadFinisherRanks(compId);
  const prev = new Map(prevRows.map((r) => [r.uid, r]));
  const rankBy = new Map(ranks.map((r) => [r.uid, r]));
  const rows: PrizeRow[] = ranks.map(({ uid, rank, time, calc }) => {
    const old = prev.get(uid);
    if (old) {
      const amounts: Record<string, number> = {};
      for (const c of columns) amounts[c.key] = old.amounts[c.key] ?? 0;
      return {
        uid,
        rank,
        amounts,
        paid: old.paid,
        ...(old.paidTime !== undefined ? { paidTime: old.paidTime } : {}),
        time,
        calc,
      };
    }
    return { uid, rank, amounts: Object.fromEntries(columns.map((c) => [c.key, 0])), paid: false, time, calc };
  });
  const snap = { columns, rows };
  const dirty =
    !row ||
    prevRows.length !== rows.length ||
    rows.some((r) => {
      const o = prev.get(r.uid);
      return !o || o.rank !== r.rank || Object.keys(r.amounts).length !== Object.keys(o.amounts).length;
    });
  return { snap, dirty, aiNote: row?.aiNote ?? "", updateTime: Number(row?.updateTime ?? 0) };
}

/** 落库（整份覆盖；aiNote 传 undefined 表示不动） */
export async function savePrizeSnapshot(
  compId: number,
  snap: PrizeSnapshot,
  aiNote?: string
): Promise<void> {
  // Prisma Json 字段要 InputJsonValue：接口类型数组不能直接赋，cast 一次（运行时就是普通 JSON）
  // 落库前剥掉读快照现场附带的 time/calc（不落库，每次读都重算）
  const plainRows = snap.rows.map((r) => ({
    uid: r.uid,
    rank: r.rank,
    amounts: r.amounts,
    paid: r.paid,
    ...(r.paidTime !== undefined ? { paidTime: r.paidTime } : {}),
  }));
  const data = {
    columns: snap.columns as unknown as Prisma.InputJsonValue,
    rows: plainRows as unknown as Prisma.InputJsonValue,
    ...(aiNote !== undefined ? { aiNote } : {}),
    updateTime: BigInt(Math.floor(Date.now() / 1000)),
  };
  await prisma.tournamentPrize.upsert({
    where: { tournamentId: BigInt(compId) },
    create: { tournamentId: BigInt(compId), ...data, ...(aiNote === undefined ? { aiNote: "" } : {}) },
    update: data,
  });
}

// ---------- 一键填写（GLM 解读 prize_plan） ----------

export const PRIZE_AI_MODEL = process.env.PRIZE_AI_MODEL || "glm-4-flash";
/** 一键填写超时（ms）——按钮在用户等待路径上，给足但有限 */
export const PRIZE_AI_TIMEOUT_MS = 25_000;
const GLM_API_URL = process.env.GLM_API_URL || "https://open.bigmodel.cn/api/paas/v4/chat/completions";
const GLM_API_KEY = process.env.GLM_API_KEY;

/** GLM 产出「规则」而非逐人金额——服务端复算。关键设计（2026-11-30 实测）：让模型
 *  换算金额它会把奖池认错（note 说「名次奖池 400」却按总奖金 900 算 40%=360），所以
 *  模型只输出「奖池 + 比例」这种它擅长的抽取，乘法全在服务端。 */
export interface PrizeRule {
  /** 名次奖励段：第 from..to 名，每人 amount = pool × pct（pct 为 0-1 比例）或直接 amount */
  rank: { from: number; to: number; amount: number }[];
  /** 完赛奖励：每人 amount 元 | 完赛奖池 share 元平分（floor 到分） */
  finish: { amount: number } | { share: number };
  /** 名次奖池（模型抽取，服务端校验各段 pct 之和 ≤ 1 且与 pool 相乘不超 pool） */
  rankPool: number | null;
}

export interface AutofillOutcome {
  snap: PrizeSnapshot;
  note: string;
  total: number;
}

/**
 * 一键填写：把 prize_plan 原文 + 完赛人数交给 GLM，让它输出结构化分配规则，服务端复算
 * 每人金额（全部算术在服务端，模型不碰乘法）。安全闸：段不重叠、不越界（越界钳到 N）、
 * 金额非负、分配总额不得超 prize_total。未配置 key / 超时 / 解析失败 → error，不落库。
 */
export async function autofillPrizes(
  comp: { name: string; prizeTotal: number; prizePlan: string },
  snap: PrizeSnapshot
): Promise<AutofillOutcome | { error: string }> {
  const plan = (comp.prizePlan ?? "").trim();
  if (!plan) return { error: "本场比赛尚未填写分配方案，请先在比赛信息里填写「分配方案」" };
  if (!snap.rows.length) return { error: "本场比赛暂无完赛选手，无法分配" };
  if (!GLM_API_KEY) return { error: "服务端未配置 GLM_API_KEY，一键填写不可用" };
  const n = snap.rows.length;

  const system =
    "你是扫雷网（saolei.wang）比赛奖金分配助手。管理员给你一份比赛奖金分配方案原文，" +
    "你只负责把它解读为结构化的分配规则，不要做任何乘法或金额换算——那些由服务端完成。";
  const user =
    `比赛：${comp.name}\n总奖金：${comp.prizeTotal} 元\n完赛人数 N：${n}\n分配方案原文：\n${plan}\n\n` +
    "请输出 JSON（只输出 JSON）：\n" +
    "{\n" +
    '  "rankPool": <数字, 名次奖励的奖池总额（元）；方案没写奖池只有固定金额则为 null>,\n' +
    '  "rank": [\n' +
    '    {"from": 1, "to": 1, "pct": 0.4} 或 {"from": 1, "to": 1, "amount": 600}, ...\n' +
    "  ],\n" +
    '  "finish": {"amount": <每人完赛奖励元>} 或 {"share": <完赛奖池总额元, 由全部完赛者平分>},\n' +
    '  "note": "<中文, 解读依据, ≤200字>"\n' +
    "}\n" +
    "规则：\n" +
    "- 方案写百分比的（如「第一名 40%」）：rankPool 填这些百分比所依据的奖池金额，每段只填 pct（0-1 的小数，如 40% → 0.4），**不要填 amount**。\n" +
    "- 方案写固定金额的（如「第一名 ¥600」）：rankPool 填 null，每段填 amount（元），**不要填 pct**。\n" +
    "- 区间名次（如「第4-6名：6%」）写成一段 {from:4, to:6, pct:0.06}；每段 pct 是「该名次每人」的比例，不是整段合计。\n" +
    "- from/to 直接抄方案里的名次，不要因为 N 小就改写（服务端会处理超出的名次）。\n" +
    "- 完赛奖励按奖池平分的用 share；固定每人金额的用 amount；两者只出现一个。\n" +
    "- 没有名次奖励写 \"rank\": [] 且 rankPool 为 null。\n" +
    "- note 里说清楚：名次奖池是多少、完赛奖池是多少、各名次段怎么对应。";

  const body = {
    model: PRIZE_AI_MODEL,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    temperature: 0.1,
    max_tokens: 900,
    response_format: { type: "json_object" as const },
  };

  try {
    const resp = await fetch(GLM_API_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${GLM_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(PRIZE_AI_TIMEOUT_MS),
    });
    if (!resp.ok) {
      const errText = await resp.text().catch(() => "");
      console.warn(`[tournament-prize] GLM API ${resp.status}: ${errText.slice(0, 200)}`);
      return { error: `AI 服务返回 HTTP ${resp.status}，请稍后重试` };
    }
    const data = await resp.json();
    const content: string = data?.choices?.[0]?.message?.content ?? "";
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      const m = content.match(/\{[\s\S]*\}/);
      if (!m) return { error: "AI 返回内容不是合法 JSON，请重试" };
      try {
        parsed = JSON.parse(m[0]);
      } catch {
        return { error: "AI 返回内容不是合法 JSON，请重试" };
      }
    }
    const rule = parsePrizeRule(parsed, n, comp.prizeTotal);
    if ("error" in rule) return rule;
    const newRows = applyRuleToRows(rule, snap.columns, snap.rows);
    if ("error" in newRows) return newRows;
    const total = roundAmount(newRows.rows.reduce((s, r) => s + rowTotal(r), 0));
    if (comp.prizeTotal > 0 && total > comp.prizeTotal) {
      return {
        error: `AI 分配总额 ¥${total} 超过比赛总奖金 ¥${comp.prizeTotal}，已拒绝写入——请检查分配方案原文是否与总奖金一致`,
      };
    }
    return {
      snap: { columns: snap.columns, rows: sortRows(newRows.rows) },
      // 留档在模型原话前加一行服务端实际采用的奖池（模型对奖池归属常判错，
      // 以服务端校正后的数字为准，避免留档误导）
      note: (
        `【服务端实际采用】名次奖池 ¥${rule.rankPool ?? 0} · 完赛奖池 ` +
        ("share" in rule.finish ? `¥${rule.finish.share} 平分` : `每人 ¥${rule.finish.amount}`) +
        ` · 合计 ¥${total}\n【AI 解读】` +
        String((parsed as Record<string, unknown>).note ?? "")
      ).slice(0, 1000),
      total,
    };
  } catch (err) {
    const isTimeout = err instanceof Error && err.name === "TimeoutError";
    console.warn(`[tournament-prize] ${isTimeout ? "超时" : "调用异常"}:`, err instanceof Error ? err.message : err);
    return { error: isTimeout ? "AI 响应超时，请重试" : "AI 调用异常，请稍后重试" };
  }
}

/** 解析模型输出为 PrizeRule；逐项校验，非法即拒 */
function parsePrizeRule(input: unknown, n: number, prizeTotal: number): PrizeRule | { error: string } {
  const o = (input ?? {}) as Record<string, unknown>;
  if (!Array.isArray(o.rank)) return { error: "AI 返回的 rank 规则缺失或格式错误" };
  // 先读完赛规则，再用「总奖金 − 完赛奖池」校正名次奖池（2026-11-30 实测：glm-4-flash 三轮
  // 都把 rankPool 填成总奖金 900 而非名次奖池 400——模型的奖池归属判断不可靠，
  // 总奖金是后台填的确定值，减法比信模型稳）
  const f = (o.finish ?? {}) as Record<string, unknown>;
  const hasShare = typeof f.share === "number";
  const fVal = hasShare ? Number(f.share) : Number(f.amount ?? 0);
  if (!Number.isFinite(fVal) || fVal < 0 || fVal > PRIZE_MAX_AMOUNT) return { error: "AI 完赛奖励规则非法" };
  const finishPool = hasShare ? fVal : fVal * n;
  const rawPool = o.rankPool;
  let rankPool = rawPool === null || rawPool === undefined ? null : Number(rawPool);
  if (rankPool !== null && (!Number.isFinite(rankPool) || rankPool < 0 || rankPool > PRIZE_MAX_AMOUNT)) {
    return { error: "AI 返回的名次奖池金额非法" };
  }
  // 有比例段时：名次奖池必须能和完赛奖池拼成总奖金；拼不上就按总奖金减法校正
  const hasPct = (o.rank as unknown[]).some((seg) => typeof (seg as Record<string, unknown>)?.pct === "number");
  if (hasPct) {
    const bySub = prizeTotal - finishPool;
    if (rankPool === null || Math.abs(rankPool + finishPool - prizeTotal) > 0.5) {
      if (bySub >= 0) rankPool = roundAmount(bySub);
    }
  }
  const rank: PrizeRule["rank"] = [];
  let lastTo = 0;
  const segs = (o.rank as unknown[]).slice().sort((a, b) => {
    const x = a as Record<string, number>;
    const y = b as Record<string, number>;
    return Number(x.from) - Number(y.from);
  });
  for (const seg of segs) {
    const s = (seg ?? {}) as Record<string, unknown>;
    const from = Number(s.from);
    const to = Number(s.to);
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from) {
      return { error: `AI 名次段非法：${from}-${to}` };
    }
    if (from <= lastTo) return { error: `AI 名次段重叠：${from}-${to}` };
    lastTo = to;
    if (typeof s.pct === "number") {
      if (rankPool === null) return { error: `AI 名次段 ${from}-${to} 给了比例但没有名次奖池` };
      if (!Number.isFinite(s.pct) || s.pct < 0 || s.pct > 1) return { error: `AI 名次段 ${from}-${to} 比例非法` };
      rank.push({ from, to, amount: roundAmount(rankPool * s.pct) });
    } else {
      const amount = Number(s.amount);
      if (!Number.isFinite(amount) || amount < 0 || amount > PRIZE_MAX_AMOUNT) {
        return { error: `AI 名次段 ${from}-${to} 金额非法` };
      }
      rank.push({ from, to, amount: roundAmount(amount) });
    }
  }
  // 比例段之和不得超过 1（防模型把「每人 6%」误读成「整段 6% 合计」之外的多算）
  if (rankPool !== null && segs.length) {
    let pctSum = 0;
    for (const seg of segs) {
      const p = (seg as Record<string, unknown>).pct;
      if (typeof p === "number") pctSum += p * (Number((seg as Record<string, number>).to) - Number((seg as Record<string, number>).from) + 1);
    }
    if (pctSum > 1.0001) {
      return { error: `AI 名次段比例合计 ${(pctSum * 100).toFixed(0)}% 超过 100%，已拒绝` };
    }
  }
  return {
    rank,
    finish: hasShare ? { share: fVal } : { amount: roundAmount(fVal) },
    rankPool,
  };
}

/** 按规则复算每人金额（只改 rank/finish 两列，自定义列不动；名次超出段范围的人为 0） */
function applyRuleToRows(
  rule: PrizeRule,
  columns: PrizeColumn[],
  rows: PrizeRow[]
): { rows: PrizeRow[] } | { error: string } {
  const hasRank = columns.some((c) => c.key === PRIZE_COL_RANK);
  const hasFinish = columns.some((c) => c.key === PRIZE_COL_FINISH);
  const n = rows.length;
  const finishPer = "share" in rule.finish ? Math.floor((rule.finish.share / n) * 100) / 100 : rule.finish.amount;
  return {
    rows: rows.map((r) => {
      const seg = rule.rank.find((s) => r.rank >= s.from && r.rank <= s.to);
      const amounts = { ...r.amounts };
      if (hasRank) amounts[PRIZE_COL_RANK] = seg ? seg.amount : 0;
      if (hasFinish) amounts[PRIZE_COL_FINISH] = finishPer;
      return { ...r, amounts };
    }),
  };
}

// ---------- 前台展示（张老师 2026-11-30 追加） ----------

/** 某人在某场比赛「已发放」的奖金总额（未发放/无记录 → 0）。前台详情页「获得奖金」用 */
export async function getPaidPrizeFor(compId: number, uid: number): Promise<number> {
  const row = await prisma.tournamentPrize.findUnique({ where: { tournamentId: BigInt(compId) } });
  if (!row) return 0;
  return paidAmountOf(row.columns, row.rows, uid);
}

function paidAmountOf(columnsRaw: unknown, rowsRaw: unknown, uid: number): number {
  const columns = normalizeColumns(columnsRaw);
  if (!columns) return 0;
  const rows = normalizeRows(rowsRaw, columns);
  const mine = rows?.find((r) => r.uid === uid);
  return mine && mine.paid ? rowTotal(mine) : 0;
}
// 「累计奖金」（列表页）与缓存失效统一在 lib/tournament.ts（getTourPaidPrizeTotal /
// revalidateTourPrizeCache）——那边已 import 本模块的依赖，反向 import 会循环依赖。
