// RawVF 中间表示与 Parser::format / renderBoard 的忠实移植
// 旧版管线：C 解析器把 mvf/avf 转成 RawVF 文本行 → PHP Parser::format 提取结构化字段
// 新版保持同样的两段式，便于与旧版 C 程序输出逐行 diff 校验

import { replayCounts, type NormEvent } from "./replay-core";

export interface ParsedVideo {
  level: string; // beg / int / exp（custom 会在上传校验时被拒）
  player: string; // 玩家签名（已从 gb2312 解码为 utf-8）
  program: string; // Clone / Arbiter
  version: string;
  mode: string; // classic / density / UPK / cheat
  width: number;
  height: number;
  mines: number;
  timeMs: number; // real_time（毫秒）＝胜局事件毫秒（2026-12-22 张老师定；败局/回放异常回退头部 Time）
  /** 胜局事件毫秒原值（winIdx 对应事件；败局/回放异常＝null）——扫描/重算工具需要
   *  显式区分「胜局毫秒」与「头部 Time 兜底」，不能吃 timeMs 的合并结果 */
  winMs: number | null;
  bbbv: number | null; // 3BV（pre-0.97 录像没有该信息时为 null）
  solved3bv: number | null;
  noflag: boolean;
  /** 问号开关（AVF 头 QuestionMarks / MVF 头 Marks 行；回放引擎 toggleLabel 旗→问号分支依赖） */
  marks: boolean;
  board: string; // renderBoard 后的整盘字符串：'*' 或数字字符
  /** 比赛标识（2026-11-14 张老师需求）：evf race_identifier / rmv 玩家信息第 4 段
   *  token（ms-toollib 判例即 race_identifier）；格式无此字段/为空时＝空串 */
  race: string;
  events: string[]; // RawVF 事件行（调试用，不入库）
}

/** Parser::renderBoard —— 把 '* / 0' 棋盘渲染为 '* / 数字'（统计八邻域雷数）
 *  历史注记：旧 PHP 站此处有负偏移回绕 bug（"$row[-1]" 取到行尾），导致最左列
 *  数字把同行最右格误算为邻居。移植初期为与旧库逐格一致曾复刻该怪癖；
 *  2026-10-13 张老师对照 Arbiter 实局确认数字错误，移除回绕修正为真实雷数，
 *  历史 board 串已由 scripts/sync/fix-board-numbers.py 按同逻辑无损重算。 */
export function renderBoard(board: string[]): string {
  const rows = board.map((r) => r.split(""));
  const Y = rows.length;
  const X = rows[0].length;
  const at = (y: number, x: number): string | undefined => {
    const row = rows[y];
    if (row === undefined) return undefined;
    if (x < 0 || x >= X) return undefined;
    return row[x];
  };
  for (let y = 0; y < Y; y++) {
    for (let x = 0; x < X; x++) {
      if (rows[y][x] === "*") continue;
      let count = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dy && !dx) continue;
          if (at(y + dy, x + dx) === "*") count++;
        }
      }
      rows[y][x] = String(count);
    }
  }
  return rows.map((r) => r.join("")).join("");
}

/**
 * 上传最低软件版本检查（2026-10-24 张老师定稿）：
 *   Minesweeper Arbiter 0.52.3（avf）、元扫雷 3.3.4（evf）——低于版本生成的录像上传阶段拦截。
 * 口径说明：
 *   · avf 头部的版本字节只到主次版本（0.49/0.50/0.51/0.52，库内四档分布实证），
 *     补丁号（0.52.x 内的 .3）不在文件里——0.52 系列全放行，0.51 及以下拦。
 *   · evf 的 Software 字段自报「元X.Y.Z」（转换器已拆为 Program=元扫雷 + Version=X.Y.Z
 *     软件版本，2026-10-30），带完整补丁号，精确比较；3.4.0beta(mac) 起新版自报
 *     「元 3.4.0beta(mac)」（2026-12-13），转换器剥平台括号段、Version 带 beta 后缀，
 *     版本闸取数字前缀比较（同 Vienna 口径）。
 *   · Viennasweeper（2026-11-07 恢复 RMV 上传）：只接受 4.0.0 及以上版本生成的录像
 *     （库内存量 259 条 3.x 为历史数据不受追溯，版本闸只作用新上传）；
 *     RMV 版本串经 rmv.ts 归一为 Release 号（3.0H / 3.0.2H / 4.0.0b2），
 *     取数字前缀比较——「4.0.0b2」的数字前缀是 4.0.0，达标放行。
 *   · 其他软件（Clone/mvf 已有 "<=0.96" 检查）不在此规则内，返回 null 放行。
 * 返回 null = 通过；返回字符串 = 面向用户的拒绝原因。
 */
export function checkProgramVersion(program: string, version: string): string | null {
  const verCompare = (a: number[], b: number[]) => {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const d = (a[i] ?? 0) - (b[i] ?? 0);
      if (d) return d;
    }
    return 0;
  };

  const p = program.trim();
  if (/^Arbiter\b/.test(p)) {
    // Arbiter：version 形如 "0.52"（fs 版 "R2" 等非常规串不在此规则内，放行）
    const m = /^(\d+)\.(\d+)$/.exec(version.trim());
    if (m && verCompare([Number(m[1]), Number(m[2])], [0, 52]) < 0) {
      return `Minesweeper Arbiter 版本过低（${version.trim()}），本站接受 0.52.3 及以上版本生成的录像`;
    }
    return null;
  }
  // 元扫雷（2026-10-30 拆分后）：program=「元扫雷」纯软件名，version 参数即软件版本。
  // 只接受 3.3.4 及以上**正式版**（2026-12-14 张老师定：beta 不入站——3.4.0beta(mac)
  // 的 evf 自报「3.4.0beta」，此前按数字前缀比较当 3.4.0 放行，现含 beta 字样一律拒）。
  // 数字前缀比较同 Vienna「4.0.0b2」口径。
  if (p === "元扫雷") {
    const vStr = version.trim();
    const nv = /^(\d+(?:\.\d+)*)/.exec(vStr); // 数字前缀：3.4.0beta→3.4.0、3.3.4→3.3.4
    if (nv && verCompare(nv[1].split(".").map(Number), [3, 3, 4]) < 0) {
      return `元扫雷版本过低（${vStr}），本站接受 3.3.4 及以上版本生成的录像`;
    }
    if (/beta/i.test(vStr)) {
      return `元扫雷 beta 版（${vStr}）不在接受范围，本站接受 3.3.4 及以上正式版生成的录像`;
    }
    return null;
  }
  // Viennasweeper（2026-11-07 恢复 RMV 上传，张老师定 4.0.0 闸）：
  // formatRawvf 已把「Vienna Minesweeper」剥成短名「Vienna」；版本号为 Release 号
  if (p === "Vienna" || p === "Viennasweeper") {
    const vStr = version.trim();
    const nv = /^(\d+(?:\.\d+)*)/.exec(vStr); // 数字前缀：4.0.0b2→4.0.0、3.0H→3.0
    if (!nv) {
      return `无法识别 Viennasweeper 版本（${vStr || "空"}），本站只接受 4.0.0 及以上版本生成的录像`;
    }
    if (verCompare(nv[1].split(".").map(Number), [4, 0, 0]) < 0) {
      return `Viennasweeper 版本过低（${vStr}），本站只接受 4.0.0 及以上版本生成的录像`;
    }
    return null;
  }
  // 软件白名单硬闸（2026-11-07 张老师定）：只接受已知客户端生成的录像。
  // 各格式可达值：avf 自报 Arbiter/Clone、mvf 固定 Minesweeper Clone（归一为 Clone）、
  // rmv 自报 Vienna/Viennasweeper、evf 归一后 元扫雷/Saolei.wang（排名局）。
  // 未知软件名（如「微信小游戏 - 95经典扫雷」这类第三方 EVF 实现，#348840 等 3 盘
  // 由此混入——版本闸对未知软件名 fall-through 放行）一律拒收：格式合规不代表
  // 录制语义（时间戳/坐标口径）可信。
  // 「saolei.wang」前缀放给 ONLINE_PROGRAM_MARKER（saolei.wang Online）——
  // 在线玩录像由路由层专属检查给出精确文案，不在这里被白名单抢先拦成「不支持」
  if (
    !["Arbiter", "Clone", "Vienna", "Viennasweeper", "元扫雷", "Saolei.wang"].includes(p) &&
    !p.startsWith("saolei.wang")
  ) {
    return `暂不支持该客户端（${p || "未知软件"}）生成的录像，本站只接受 Arbiter / Minesweeper Clone / Viennasweeper / 元扫雷 生成的录像`;
  }
  return null;
}

/**
 * Parser::format —— 从 RawVF 文本行提取结构化字段
 * 忠实复刻 PHP 的两个怪癖：
 * 1. 值只取第一个冒号后的第一段（`explode(':')[1]`，含冒号的值会被截断，如 Timestamp）
 * 2. 无值的行（Board: / Events:）记录为「行号+1」，用作 array_slice 的起点
 */
export function formatRawvf(result: string[]): ParsedVideo {
  const formatted: Record<string, string | number> = {};
  result.forEach((line, i) => {
    const parts = line.split(":");
    if (parts.length === 1) return;
    const key = parts[0].toLowerCase();
    formatted[key] = parts[1] === "" ? i + 1 : parts[1].trim();
  });

  const height = Number(formatted.height);
  const boardStart = Number(formatted.board);
  const eventsStart = Number(formatted.events);
  const boardLines = result.slice(boardStart, boardStart + height);
  const events = result.slice(eventsStart);

  const timeStr = String(formatted.time ?? "0");
  const timeMs = Math.floor(parseFloat(timeStr) * 1000);

  const board = renderBoard(boardLines);
  const marks = formatted.questionmarks === "on" || formatted.marks === "on";

  // NF 判定（2026-12-22 张老师定：R 计数=0——按 flop 键态机回放后的有效右键计数，
  // 与回放面板 Right 同源）。旧口径「事件流里按下过右键（存在 rc 行）即 FL」误伤
  // chord/双击中落在已开格上的废右键：右键计数先涨后随双击回落，全程未插旗仍被判 FL
  // （Winston2 2026-12-22 全站核验 1,816 条假 FL，判例 492020）。
  // 回放异常时保守回退旧口径（出现 rc 行即 FL），绝不因判定挂掉解析。
  // 同一次回放顺带定位胜局事件（2026-12-22 张老师定「成绩＝胜局事件毫秒」）：
  // 头部 Time 是录制停止点（Arbiter 胜局后仍录鼠标余波，判例 270417 头 80.30 /
  // 胜局 77.07），timeMs 取胜局事件毫秒；败局/回放异常回退头部 Time。
  let noflag: boolean;
  let winMs: number | null = null;
  try {
    const width = Number(formatted.width);
    const height = Number(formatted.height);
    const mines = new Uint8Array(width * height);
    let mineCount = 0;
    for (let i = 0; i < mines.length; i++) {
      mines[i] = board[i] === "*" ? 1 : 0;
      if (mines[i]) mineCount++;
    }
    const evs: NormEvent[] = [];
    const evMs: number[] = [];
    for (const line of events) {
      const m = /^(-?[\d.]+) (mv|lc|lr|rc|rr|mc|mr|sc|mt) (\d+) (\d+) \((\d+) (\d+)\)/.exec(line);
      if (!m) continue;
      evs.push({ ev: m[2] as NormEvent["ev"], x: +m[3] - 1, y: +m[4] - 1, px: +m[5], py: +m[6] });
      evMs.push(Math.max(0, Math.round(parseFloat(m[1]) * 1000)));
    }
    const counts = replayCounts({ width, height, mines: mineCount, board: mines }, evs, { marks });
    noflag = counts.clRight === 0;
    if (counts.winIdx >= 0 && counts.winIdx < evMs.length) winMs = evMs[counts.winIdx];
  } catch {
    noflag = !events.some((e) => e.indexOf("rc") > 0);
  }

  return {
    level: String(formatted.level ?? "").slice(0, 3).toLowerCase(),
    // PHP 在此做 gb2312→utf-8；我们在二进制解析阶段已解码，这里直接透传
    player: String(formatted.player ?? ""),
    // 归一：Minesweeper Arbiter→Arbiter / Minesweeper Clone→Clone；
    // Vienna 自报「Vienna Minesweeper」（rmv）/「Viennasweeper」（evf）→ 统一短名「Vienna」，
    // 与 video_info.software 存量（='Vienna'）及 checkProgramVersion 的 4.0.0 闸匹配
    // （2026-11-07 修：原仅 replace("Minesweeper ") 剥前缀，「Vienna Minesweeper」不带尾空格漏归一，
    //  致 Vienna 3.0H 旧版绕过站内 4.0.0 版本闸）
    program: (() => {
      const p0 = String(formatted.program ?? "");
      if (p0 === "Vienna Minesweeper" || p0 === "Viennasweeper") return "Vienna";
      return p0.replace("Minesweeper ", "");
    })(),
    version: String(formatted.version ?? ""),
    mode: String(formatted.mode ?? ""),
    width: Number(formatted.width),
    height,
    mines: Number(formatted.mines),
    timeMs: winMs ?? timeMs,
    winMs,
    bbbv: formatted["3bv"] !== undefined ? Number(formatted["3bv"]) : null,
    solved3bv: formatted["solved3bv"] !== undefined ? Number(formatted["solved3bv"]) : null,
    noflag,
    marks,
    board,
    // 比赛标识（2026-11-14）：RawVF 的 Race: 行，无此行/空值归一为空串
    race: String(formatted.race ?? ""),
    events,
  };
}
