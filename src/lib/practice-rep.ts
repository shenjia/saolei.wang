// 非排行练习局录像落盘备查（2026-12-07 张老师定：非排行练习模式也要存录像备查）。
//
// 背景：排行局由权威进程落盘（server.mjs，胜局 30 天 / 败局 7 天），但**非排行的在线
// 练习局不经权威进程**——盘面与事件流只存在于浏览器。张老师 12-07 三定：
//   ① 接受「客户端自报」：录像由客户端生成 EVF 上传，服务端**重放校验**后落盘，
//      校验不过的照样存但在后台标红（与现有 practice 计数同一信任模型）；
//   ② 只存**登录用户**的局（游客无法按 UID 追到人，按 IP 归档区分不了人）；
//   ③ 保留 **7 天**，按北京时间分天桶、整目录轮转。
//
// ⚠️ 信任边界：本目录的数据**全部来自客户端**——EVF 头的盘面/3BV/用时都是客户端
// 写的，服务端只能校验「事件流与盘面是否自洽」，不能证明盘面本身没被伪造
//（比如客户端可以上报一个自己造的雷区）。所以：
//     · 这些录像**绝不**进 video 表、绝不参与排行/统计；
//     · 只供管理员在后台按 UID 回看，界面明确标「练习·客户端自报」；
//     · 校验结果随行展示，供人工判断，不是自动处置依据。
//
// 存储布局（data/practice-rep/，已随 /data/ gitignore + CI rsync protect）：
//   <YYYY-MM-DD>/<uid>/<gameId>.evf      录像字节（EVF）
//   <YYYY-MM-DD>/<uid>/<gameId>.json     meta + 校验结果（与 .evf 同生同灭）
// 天桶按**局终时刻**（客户端 endedAtMs）分；gameId 由服务端生成（uuid），
// 客户端上报的标识只作参考不作键——防碰撞/防覆盖他人。
// 清理：按目录名日期整目录删（与权威进程 loss 桶同口径），模块内惰性触发
//（每次写入时最多一轮/小时）+ 每日运维可手动调 cleanupPracticeRep()。

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { PRACTICE_REP_SOFTWARE } from "./config";
import { parseEvf } from "./evf";
import { judgeVideoOutcome } from "./videowin";
import { replayCounts } from "./replay-core";
import { exportedEventLines, exportedNorm } from "./evf-export-guard";

const ROOT = path.join(process.cwd(), "data", "practice-rep");
export const PRACTICE_REP_RETENTION_DAYS = 7;
/** 单局事件数上限（与权威进程 MAX_EVENTS_PER_GAME 同量级；超出视为畸形拒绝） */
const MAX_EVENTS = 100_000;
/** EVF 字节上限：高级局长局含轨迹实测 p90≈230KB，留 10 倍余量 */
export const PRACTICE_REP_MAX_BYTES = 4 * 1024 * 1024;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const beijingDayStr = (ms: number) => new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 10);

/** 路径安全：uid 正整数、gameId 仅小写字母数字与连字符（服务端生成，硬校验防穿越） */
const isSafeGameId = (id: unknown): id is string =>
  typeof id === "string" && id.length >= 8 && id.length <= 80 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(id);

function atomicWrite(file: string, data: string | Uint8Array) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, file);
}

/* ---- 校验结果 ---- */
export interface PracticeRepCheck {
  /** ok＝全部校验通过；false＝至少一项不符（后台标红，仍落盘） */
  ok: boolean;
  /** 不符项说明（ok=true 时空数组） */
  issues: string[];
  /** 重放判定的终局（客户端声明的 won 与之不符即 issue） */
  outcome: "win" | "loss" | "incomplete";
  /** 重放得到的已完成 3BV */
  solvedBv: number;
  /** EVF 头声明的全盘 3BV（客户端写） */
  bbbv: number;
  /** EVF 头成绩毫秒 */
  scoreMs: number;
  /** 事件流末端毫秒（flop 显示口径；与 scoreMs 差 >50ms 即 issue） */
  tailMs: number;
  /** 重放计数：左/右/双击 */
  clicks: number;
  flags: number;
  events: number;
  /** EVF 头信息（客户端写）：盘面尺寸/雷数/NF/软件名 */
  header: { width: number; height: number; mines: number; nf: boolean; software: string };
}

/** 练习局录像专属软件名：定义在 config.ts（零依赖、前后端共享），此处 re-export
 *  仅为服务端调用方 import 便利。语义见 config.ts */
export { PRACTICE_REP_SOFTWARE };

/**
 * 服务端重放校验：EVF → rawvf → judgeVideoOutcome（胜负）+ replayCounts（计数）。
 * 与上传校验同一套站内解析/判定代码，不另造轮子。
 * 校验项（任一不符记 issue）：
 *   ① 事件数 >0（空流＝incomplete）
 *   ② 客户端声明 won 与重放终局一致（declaredWon 缺省＝不比对——/api/watch/upload
 *      客户端上传不声明胜负，重放判定即权威结果，2026-12-12）
 *   ③ 用时：EVF 头 rtime 与事件流末端差 ≤50ms（flop 显示口径）
 *   ④ 胜局时重放已完成 3BV = 全盘 3BV（全盘 3BV 本身是客户端写的，重放无法独立验证）
 * 返回 null＝EVF 解析失败/畸形（调用方拒绝落盘并计 400）。
 */
export function checkPracticeEvf(buf: Uint8Array, declaredWon?: boolean): PracticeRepCheck | null {
  let v: ReturnType<typeof parseEvf>;
  try {
    v = parseEvf(buf);
  } catch {
    return null;
  }
  if (!Number.isInteger(v.width) || !Number.isInteger(v.height)
    || v.width < 1 || v.width > 40 || v.height < 1 || v.height > 40
    || !Array.isArray(v.events) || v.events.length > MAX_EVENTS
    || typeof v.board !== "string" || v.board.length !== v.width * v.height) return null;

  /* 与 evf-export-guard 同一套转换（导出复用，勿另写）：EvfEvent → NormEvent / RawVF 事件行 */
  let evLines: string[];
  let evs: ReturnType<typeof exportedNorm>;
  try {
    evLines = exportedEventLines(v.events);
    evs = exportedNorm(v.events);
  } catch {
    return null; // 含不可重放事件码＝畸形
  }
  const mines: number[] = [];
  for (const ch of v.board) mines.push(ch === "*" ? 1 : 0);
  const outcome = judgeVideoOutcome({
    width: v.width, height: v.height, board: v.board, events: evLines, marks: v.useQuestion,
  });
  const cnt = replayCounts(
    { width: v.width, height: v.height, mines: v.mines, board: mines },
    evs,
    { marks: v.useQuestion, noflag: v.nf },
  );

  const tailMs = v.events.length ? Math.round(v.events[v.events.length - 1].time * 1000) : 0;
  const issues: string[] = [];
  if (!evLines.length) issues.push("无点击事件");
  if (declaredWon !== undefined) {
    const expected = declaredWon ? "win" : "loss";
    if (outcome !== expected) {
      const name = (o: string) => (o === "win" ? "胜局" : o === "loss" ? "败局" : "未完成");
      issues.push(`声明${name(expected)}，重放判定为${name(outcome)}`);
    }
  }
  if (Math.abs(v.rtimeMs - tailMs) > 50) issues.push(`用时不符（头 ${v.rtimeMs}ms / 流末 ${tailMs}ms）`);
  if (outcome === "win" && cnt.solvedBv !== v.bbbv) issues.push(`胜局已完成 3BV ${cnt.solvedBv} ≠ 全盘 ${v.bbbv}`);
  if (outcome !== "incomplete" && v.mines !== mines.reduce((a, b) => a + b, 0)) {
    issues.push(`雷数不符（头 ${v.mines} / 盘面 ${mines.reduce((a, b) => a + b, 0)}）`);
  }

  return {
    ok: issues.length === 0,
    issues,
    outcome,
    solvedBv: cnt.solvedBv,
    bbbv: v.bbbv,
    scoreMs: v.rtimeMs,
    tailMs,
    clicks: cnt.clLeft + cnt.clRight + cnt.clDouble,
    flags: cnt.flags,
    events: evLines.length,
    header: { width: v.width, height: v.height, mines: v.mines, nf: v.nf, software: v.software },
  };
}

/* ---- 落盘 ---- */
export interface PracticeRepMeta {
  uid: number;
  gameId: string;
  level: string;
  width: number;
  height: number;
  mines: number;
  nf: boolean;
  won: boolean;
  bbbv: number;
  solvedBv: number;
  scoreMs: number;
  finishedAt: number;
  check: PracticeRepCheck;
  ip: string;
}

function dayDir(day: string) { return path.join(ROOT, day); }
function uidDir(day: string, uid: number) { return path.join(ROOT, day, String(uid)); }

/**
 * 落盘一局：返回 {gameId, day}；异常向上抛由路由计 500。
 * 同一 uid 同一天内按 finishedAt 去重窗口见路由（防 beacon 重发）。
 */
export function savePracticeRep(meta: Omit<PracticeRepMeta, "gameId">, evf: Uint8Array): { gameId: string; day: string } {
  const day = beijingDayStr(meta.finishedAt);
  if (!DAY_RE.test(day)) throw new Error("bad day");
  const gameId = `p-${randomUUID()}`;
  const dir = uidDir(day, meta.uid);
  atomicWrite(path.join(dir, `${gameId}.evf`), evf);
  atomicWrite(path.join(dir, `${gameId}.json`), JSON.stringify({ ...meta, gameId }));
  maybeCleanup();
  return { gameId, day };
}

/* ---- 读取 ---- */
function readMetaFile(file: string): PracticeRepMeta | null {
  try {
    const m = JSON.parse(readFileSync(file, "utf8")) as PracticeRepMeta;
    if (!m || typeof m.uid !== "number" || !isSafeGameId(m.gameId) || !m.check) return null;
    return m;
  } catch {
    return null;
  }
}

/** 按 uid 列最近 N 盘（新→旧），跨天桶倒序扫；limit 截断 */
export function listPracticeRep(uid: number, limit = 50): { items: PracticeRepMeta[]; errors: number } {
  const out: PracticeRepMeta[] = [];
  let errors = 0;
  let days: string[] = [];
  try {
    days = readdirSync(ROOT).filter((d) => DAY_RE.test(d)).sort().reverse();
  } catch {
    return { items: [], errors: 0 };
  }
  for (const day of days) {
    let names: string[] = [];
    try {
      names = readdirSync(uidDir(day, uid)).filter((n) => n.endsWith(".json"));
    } catch {
      continue; // 该天该 uid 无目录
    }
    const withTime: { m: PracticeRepMeta; at: number }[] = [];
    for (const n of names) {
      const m = readMetaFile(path.join(uidDir(day, uid), n));
      if (!m) { errors++; continue; }
      withTime.push({ m, at: m.finishedAt });
    }
    withTime.sort((a, b) => b.at - a.at);
    for (const w of withTime) {
      out.push(w.m);
      if (out.length >= limit) return { items: out, errors };
    }
  }
  return { items: out, errors };
}

/** 取单局录像字节（回看用）。按 gameId 的天桶定位：meta 里没有天桶名，倒序扫各天桶 */
export function readPracticeRepEvf(uid: number, gameId: string): { evf: Uint8Array; meta: PracticeRepMeta } | null {
  if (!isSafeGameId(gameId)) return null;
  let days: string[] = [];
  try {
    days = readdirSync(ROOT).filter((d) => DAY_RE.test(d)).sort().reverse();
  } catch {
    return null;
  }
  for (const day of days) {
    const metaFile = path.join(uidDir(day, uid), `${gameId}.json`);
    if (!existsSync(metaFile)) continue;
    const meta = readMetaFile(metaFile);
    if (!meta) return null;
    try {
      return { evf: new Uint8Array(readFileSync(path.join(uidDir(day, uid), `${gameId}.evf`))), meta };
    } catch {
      return null;
    }
  }
  return null;
}

/* ---- 清理 ---- */
let lastCleanup = 0;
/** 惰性清理：写入路径上最多每小时一轮，整目录删过期天桶 */
function maybeCleanup() {
  const now = Date.now();
  if (now - lastCleanup < 3600 * 1000) return;
  lastCleanup = now;
  cleanupPracticeRep();
}

export function cleanupPracticeRep(): { removed: string[] } {
  const removed: string[] = [];
  let days: string[] = [];
  try {
    days = readdirSync(ROOT);
  } catch {
    return { removed };
  }
  const cutoff = beijingDayStr(Date.now() - PRACTICE_REP_RETENTION_DAYS * 86400000);
  for (const day of days) {
    if (!DAY_RE.test(day) || day >= cutoff) continue;
    try {
      rmSync(dayDir(day), { recursive: true, force: true });
      removed.push(day);
    } catch { /* 下轮再试 */ }
  }
  return { removed };
}

/** 存量概览（后台展示用）：各天桶的盘数/字节数 */
export function practiceRepStats(): { days: { day: string; games: number; bytes: number }[]; totalGames: number; totalBytes: number } {
  const days: { day: string; games: number; bytes: number }[] = [];
  let totalGames = 0, totalBytes = 0;
  let names: string[] = [];
  try {
    names = readdirSync(ROOT).filter((d) => DAY_RE.test(d)).sort().reverse();
  } catch {
    return { days, totalGames, totalBytes };
  }
  for (const day of names) {
    let games = 0, bytes = 0;
    try {
      for (const uid of readdirSync(dayDir(day))) {
        for (const f of readdirSync(path.join(dayDir(day), uid))) {
          if (!f.endsWith(".evf")) continue;
          games++;
          try { bytes += statSync(path.join(dayDir(day), uid, f)).size; } catch { /* 并发删除 */ }
        }
      }
    } catch { /* 并发清理 */ }
    days.push({ day, games, bytes });
    totalGames += games;
    totalBytes += bytes;
  }
  return { days, totalGames, totalBytes };
}
