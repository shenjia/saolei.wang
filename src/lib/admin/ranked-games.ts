// 后台「按 UID 查询最近对局」聚合层（2026-12-04 张老师定：排行模式练习无论胜负
// 都要落盘备查，后台练习数据页支持按 UID 查询最近对局并可回看）。
//
// 数据源＝各权威进程的落盘快照（server.mjs POST /games 列 meta、POST /snapshot 取全量）：
//   · 胜局 <store>/<gameId>.json（30 天，兼任上传凭证）
//   · 败局 <store>/loss/<YYYY-MM-DD>/<gameId>.json（7 天轮转，仅备查）
// 对局落在哪台权威进程由 gameId 前缀决定（北京 a/b 无地域前缀、hz/cd/gz/xa 带前缀），
// 列表须**问遍所有节点再合并**；单局回看则按 gameId 前缀定向到所在节点。
// 节点清单与 api/admin/authority-status 同源（同 env 约定），这里抽成共享函数。
//
// 2026-12-07 张老师定「非排行练习模式也要存录像备查；后台标注每次练习是否排行模式」：
// 本模块的 listAllGames 把两类来源合并成统一行（mode 字段区分）——
//   · ranked ＝ 排行局：权威进程快照（服务端权威，胜 30 天 / 败 7 天）
//   · practice＝ 非排行练习局：客户端自报 EVF 落盘（lib/practice-rep，7 天），
//              带 check 校验结果——界面必须标「练习·客户端自报」，校验不过标红。

import { buildRankedEvf } from "@/lib/evfwrite";
import { listPracticeRep, type PracticeRepMeta } from "@/lib/practice-rep";
import { authorityAuthHeaders, authorityBaseFor } from "@/core/src/lib/authority-endpoint";

export interface AuthorityNode {
  name: string;
  base: string;
  /** 该实例的 Bearer token env 名（与 authority-endpoint.ts 同一套密钥） */
  tokenEnv?: string;
}

/** 权威进程节点清单（与 api/admin/authority-status targets() 同口径）。
 *  单实例 override（AUTHORITY_INTERNAL_URL，本地开发）优先级最高，只列一条。 */
export function authorityNodes(): AuthorityNode[] {
  const override = process.env.AUTHORITY_INTERNAL_URL;
  if (override) return [{ name: "北京", base: override.replace(/\/$/, "") }];
  const urlA = process.env.AUTHORITY_URL_A?.replace(/\/$/, "");
  const urlB = process.env.AUTHORITY_URL_B?.replace(/\/$/, "");
  const a = process.env.AUTHORITY_PORT_A || "3104";
  const b = process.env.AUTHORITY_PORT_B || "3105";
  const list: AuthorityNode[] = [
    { name: "北京1", base: urlA || `http://127.0.0.1:${a}`, tokenEnv: "AUTHORITY_HTTP_TOKEN" },
    { name: "北京2", base: urlB || `http://127.0.0.1:${b}`, tokenEnv: "AUTHORITY_HTTP_TOKEN" },
  ];
  if (process.env.AUTHORITY_HZ_URL) list.push({ name: "杭州", base: process.env.AUTHORITY_HZ_URL.replace(/\/$/, ""), tokenEnv: "AUTHORITY_HZ_TOKEN" });
  if (process.env.AUTHORITY_CD_URL) list.push({ name: "成都", base: process.env.AUTHORITY_CD_URL.replace(/\/$/, ""), tokenEnv: "AUTHORITY_CD_TOKEN" });
  if (process.env.AUTHORITY_GZ_URL) list.push({ name: "广州", base: process.env.AUTHORITY_GZ_URL.replace(/\/$/, ""), tokenEnv: "AUTHORITY_GZ_TOKEN" });
  if (process.env.AUTHORITY_XA_URL) list.push({ name: "xa", base: process.env.AUTHORITY_XA_URL.replace(/\/$/, ""), tokenEnv: "AUTHORITY_XA_TOKEN" });
  return list;
}

function nodeHeaders(n: AuthorityNode): Record<string, string> {
  const token = n.tokenEnv ? process.env[n.tokenEnv] : undefined;
  return token ? { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } : { "Content-Type": "application/json" };
}

/** 单条对局 meta（server.mjs /games 返回项） */
export interface RankedGameItem {
  gameId: string;
  won: boolean;
  level: string;
  width: number;
  height: number;
  mines: number;
  nf: boolean;
  bbbv: number;
  /** 已完成 3BV（null＝旧快照无 state，显示 —） */
  solvedBv: number | null;
  scoreMs: number;
  finishedAt: number;
  /** 踩中的格索引（败局；-1=非踩雷或未知） */
  hit: number;
}

export interface RankedGamesResult {
  /** 按 finishedAt 新→旧 */
  items: RankedGameItem[];
  /** 各节点可达性（不可达的节点在页面提示，避免把「节点挂了」误读成「没对局」） */
  nodes: { name: string; ok: boolean }[];
  /** 按 gameId 前缀去重前的总条数（多节点理论上不重复，gameId 含槽位前缀） */
  total: number;
}

/** 按 uid 列最近对局：问遍所有节点 /games，合并后按时间倒序截断。
 *  单节点失败不中断（标记 ok=false），其余节点照常返回。 */
export async function listRankedGames(uid: number, limit = 50): Promise<RankedGamesResult> {
  const per = Math.min(200, Math.max(1, limit));
  const nodes = authorityNodes();
  const results = await Promise.all(
    nodes.map(async (n) => {
      try {
        const res = await fetch(`${n.base}/games`, {
          method: "POST",
          headers: nodeHeaders(n),
          body: JSON.stringify({ uid, limit: per }),
          cache: "no-store",
          signal: AbortSignal.timeout(4000),
        });
        if (!res.ok) return { name: n.name, ok: false, items: [] as RankedGameItem[] };
        const j = (await res.json()) as { items?: RankedGameItem[] };
        return { name: n.name, ok: true, items: Array.isArray(j.items) ? j.items : [] };
      } catch {
        return { name: n.name, ok: false, items: [] as RankedGameItem[] };
      }
    }),
  );
  const seen = new Set<string>();
  const items: RankedGameItem[] = [];
  for (const it of results.flatMap((r) => r.items)) {
    if (seen.has(it.gameId)) continue;
    seen.add(it.gameId);
    items.push(it);
  }
  items.sort((a, b) => b.finishedAt - a.finishedAt);
  return {
    items: items.slice(0, limit),
    nodes: results.map((r) => ({ name: r.name, ok: r.ok })),
    total: items.length,
  };
}

/** 权威快照原样类型（server.mjs exportGame 输出） */
export interface AuthoritySnapshot {
  gameId: string;
  width: number;
  height: number;
  mines: number;
  level: string;
  nf: boolean;
  questionMarks: boolean;
  board: number[];
  state: number[];
  bbbv: number;
  scoreCsec: number;
  scoreMs: number;
  startedAt: number;
  overAt: number;
  won: boolean;
  hit: number;
  events: { mouse: number; x: number; y: number; sec: number; hun: number; ms?: number; seq?: number }[];
}

/** 按 gameId 取单局全量快照（后台回看数据源）。
 *  两级查找：①按 gameId 前缀定向（authorityBaseFor，与上传 /finalize 同路由）；
 *  ②定向取不到（该 region 的 URL 未配 / 节点不可达 / 对局不在那台）则**回退广播**
 *  全部节点——/games 列表是问遍所有节点得到的，快照可能落在「前缀指向之外」的节点
 *  （实证：本机默认 3104 上存有 xa- 前缀的历史局，AUTHORITY_XA_URL 未配时定向为空 →
 *  「列得出、看不了」）。广播安全：每个节点只回自己持有且 uid 匹配的快照，否则 403。 */
export async function fetchAuthoritySnapshot(uid: number, gameId: string): Promise<AuthoritySnapshot | null> {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(gameId) || gameId.length < 8 || gameId.length > 80) return null;
  const direct = authorityBaseFor(gameId);
  const tryFetch = async (base: string, headers: Record<string, string>): Promise<AuthoritySnapshot | null> => {
    try {
      const res = await fetch(`${base}/snapshot`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ uid, gameId }),
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return null;
      const g = (await res.json()) as Partial<AuthoritySnapshot> & { incremental?: boolean };
      if (!g || g.incremental === true) return null;
      if (!Number.isInteger(g.width) || !Number.isInteger(g.height) || !Array.isArray(g.board) || !Array.isArray(g.events)) return null;
      return g as AuthoritySnapshot;
    } catch {
      return null;
    }
  };
  if (direct) {
    const hit = await tryFetch(direct, authorityAuthHeaders(gameId));
    if (hit) return hit;
  }
  /* 回退广播：逐节点（含定向失败的那台——其 token 可能不同） */
  for (const n of authorityNodes()) {
    const token = n.tokenEnv ? process.env[n.tokenEnv] : undefined;
    const hit = await tryFetch(n.base, token ? { Authorization: `Bearer ${token}` } : {});
    if (hit) return hit;
  }
  return null;
}

/** 快照 → EVF 字节（后台回看用）。与旁观页 snapshotToEvf 同口径：won 恒按未完成局
 *  导出（观看用途，绝不入 video 表/参与排行），真实胜负只走页面展示。
 *  ⚠️ 与 live-rep.ts 的 snapshotToEvf 是同一逻辑的两份副本——live-rep 的是模块私有
 *  函数未导出；若后续导出可合并。 */
export function snapshotToAdminEvf(g: AuthoritySnapshot, playerLabel: string): Uint8Array {
  return buildRankedEvf({
    width: g.width,
    height: g.height,
    mines: g.mines,
    board: Uint8Array.from(g.board),
    questionMarks: g.questionMarks,
    nf: g.nf,
    bbbv: g.bbbv,
    scoreCsec: g.scoreCsec,
    scoreMs: g.scoreMs,
    won: false,
    events: g.events.map(({ seq: _seq, ...rest }) => rest),
    player: playerLabel,
    startedAtMs: g.startedAt && g.startedAt > 0 ? g.startedAt : undefined,
    endedAtMs: g.overAt && g.overAt > 0 ? g.overAt : undefined,
  });
}

/* ---- 统一对局行（2026-12-07）：排行局 + 非排行练习局合并 ---- */
export type AdminGameMode = "ranked" | "practice";

export interface AdminGameRow {
  mode: AdminGameMode;
  gameId: string;
  won: boolean;
  level: string;
  nf: boolean;
  bbbv: number;
  /** 已完成 3BV；null＝无法得知（旧权威快照无 state） */
  solvedBv: number | null;
  scoreMs: number;
  /** 局终时刻（毫秒） */
  finishedAt: number;
  /** 仅 practice：服务端重放校验结果（ranked 恒 null——权威进程的数据本身就是权威） */
  check: PracticeRepMeta["check"] | null;
}

export interface AdminGamesResult {
  /** 按 finishedAt 新→旧 */
  items: AdminGameRow[];
  nodes: { name: string; ok: boolean }[];
  /** 排行局条数 / 练习局条数（截断前的全量计数，供页面说明） */
  rankedCount: number;
  practiceCount: number;
  /** 练习局 meta 读不出/损坏的条数（>0 提示存储异常） */
  practiceErrors: number;
}

/** 按 uid 列最近对局（两类来源合并）。limit 作用于合并后的结果。
 *  排行局：问遍所有权威节点 /games（单节点失败不中断）；练习局：读本机落盘目录
 *  （data/practice-rep——只有网站机有，非本机无数据属正常，不报错）。 */
export async function listAllGames(uid: number, limit = 50): Promise<AdminGamesResult> {
  const [ranked, practice] = await Promise.all([
    listRankedGames(uid, limit),
    Promise.resolve().then(() => listPracticeRep(uid, limit)),
  ]);
  const rows: AdminGameRow[] = [
    ...ranked.items.map((g): AdminGameRow => ({
      mode: "ranked", gameId: g.gameId, won: g.won, level: g.level, nf: g.nf,
      bbbv: g.bbbv, solvedBv: g.solvedBv, scoreMs: g.scoreMs, finishedAt: g.finishedAt, check: null,
    })),
    ...practice.items.map((m): AdminGameRow => ({
      mode: "practice", gameId: m.gameId, won: m.won, level: m.level, nf: m.nf,
      bbbv: m.bbbv, solvedBv: m.solvedBv, scoreMs: m.scoreMs, finishedAt: m.finishedAt, check: m.check,
    })),
  ];
  rows.sort((a, b) => b.finishedAt - a.finishedAt);
  return {
    items: rows.slice(0, limit),
    nodes: ranked.nodes,
    rankedCount: ranked.total,
    practiceCount: practice.items.length,
    practiceErrors: practice.errors,
  };
}
