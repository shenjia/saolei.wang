/* 回放/试玩引擎（2026-12-10 拆包懒件）：avf/mvf/rmv/evf 解析 + runReplay/runPlayGame。
   由 VideoReplayProvider（点播放/试玩时动态 import）、VideoReplayFullscreen 与
   LiveWatch（旁观页，eager）引入——绝不进录像详情页首屏 chunk。
   类型与音效出口统一取自 replay-shared.tsx。 */

import { playSnd, nextSndPop } from "./replay-shared";
import type { VideoLevel } from "@/lib/config";
import type { Engine, FaceKind, ReplayData, ReplayEv, ReplayStats } from "./replay-shared";
import { avfToRawvf } from "@/lib/avf";
import { mvfToRawvfBest } from "@/lib/mvf-best";
import { rmvToRawvf } from "@/lib/rmv";
import { evfToRawvf } from "@/lib/evf";
import { formatRawvf } from "@/lib/rawvf";
import { statsRows, replayCounts, type NormEvent } from "@/lib/replay-core";

/** 哨兵点判定：flop/EVF 生态盘外事件统一收敛点 (W*16, H*16)（348796 案口径；
 *  排行局 healLostGesture 自愈 / 服务端 resume 复位也写此点留痕）。
 *  回放呈现层按 ms-toollib 内核口径把它当透明事件：光标原位保持、不进轨迹、
 *  行程与跨格不计且锚点不动（base_video.rs：path = last_in_board_pos_path）——
 *  「出去又回来」贡献零行程、零位移。盘面效果不受影响（哨兵坐标 inb 早退＝
 *  无盘面动作），键态照常推进。2026-11-10 355571：13 个哨兵事件致光标反复
 *  瞬移棋盘右下角外一格。 */
function isSentinelPx(px: number, py: number, cols: number, rows: number) {
  return px >= cols * 16 && py >= rows * 16;
}

/** 胜局事件定位（2026-12-22 张老师定「成绩＝胜局事件毫秒」）：flop 键态机一次
 *  全量回放，winIdx 即胜局事件下标（openedSafe 首次开满）。败局/回放异常返回 -1：
 *  终点语义回退旧逻辑。
 *  动机（判例 270417）：Arbiter 胜局后仍录鼠标余波（胜局 77.07、文件尾 80.30），
 *  旧终点取 max(最后事件, 库内值) 致胜局后时钟继续走 3.2s、面板 RTime 80.300
 *  与标题 77.070 打架。 */
function findWinIdx(
  width: number,
  height: number,
  board: string,
  marks: boolean,
  normEvs: NormEvent[],
): number {
  try {
    const N = width * height;
    const mines = new Uint8Array(N);
    let mineCount = 0;
    for (let i = 0; i < N; i++)
      if (board[i] === "*") {
        mines[i] = 1;
        mineCount++;
      }
    return replayCounts({ width, height, mines: mineCount, board: mines }, normEvs, { marks }).winIdx;
  } catch {
    return -1;
  }
}

/** avf/mvf/rmv 二进制 → 回放数据；不可解析返回 null（调用方走 flop 兜底）。
 *  终点语义（2026-12-22 张老师定「成绩＝胜局事件毫秒」）：胜局录像 totalCsec/totalMs
 *  ＝胜局事件时刻（胜局后残余事件不推时钟）；败局/回放异常回退 max(最后事件, 库内值)。
 *  @param timeCsecOverride 库内权威用时（video_info.real_time，百分秒）——胜局缺失
 *  时作终点兜底；页面标题成绩同一来源。
 *  @param timeMsOverride 库内权威用时原值（毫秒）——同上毫秒域镜像（面板 RTime
 *  显示域），避免 csec 域往返丢 5ms（2026-11-14 367056 案：round(7815/10)=782 →
 *  ×10=7820 ≠ 7815）。
 *  2026-10-19 导出：管理后台审核页全屏播放器（AdminVideoPlayer）复用同一解析。 */
export function parseReplayData(buf: Uint8Array, ext: string, timeCsecOverride?: number, timeMsOverride?: number): ReplayData | null {
  let lines: string[] | null = null;
  try {
    lines =
      ext === "avf"
        ? avfToRawvf(buf)
        : ext === "mvf"
          ? (mvfToRawvfBest(buf)?.lines ?? null) // 择优口径：回放与判定同源（mvf-best.ts）
          : ext === "rmv"
            ? rmvToRawvf(buf)
            : ext === "evf"
              ? evfToRawvf(buf) // evf（元扫雷）：转换器内部已折算 16px 口径并消歧非标准码
              : null;
  } catch {
    return null;
  }
  if (!lines) return null;
  const v = formatRawvf(lines);
  if (!v.width || !v.height || !v.board || v.board.length !== v.width * v.height) return null;
  const rows0: (ReplayEv & { norm: NormEvent })[] = [];
  let lastCsec = 0;
  let lastMs = 0;
  for (const line of v.events) {
    // 行形态：`ts ev col row (px py)`（与 videoradar replayEvents 同一正则）
    // ts 可为负（元扫雷 evf 的负值修正：开局前按下/标旗）——钳到 0：这类事件属于
    // 「开局瞬间的盘面状态」，必须在 0 点之前就位；留着负值会让它们落入插值区间之外，
    // 与首帧事件挤在一起乱跳（2026-10-27 347863 观感问题的一半原因）。
    const m = /^(-?[\d.]+) (mv|lc|lr|rc|rr|mc|mr|sc|mt) (\d+) (\d+) \((\d+) (\d+)\)/.exec(line);
    if (!m) continue;
    const ms = Math.max(0, Math.round(parseFloat(m[1]) * 1000));
    const csec = Math.round(ms / 10);
    rows0.push({
      csec,
      ms,
      ev: m[2],
      px: +m[5],
      py: +m[6],
      // 0-based 格坐标并行副本：findWinIdx 的 replayCounts 用（evs 本体不带格坐标）
      norm: { ev: m[2] as NormEvent["ev"], x: +m[3] - 1, y: +m[4] - 1, px: +m[5], py: +m[6] },
    });
    if (csec > lastCsec) lastCsec = csec;
    if (ms > lastMs) lastMs = ms;
  }
  if (!rows0.length) return null;
  rows0.sort((a, b) => a.csec - b.csec); // 保险：解析器本就时序输出，稳定排序不破坏同刻顺序
  const evs: ReplayEv[] = rows0;
  const normEvs = rows0.map((r) => r.norm);
  /* 2026-12-22 张老师定「成绩＝胜局事件毫秒」：播放终点/RTime 以胜局事件封顶——
     胜局后残余事件（Arbiter 余波）不推时钟。败局/回放异常回退旧逻辑：
     终点取「最后事件」与「权威用时」的较大者（最后开格后计时器还走着）。 */
  const winIdx = findWinIdx(v.width, v.height, v.board, v.marks, normEvs);
  /* winIdx 为 0 基事件下标（replayCounts 口径），直接对位 rows0 */
  const totalCsec = winIdx >= 0
    ? rows0[winIdx].csec
    : Math.max(lastCsec, timeCsecOverride ?? Math.round(v.timeMs / 10));
  const totalMs = winIdx >= 0
    ? rows0[winIdx].ms
    : Math.max(lastMs, timeMsOverride ?? v.timeMs);
  return {
    w: v.width,
    h: v.height,
    board: v.board,
    evs,
    totalCsec,
    totalMs,
    marks: v.marks,
  };
}

/* ---- 3BV 结构（练习页 compute3BV 同法）：空格连通域 regions（含边界数字格）、
     其余非雷格 singles、singles 八连连通域 islands —— solvedBv/Ops/Isls 的分母。
     十七期抽成模块级共享：回放引擎与全屏试玩引擎同一份结构 ---- */
function buildBvStructures(
  mines: Uint8Array,
  nums: Uint8Array,
  nbR: (i: number) => number[],
): { bvRegions: number[][]; bvSingles: number[]; bvIslands: number[][]; board3bv: number } {
  const N = mines.length;
  const region = new Int32Array(N).fill(-1);
  let regions = 0;
  for (let i = 0; i < N; i++) {
    if (mines[i] || nums[i] !== 0 || region[i] !== -1) continue;
    const stack = [i];
    region[i] = regions;
    while (stack.length) {
      const c = stack.pop()!;
      for (const a of nbR(c)) {
        if (mines[a] || region[a] === regions) continue;
        region[a] = regions;
        if (nums[a] === 0) stack.push(a);
      }
    }
    regions++;
  }
  const bvRegions: number[][] = Array.from({ length: regions }, () => []);
  const bvSingles: number[] = [];
  for (let c = 0; c < N; c++) {
    if (mines[c]) continue;
    if (region[c] >= 0) bvRegions[region[c]].push(c);
    else bvSingles.push(c);
  }
  const singleSet = new Uint8Array(N);
  const seenIsl = new Uint8Array(N);
  for (const c of bvSingles) singleSet[c] = 1;
  const bvIslands: number[][] = [];
  for (const s of bvSingles) {
    if (seenIsl[s]) continue;
    const isl: number[] = [];
    const stack = [s];
    seenIsl[s] = 1;
    while (stack.length) {
      const c = stack.pop()!;
      isl.push(c);
      for (const a of nbR(c)) {
        if (singleSet[a] && !seenIsl[a]) {
          seenIsl[a] = 1;
          stack.push(a);
        }
      }
    }
    bvIslands.push(isl);
  }
  return { bvRegions, bvSingles, bvIslands, board3bv: regions + bvSingles.length };
}

/* solved 扫描（buildStats/试玩实时统计共用）：按当前开格态算 solvedBv/Ops/Isls */
function solvedScan(
  st: { bvRegions: number[][]; bvSingles: number[]; bvIslands: number[][] },
  isOpen: (i: number) => boolean,
): { solvedBv: number; solvedOps: number; solvedIsls: number } {
  let solvedBv = 0;
  let solvedOps = 0;
  for (const reg of st.bvRegions) {
    let ok = true;
    for (const c of reg)
      if (!isOpen(c)) {
        ok = false;
        break;
      }
    if (ok) {
      solvedBv++;
      solvedOps++;
    }
  }
  for (const c of st.bvSingles) if (isOpen(c)) solvedBv++;
  let solvedIsls = 0;
  for (const isl of st.bvIslands) {
    let ok = true;
    for (const c of isl)
      if (!isOpen(c)) {
        ok = false;
        break;
      }
    if (ok) solvedIsls++;
  }
  return { solvedBv, solvedOps, solvedIsls };
}

/* ---- 矢量覆盖层（2026-10-30 张老师需求：位图雪碧图在版图非整数 zoom 下逐格
   重采样＝细微错位，换练习页 2026-10-14 定稿的整盘单 SVG 覆盖层）----
   Board vec 模式下 td 只担布局/命中/语义类，视觉走 .vecboard 的 <use>；
   引擎态类名 → FlopSprites symbol（与练习页 OnlinePlay VEC_MAP 同源）。
   2026-11-10 张老师定：录像页数字回滚 flop 原版（-hd crispEdges 在非整数倍
   版图 zoom 下逐格相位不同＝笔画粗细不一，高级尤其明显；练习页大格子不显）。
   旗/雷/错雷/踩雷 -hd 高清保留（并行线功能，无 crispEdges 不受相位影响）。 */
const CELL_VEC_MAP: Record<string, string> = {
  bb: "cell-normal-solid",
  bf: "cell-flag-hd",
  bq: "cell-question-solid",
  b0: "cell-number-0",
  b1: "cell-number-1",
  b2: "cell-number-2",
  b3: "cell-number-3",
  b4: "cell-number-4",
  b5: "cell-number-5",
  b6: "cell-number-6",
  b7: "cell-number-7",
  b8: "cell-number-8",
  bm: "cell-mine-hd",
  bn: "cell-flag-wrong-hd",
  bmb: "cell-mine-bomb-hd",
};

/* 封面字符（Board 静态直出同款：* / b＝雷→未开面、F=旗、X=错旗、0-8 数字）→
   symbol。stop() 恢复静态封面与 Board.tsx VEC_SYM 共用此口径（2026-11-10：
   数字回滚 flop 原版；F/X 旗与错旗 -hd 高清保留——并行线功能）；
   * 与 b 都映射未开面，兼容解析器输出与含旗封面串） */
const VEC_SYM_CHAR: Record<string, string> = {
  "*": "cell-normal-solid",
  b: "cell-normal-solid",
  F: "cell-flag-hd",
  X: "cell-flag-wrong-hd",
  "0": "cell-number-0",
  "1": "cell-number-1",
  "2": "cell-number-2",
  "3": "cell-number-3",
  "4": "cell-number-4",
  "5": "cell-number-5",
  "6": "cell-number-6",
  "7": "cell-number-7",
  "8": "cell-number-8",
};

/** tbody → table → .board → .vecboard 取整盘 <use> 数组（非 vec 棋盘返回空数组） */
function boardVecUse(tbody: HTMLTableSectionElement): SVGUseElement[] {
  const svg = (tbody.parentElement?.parentElement as HTMLElement | null)?.querySelector(".vecboard");
  if (!svg) return [];
  return Array.from(svg.querySelectorAll(":scope > use")) as SVGUseElement[];
}

/* 2026-10-19 导出：管理后台审核页全屏播放器（AdminVideoPlayer）复用同一引擎 */
export function runReplay(opts: {
  wrap: HTMLElement;
  tbody: HTMLTableSectionElement;
  rows: number;
  cols: number;
  data: ReplayData;
  onEnd: () => void;
  onStats: (s: ReplayStats) => void;
  /** 笑脸状态变化（练习页口径；全屏层计数条消费，页面态无消费者） */
  onFace?: (k: FaceKind) => void;
  /** 左右键按下态（矢量鼠标指示器；事件发生时即回传，不走统计的 100ms 节流） */
  onButtons?: (left: boolean, right: boolean) => void;
  /** 宿主生效 zoom 读取器（2026-10-22 standalone 模式）：默认量 wrap 自身
   *  computed zoom（页面态 .play_board 自带 zoom 类）；FS 层 zoom 挂祖先
   *  .vprfs_center，wrap 量不到 → 调用方传 getter（值变化时 off 重量取，
   *  滚轮改 --vfz 后光标锚点自动跟进） */
  getHostZoom?: () => number;
  /** 静态封面串（2026-10-31 含旗编码）：stop() 恢复静态地图时优先用它而非
   *  解析器输出的 data.board（后者是纯雷位形态，无 F/X 旗编码——详情页封面
   *  已升级为玩家旗位版，退出回放必须恢复同款）；缺省回退 data.board（老行为） */
  coverBoard?: string;
  /** 起播位置（百分秒，2026-11-29 旁观观看页「刷新续播」）：>0 时引擎起播前
   *  静默快进到该时刻——事件瞬时重放（noDraw＋静音，无 seek 滑行动画），光标
   *  直接落在目标时刻位置后开播。只影响起播瞬间，其余行为零变化 */
  startAt?: number;
  /** DOMS 精确最少点击数（2026-12-02 替换 ZiNi 估计）：服务端求解落库
   *  （video_info.min_clicks）由页面经 provider 透传；缺省/非法（≤0）面板显示 "*" */
  minClicks?: number | null;
  /** 自定义矢量 symbol 解析（cls 形如 bb/bf/bq/b0..b8/bm/bn/bmb）：缺省走
   *  CELL_VEC_MAP（录像页原版数字口径不变）；旁观页传入练习页 numSym 同源
   *  解析器以对齐练习页渲染 */
  symbolFor?: (cls: string) => string;
}): Engine {
  const { wrap, tbody, rows, cols, data, onEnd, onStats, onFace, onButtons, getHostZoom, coverBoard, startAt, minClicks, symbolFor } = opts;
  const N = rows * cols;
  const mines = new Uint8Array(N);
  const nums = new Uint8Array(N);
  let mineCount = 0;
  for (let i = 0; i < N; i++) {
    const ch = data.board[i];
    if (ch === "*") {
      mines[i] = 1;
      mineCount++;
    } else nums[i] = ch.charCodeAt(0) - 48;
  }
  /* 邻居表（懒建缓存） */
  const nb: number[][] = new Array(N);
  const nbR = (i: number): number[] => {
    if (nb[i]) return nb[i];
    const x = i % cols,
      y = (i / cols) | 0,
      r: number[] = [];
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = x + dx,
          ny = y + dy;
        if (nx >= 0 && nx < cols && ny >= 0 && ny < rows) r.push(ny * cols + nx);
      }
    nb[i] = r;
    return r;
  };
  /* ---- 3BV 结构（十七期抽共享 buildBvStructures）---- */
  const bvSt = buildBvStructures(mines, nums, nbR);
  const { board3bv } = bvSt; // solved 系走 solvedScan(bvSt)，结构体内部消费
  /* DOMS（2026-12-02 替换 ZiNi：数据面板 Ops 行上方）——服务端精确解由调用方
     透传（纯盘面属性与回放进度无关）；未传（旁观页等无库值场景）归 0 → 面板 "*" */
  const minClicksVal = minClicks && minClicks > 0 ? minClicks : 0;
  /* 回放状态机（0 未开 / 1 开 / 2 旗 / 3 问号）+ 原图类名备份（stop 恢复静态地图） */
  const rstate = new Uint8Array(N);
  const saved = new Array<string>(N);
  const cellTd = (i: number) => tbody.rows[(i / cols) | 0].cells[i % cols];
  for (let i = 0; i < N; i++) saved[i] = cellTd(i).className;
  /* 矢量覆盖层 use 数组（Board vec 模式；位图棋盘为空数组零影响）——
     paintR/revealLoss/stop 全部同步切 href，td 类名照旧（语义保留） */
  const vecUse = boardVecUse(tbody);
  const vecSet = (i: number, sym: string) => vecUse[i]?.setAttribute("href", "#" + sym);
  let marks = data.marks;
  function paintR(i: number) {
    const td = cellTd(i);
    let cls = "bb";
    if (rstate[i] === 1) cls = "b" + nums[i];
    else if (rstate[i] === 2) cls = "bf";
    else if (rstate[i] === 3) cls = "bq";
    td.className = cls;
    /* 覆盖层同步（位图棋盘 vecUse 空，直接跳过）；bmb 红雷也走这里（vecSet） */
    if (vecUse.length) vecSet(i, symbolFor ? symbolFor(cls) : (CELL_VEC_MAP[cls] ?? "cell-normal-solid"));
    /* 清掉可能残留的内嵌红雷 SVG（旧位图棋盘 paintBombCell 遗留路径；重置/seek/重播） */
    if (td.innerHTML) td.innerHTML = "";
  }
  function floodR(i: number) {
    const stack = [i];
    while (stack.length) {
      const c = stack.pop()!;
      if (rstate[c] !== 0 || mines[c]) continue;
      rstate[c] = 1;
      paintR(c);
      if (nums[c] === 0) for (const a of nbR(c)) if (rstate[a] === 0) stack.push(a);
    }
  }
  /* ---- flop 口径计数（与 lib/videoradar.ts replayEvents 同一状态机计数分支）---- */
  let cLeft = 0;
  let cRight = 0;
  let cDouble = 0;
  let wastedLeft = 0;
  let wastedRight = 0;
  let wastedDouble = 0;
  let pathPx = 0;
  let lastPX: number | null = null;
  let lastPY = 0;
  /* 跨格计数（2026-10-29）：与 lib/replay-core.ts 同一套 0.5px 光栅化口径——
     「我的评级」路线规划（完成3BV/Crossings）分母必须与服务端落库值同源。
     lastCell 断链语义同 replay-core：出界/首事件后重置 -1 重新起算 */
  let crossings = 0;
  let lastCell = -1;
  /* 回放光标：flop 同款箭头（#cursor-arrow，FlopSprites 已内置；练习页同款 .replay_cursor）。
     箭头坐标域 0-120 × 0-190、尖端 (5,12)——事件像素坐标对准尖端。
     渲染尺寸 12×19 = viewBox 的 1/10，尖端显示像素 = (5,12.12)×0.1 ≈ (0.5,1.21)
     （此前误按 viewBox 坐标 (5,12) 整像素减，偏移放大 10 倍，尖端扎在格子左上角——2026-10-15 张老师报）。
     坐标换算：事件像素是棋盘 1x 坐标 → 宿主 .play_board 局部坐标需加 table 相对
     wrap 的静态偏移（.board 有 2px 边框，运行时一次量取） */
  const curEl = document.createElement("div");
  curEl.className = "replay_cursor";
  curEl.innerHTML =
    '<svg viewBox="0 0 120 190" width="12" height="19" aria-hidden="true"><use href="#cursor-arrow" /></svg>';
  wrap.appendChild(curEl);
  const table = tbody.parentElement as HTMLTableElement;
  /* 十期：.play_board 有版图 zoom（exp/int 1.22、beg 1.5）——rect 是视觉坐标，
     写 style.left/top 是布局坐标（会被外层 zoom 再乘），须除回 wrap 的 zoom。
     standalone 模式（2026-10-22）：FS 层 zoom 挂祖先 .vprfs_center，wrap 自身
     量不到 → getHostZoom 由调用方传入；zoom 变化（滚轮 --vfz）时 off 重量取
     （off 是布局域 2px 边框差，视觉差/Z 恒等于它，重量取只是防漂移兜底） */
  const readZoom = () => {
    if (getHostZoom) {
      const z = getHostZoom();
      if (Number.isFinite(z) && z > 0) return z;
    }
    const z = parseFloat(getComputedStyle(wrap).zoom);
    return Number.isFinite(z) && z > 0 ? z : 1;
  };
  let wrapZoom = readZoom();
  /* off 是布局域坐标差，但 rect 差是视觉坐标——除数必须是**全链路 zoom**
     （版图 zoom × #page 页级 zoom）。旧写法只除 wrap 自身 zoom，桌面页级
     zoom=1 无感；移动端 ≤605 页级 zoom 0.65 档下 off 缩水 35%，光标尖端
     左上偏约 1/3 格（视觉上箭头身子盖住格子中心＝「中心对齐」——
     2026-11-05 张老师报）。总 zoom 用 (0,0) 格 td 视觉宽反推（td 布局宽恒
     16px，引擎坐标域同源），与练习页 OnlinePlay gboardOff 同口径
     （video 348523 教训：人工算 zoom×pageZoom 有浏览器差异） */
  let offZ = wrapZoom;
  const off = { x: 0, y: 0 };
  /* 掉帧修复（2026-11-14 用户报「一开始播放就掉帧」）：旧 ensureZoom 在
     moveCursor（每帧 1-2 次）里同步 getComputedStyle + td gBCR——上一帧写
     光标 left/top、下一帧读布局 = 读写交错强制 reflow，全程 60 次/秒，
     低端机光标全程卡顿。改为**事件驱动重测**：只在会改变 zoom/布局的事件
     （resize / 滚轮缩放 --vfz / 字体加载后首帧）后做一次 rAF 延迟重测，
     帧内 moveCursor 零布局读（off 是布局域差值，布局不动则恒有效）；
     桌面页级 zoom=1、版图 zoom 播放中不变 → 常态整个播放期间零重测 */
  let remeasureRaf: number | null = null;
  const scheduleRemeasure = () => {
    if (remeasureRaf !== null) return;
    remeasureRaf = requestAnimationFrame(() => {
      remeasureRaf = null;
      remeasureOff();
    });
  };
  const remeasureOff = () => {
    const z = readZoom();
    const td0 = tbody.rows[0]?.cells[0]?.getBoundingClientRect();
    const zTotal = td0 && td0.width > 0 ? td0.width / 16 : z;
    wrapZoom = z;
    offZ = zTotal;
    const tr = table.getBoundingClientRect();
    const wr = wrap.getBoundingClientRect();
    off.x = (tr.left - wr.left) / zTotal;
    off.y = (tr.top - wr.top) / zTotal;
  };
  const measureOff = remeasureOff;
  measureOff();
  window.addEventListener("resize", scheduleRemeasure);
  /* 滚轮缩放（全屏层 --vfz / 页面版图 zoom）：wheel 不冒泡到 window 顶——
     capture 兜住 wrap 上任意祖先的滚轮缩放；300ms 定时器兜底（触控板惯性/
     程序化 zoom 变更无 wheel 事件的场景） */
  window.addEventListener("wheel", scheduleRemeasure, { capture: true, passive: true });
  const zoomPoll = window.setInterval(scheduleRemeasure, 500);
  const TIP_X = 0.5,
    TIP_Y = 1.21;
  /* 光标当前逻辑位置（moveCursor 每次更新；seek 滑行起点/连打续滑用）。
     noDraw＝seek 应用事件期间抑制 DOM 写入（只记逻辑坐标）——否则 applyEv
     逐事件 moveCursor 会在滑行首帧前把光标瞬移到目标位闪一帧 */
  let curX = 0;
  let curY = 0;
  let noDraw = false;
  let lastDrawX = 0; // 光标当前视觉位置（实际画到 DOM 的坐标）——滑行起点用它，
  let lastDrawY = 0; // 连打/拖滑条取消上段动画后从所见位置续滑，不从逻辑坐标瞬跳
  function moveCursor(px: number, py: number) {
    curX = px;
    curY = py;
    if (noDraw) return;
    lastDrawX = px;
    lastDrawY = py;
    curEl.style.left = px + off.x - TIP_X + "px";
    curEl.style.top = py + off.y - TIP_Y + "px";
  }
  /* 事件应用：flop 状态机（2026-10-16 四轮修正口径，见文件头注释） */
  const evs = data.evs;
  let lp = false; // leftPressed
  let lv = false; // leftValid
  let rp = false; // rightPressed
  let rv = false; // rightValid
  let sv = false; // shiftValid
  let mp = false; // middlePressed（中键按压，仅视觉）
  let dead = false; // 踩雷：对局即时结束（雷区已揭示），后续事件只动光标
  let hitIdx = -1;
  const inb = (px: number, py: number) => px >= 0 && py >= 0 && px < cols * 16 && py < rows * 16;
  const idxOf = (px: number, py: number) => ((py / 16) | 0) * cols + ((px / 16) | 0);
  /* flop open()：开单格（questioned 可开、flagged 跳过、0 号泛洪、踩雷 Blast）；
     返回是否真的开了（wasted 计数依据，flop openCell 同语义） */
  let won = false; // 胜局标记（十七期：终局笑脸 win/dead） */
  function openR(px: number, py: number): boolean {
    if (dead || !inb(px, py)) return false;
    const i = idxOf(px, py);
    if (rstate[i] === 1 || rstate[i] === 2) return false;
    if (mines[i]) {
      hitIdx = i;
      dead = true;
      revealLoss(); // Blast：先于落子展示（flop 同样不把雷格画成数字格）
      onFace?.("dead");
      return true;
    }
    rstate[i] = 1;
    paintR(i);
    if (nums[i] === 0)
      for (const a of nbR(i)) {
        if (dead) return true;
        if (rstate[a] === 0) floodR(a);
      }
    checkWinR();
    return true;
  }
  /* flop openAround()：单格 chord——仅光标下那格 opened 且 数字=0 或 =周围旗数 时开 3x3；
     返回是否开出了格（wastedDouble 依据） */
  function openAroundR(px: number, py: number): boolean {
    if (!inb(px, py)) return false;
    const i = idxOf(px, py);
    if (rstate[i] !== 1) return false;
    let fc = 0;
    for (const a of nbR(i)) if (rstate[a] === 2) fc++;
    if (!(nums[i] === 0 || nums[i] === fc)) return false;
    let any = false;
    for (const a of nbR(i)) {
      if (dead) return any;
      const x = a % cols;
      const y = (a / cols) | 0;
      if (rstate[a] === 0) any = openR(x * 16, y * 16) || any;
    }
    return any;
  }
  /* 玩家实际旗数（2026-10-22 张老师报错）：rstate 现数会被 checkWinR 的胜利
     自动补旗污染（Flags 终值虚高）；练习页口径＝report 须在自动补旗之前。
     这里以 rc 事件流增量维护：rc 系玩家动作，toggleLabelR 命中才 +/-，
     checkWinR 的补旗不经此路 → 统计永不计自动旗 */
  let playerFlags = 0;
  /* flop toggleLabel()：旗→问号(marks)/摘旗、问号→清除、未标→旗；返回是否可操作 */
  function toggleLabelR(px: number, py: number): boolean {
    if (!inb(px, py)) return false;
    const i = idxOf(px, py);
    if (rstate[i] === 1) return false;
    if (marks && rstate[i] === 2) {
      rstate[i] = 3;
      playerFlags--;
    } else if (rstate[i] === 2 || rstate[i] === 3) {
      if (rstate[i] === 2) playerFlags--;
      rstate[i] = 0;
    } else {
      rstate[i] = 2;
      playerFlags++;
    }
    paintR(i);
    return true;
  }
  /* 败局雷区揭示（踩雷瞬间；位图类：bm=雷 / bn=错旗）——2026-11-10 高清化：
     vec 贴图与 CELL_VEC_MAP 同源（bm→cell-mine-hd、bn→cell-flag-wrong-hd） */
  function revealLoss() {
    for (let i = 0; i < N; i++) {
      if (mines[i]) {
        if (rstate[i] !== 2 && rstate[i] !== 3) {
          cellTd(i).className = "bm";
          if (vecUse.length) vecSet(i, symbolFor ? symbolFor("bm") : CELL_VEC_MAP.bm);
        }
      } else if (rstate[i] === 2) {
        cellTd(i).className = "bn";
        if (vecUse.length) vecSet(i, symbolFor ? symbolFor("bn") : CELL_VEC_MAP.bn);
      }
    }
    /* 被踩中的雷：红底雷（#cell-mine-bomb-hd，与练习页踩雷同图）——
       位图棋盘 bc 贴图是灰调雷（无红色像素），2026-10-20 张老师报错纠正 */
    const td = cellTd(hitIdx);
    td.className = "bmb";
    td.innerHTML = "";
    if (vecUse.length) vecSet(hitIdx, symbolFor ? symbolFor("bmb") : CELL_VEC_MAP.bmb);
  }
  /* 胜局检测（十七期：全安全格开完 → win 脸 + 自动补旗揭示，练习页 checkWin 同款；
     胜局录像收尾大多是滑键/chord 收官，事件流天然开满——补旗纯视觉不进事件） */
  function checkWinR() {
    if (won || dead) return;
    let opened = 0;
    for (let i = 0; i < N; i++) if (rstate[i] === 1) opened++;
    if (opened < N - mineCount) return;
    won = true;
    for (let i = 0; i < N; i++)
      if (mines[i] && rstate[i] !== 2) {
        rstate[i] = 2;
        paintR(i);
      }
    onFace?.("win");
  }
  /* ---- 按下态视觉（2026-11-05 张老师报「内置播放器没渲染鼠标按下事件，flop 渲染了」）----
     flop 同款：lc/mc 按住期间光标下未开格平面下沉（b0/cell-number-0，练习页 pressPaint
     同图）；双键同按 / shift+左键 / 中键＝chord 预备，3x3 邻域未开格一起下沉；
     松开（lr/rr/mr）必须**先撤按压再落子**——否则踩雷 revealLoss 画的 bm/bmb 会被
     按压恢复的 paintR 覆盖掉。右键单独按下不按压（插旗即刻生效，flop 同款）。
     按压跟随 mv 移动逐格刷新（applyEv 的 mv 分支调 syncPress）。 */
  const pressMark = new Uint8Array(N);
  let pressList: number[] = [];
  function pressPaintV(i: number) {
    const td = cellTd(i);
    td.className = "b0";
    td.innerHTML = "";
    if (vecUse.length) vecSet(i, symbolFor ? symbolFor("b0") : "cell-number-0");
  }
  function clearPressV() {
    for (const i of pressList) {
      pressMark[i] = 0;
      if (rstate[i] === 0) paintR(i); // 已开/插旗的按压格由 open/toggle 自己画，跳过
    }
    pressList = [];
  }
  function syncPress(px: number, py: number) {
    if (dead || won) {
      clearPressV();
      return;
    }
    const want: number[] = [];
    if ((lp || mp) && inb(px, py)) {
      const chordMode = mp || sv || (lp && rp); // 双键/shift/中键＝chord 预备
      const ci = idxOf(px, py);
      if (chordMode) {
        const cx = ci % cols,
          cy = (ci / cols) | 0;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const nx = cx + dx,
              ny = cy + dy;
            if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue;
            const a = ny * cols + nx;
            if (rstate[a] === 0) want.push(a);
          }
      } else if (rstate[ci] === 0) want.push(ci);
    }
    /* diff 更新：撤掉不再按压的格、画上新按压的格（rstate 已变的格子不回写） */
    for (const i of pressList)
      if (!want.includes(i)) {
        pressMark[i] = 0;
        if (rstate[i] === 0) paintR(i);
      }
    for (const i of want)
      if (!pressMark[i]) {
        pressMark[i] = 1;
        pressPaintV(i);
      }
    pressList = want;
  }
  function applyEv(k: number) {
    const e = evs[k];
    /* 胜局＝终点（2026-11-06 张老师定「播放以胜局事件为终点，前端补雷，不用事件」）：
       盘面定格 + 光标定格——补雷已由 checkWinR 完成（自动补旗纯视觉不进事件），
       胜局后残余事件（历史 repair 合成段 / 上游异常流）一概无效，moveCursor
       也拦，防「终局光标乱扫」复现（353971 报障观感）。
       败局不同：雷区已揭示，后续事件仍动光标（录像事实，flop 同款）。 */
    if (won) return;
    // 哨兵事件对光标透明（isSentinelPx 注释）：光标原位保持，不滑向哨兵点
    const sent = isSentinelPx(e.px, e.py, cols, rows);
    if (!sent) moveCursor(e.px, e.py);
    if (dead) return;
    /* 鼠标行程（flop mouseMove 口径，videoradar 同法）：所有带坐标事件按时间序累加。
       哨兵不计行程且锚点保持（ms-toollib 同口径）：下一真实事件仍从哨兵前的
       位置起算，「出去又回来」零行程、跨格光栅化不跨哨兵点 */
    if (sent) {
      // 锚点（lastPX/lastCell）原样保留
    } else if (e.px !== 0 || e.py !== 0) {
      if (lastPX !== null) {
        pathPx += Math.hypot(e.px - lastPX, e.py - lastPY);
        // 跨格光栅化（0.5px 步长，replay-core 同款）：每进入一个新格 +1
        const seg = Math.hypot(e.px - lastPX, e.py - lastPY);
        const steps = Math.max(1, Math.ceil(seg * 2));
        let prevCell = lastCell;
        for (let t = 0; t <= steps; t++) {
          const px = lastPX + ((e.px - lastPX) * t) / steps;
          const py = lastPY + ((e.py - lastPY) * t) / steps;
          const cx = Math.floor(px / 16);
          const cy = Math.floor(py / 16);
          const idx = cx >= 0 && cx < cols && cy >= 0 && cy < rows ? cy * cols + cx : -1;
          if (idx < 0) {
            prevCell = -1;
            continue;
          }
          if (idx !== prevCell) {
            crossings++;
            prevCell = idx;
          }
        }
        lastCell = prevCell;
      } else {
        const cx = Math.floor(e.px / 16);
        const cy = Math.floor(e.py / 16);
        lastCell = cx >= 0 && cx < cols && cy >= 0 && cy < rows ? cy * cols + cx : -1;
      }
      lastPX = e.px;
      lastPY = e.py;
    } else {
      lastPX = null;
      lastCell = -1;
    }
    if (e.ev === "mt") {
      marks = !marks;
      syncPress(e.px, e.py);
      return;
    }
    if (e.ev === "mv") {
      syncPress(e.px, e.py); // 按住拖动：按压高亮跟随光标（flop 同款）
      return;
    }
    /* 笑脸联动（十七期，练习页口径）：按下（lc/rc/sc）→ ooh、松开（lr/rr/mr）→ smile；
       终局 win/dead 落定后不再回 smile（dead 早退在上面拦截） */
    if (!dead && !won) {
      if (e.ev === "lc" || e.ev === "rc" || e.ev === "sc") onFace?.("ooh");
      else if (e.ev === "lr" || e.ev === "rr" || e.ev === "mr") onFace?.("smile");
    }
    switch (e.ev) {
      case "lc":
        lp = lv = true;
        break;
      case "lr":
        // flop leftRelease：rp||sv → 双击；否则 lv → 左键开格（松开坐标）
        // 先撤按压再落子：若本次开格踩雷，revealLoss 画的 bm/bmb 才不会被按压恢复覆盖
        clearPressV();
        if (rp || sv) {
          cDouble++;
          if (!openAroundR(e.px, e.py)) wastedDouble++;
          else if (!dead) sndChord(); // 声音反馈：chord 有效开格收尾一声（踩雷不播，练习口径）
        } else if (lv) {
          cLeft++;
          if (!openR(e.px, e.py)) wastedLeft++;
          else if (!dead) sndPop(); // 开空 pop 循环（开一片同走循环）；踩雷不播
        }
        lp = lv = rv = sv = false; // 不动 rp（flop 原样）
        break;
      case "rc":
        // flop rightPress：lp 按住时仅视觉；否则按下即刻 toggleLabel（计数同 videoradar）
        if (!lp) {
          if (toggleLabelR(e.px, e.py)) {
            cRight++;
            rv = false;
            // 声音反馈：插上旗才出声（拔旗/转问号不播，练习 toggleFlag 口径）——
            // toggleLabelR 各转移里只有「未标→旗」的终态是 2
            if (rstate[idxOf(e.px, e.py)] === 2) sndFlag();
          } else {
            rv = true;
          }
        }
        rp = true;
        break;
      case "rr":
        // flop rightRelease：lp 按住时＝双击；否则 rv 挂起补记一次 wasted 右键
        clearPressV(); // 同 lr：先撤按压（chord 展开遇雷时保护 revealLoss）
        if (lp) {
          cDouble++;
          if (!openAroundR(e.px, e.py)) wastedDouble++;
          else if (!dead) sndChord();
        } else if (rv) {
          cRight++;
          wastedRight++;
        }
        rp = lv = rv = sv = false; // 不动 lp（flop 原样）
        break;
      case "mc":
        mp = true; // 中键按下：chord 预备按压（纯视觉）
        break;
      case "mr":
        mp = false;
        clearPressV();
        cDouble++;
        if (!openAroundR(e.px, e.py)) wastedDouble++;
        else if (!dead) sndChord();
        break;
      case "sc":
        lp = lv = sv = true; // chord 在其后的 lr 生效
        break;
    }
    syncPress(e.px, e.py); // 每事件末同步按压视觉（按下画上、松开撤下）
    if (e.ev === "lc" || e.ev === "lr" || e.ev === "rc" || e.ev === "rr" || e.ev === "sc") {
      onButtons?.(lp, rp);
    }
  }
  /* 统计快照（solved 系按 rstate 现算，≤480 格零开销；派生值 Est/QG/STNB 由面板组件算） */
  function buildStats(): ReplayStats {
    const { solvedBv, solvedOps, solvedIsls } = solvedScan(bvSt, (i) => rstate[i] === 1);
    const cl = cLeft + cRight + cDouble;
    const ce = cl - (wastedLeft + wastedRight + wastedDouble);
    /* 毫秒时钟（367056 案）：停在终点（含自然播完/seek 到终点/拖到最右 ended）
       ms 直取 data.totalMs（权威毫秒）——curCsec=782 百分秒 ×10=7820 会比标题
       7.815 多 5ms；中途回放帧 ms=csec×10（观感插值，无精度语义） */
    const atEnd = curCsec >= data.totalCsec;
    return {
      csec: curCsec,
      ms: atEnd ? data.totalMs : curCsec * 10,
      totalCsec: data.totalCsec,
      totalMs: data.totalMs,
      board3bv,
      totalMines: mineCount,
      solvedBv,
      solvedOps,
      totalOps: bvSt.bvRegions.length,
      solvedIsls,
      totalIsls: bvSt.bvIslands.length,
      clLeft: cLeft,
      clRight: cRight,
      clDouble: cDouble,
      ce,
      path: pathPx,
      cp: crossings,
      flags: playerFlags,
      minClicks: minClicksVal,
      won, /* 引擎终态（2026-11-27 旁观观看页消费：真胜局判定——EVF 头部
              won 恒 false 导出（观看用途），观看页结算标题/评级口径以引擎
              重放判定为准，不得用 flags 推断） */
    };
  }
  /* rAF 驱动（九期起支持暂停/继续/拖拽；统计按 ~100ms 节流回传）。
     2026-11-27 旁观卡顿案（张老师）：后台标签页 rAF 被浏览器**完全
     暂停**（录像+时间全停）；前台主线程偶发阻塞时 dt 累积、恢复后时间
     瞬跳而画面没动——混合时钟：可见走 rAF（60fps 顺滑光标），隐藏切
     setInterval 兜底驱动（后台节流至 ≥1s 仍持续走表，dt 由 performance.now
     算出无漂移；visibilitychange 即时切换，lastFrame 两域同源时间戳直接
     沿用）。回放详情页同享：后台标签不暂停播放（音频/计时照走） */
  let evIdx = 0;
  let curCsec = 0;
  let playing = false;
  let rafId: number | null = null;
  let bgTimerId: number | null = null;
  let lastFrame = 0;
  let lastStatTs = 0;
  /* 播放倍速（2026-11-05 张老师需求）：tick 的 dt 按倍速缩放，默认恒为 1x；
     回放时钟 csec 仍是唯一权威时间域（事件/插值/统计/进度条口径不变）；
     面板 RTime 毫秒精度由 buildStats 的终点判定透出（367056 案） */
  let speed = 1;
  /* ---- 回放音效（2026-11-10 张老师需求）：练习口径三声（开空 pop 循环/
     插旗 flag/chord 收尾一声），踩雷不播。sndMute＝seek 跳转期间静音——
     跳转是定位动作，前进滑行逐航点落盘会 machine-gun 连响，一概静音；
     finalize（滑完/取消/原地落定）统一解除 */
  let sndMute = false;
  function sndPop() {
    if (sndMute) return;
    playSnd(`/sounds/pop${nextSndPop()}.mp3`);
  }
  function sndFlag() {
    if (!sndMute) playSnd("/sounds/flag.mp3");
  }
  function sndChord() {
    if (!sndMute) playSnd("/sounds/chord.mp3");
  }
  /* 后台兜底驱动（2026-11-27 张老师卡顿案）：隐藏时 rAF 不跑——interval
     继续走表。后台被浏览器节流到 ≥1s 一跳，dt 按 performance.now 实算，
     恢复前台无跳变 */
  function startBgTimer() {
    if (bgTimerId !== null) return;
    if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
    bgTimerId = window.setInterval(() => { if (playing) tick(performance.now()); }, 250);
  }
  function stopBgTimer() {
    if (bgTimerId === null) return;
    window.clearInterval(bgTimerId);
    bgTimerId = null;
    if (playing) rafId = requestAnimationFrame(tick);
  }
  function setPlaying(v: boolean) {
    playing = v;
    if (v) {
      cancelGlide(); // 播放接管光标：滑行动画立即让位（tick 每帧 interpCursor）
      if (curCsec >= data.totalCsec) resetReplay();
      lastFrame = 0;
      /* 起播选驱动：隐藏态（旁观页后台挂着等新局开始）直接 interval——
         rAF 起了也永远不回调，播放会凭空卡死 */
      if (document.hidden) startBgTimer();
      else rafId = requestAnimationFrame(tick);
    } else {
      if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
      if (bgTimerId !== null) { window.clearInterval(bgTimerId); bgTimerId = null; }
    }
  }
  function resetReplay() {
    rstate.fill(0);
    lp = lv = rp = rv = sv = mp = false;
    marks = data.marks;
    dead = false;
    won = false;
    hitIdx = -1;
    playerFlags = 0;
    cLeft = cRight = cDouble = wastedLeft = wastedRight = wastedDouble = 0;
    pathPx = 0;
    crossings = 0;
    lastCell = -1;
    lastPX = null;
    pressList = [];
    pressMark.fill(0);
    for (let i = 0; i < N; i++) paintR(i);
    evIdx = 0;
    curCsec = 0;
    moveCursor(0, 0);
    onButtons?.(false, false);
  }
  /* 静止期判据（2026-11-23 张老师报「鼠标完全不动但指针仍在缓慢移动」）：
     flop 的光标只由 MouseMove 驱动（bundle：gameMousePoints 仅在 MouseMove 时 push，
     静止期完全不动），而本引擎旧 interpCursor 把任意相邻事件间都当移动做时间插值——
     长静止期（点击后到下一次 mv）光标就会持续漂移（900116 首击后 2.68s 从 (8,5)
     漂到 (10,9)）。间隔 > 阈值视为鼠标已静止：钉在 prev 不插值，事件真正发生时
     applyEv 的 moveCursor 瞬时跳到新坐标（flop 离散语义）。
     阈值 20csec=200ms：全库事件间隔 p95=120ms / p99=340ms，>200ms 仅 2.2%
     且绝大多数是真实停顿，不会误伤正常移动段。 */
  const IDLE_GAP_CSEC = 20;
  /* 光标插值（练习页同款，治一顿一顿）：每帧在「最近已应用事件」与「下一事件」间线性补间。
     胜局后定格：evIdx 仍会推进过胜局后残余事件，但插值不再跟随（终点语义） */
  function interpCursor(csec: number) {
    if (won) return;
    // 哨兵事件对光标透明（355571）：向两侧跳过哨兵、取最近真实坐标事件插值，
    // 光标在哨兵区间内锚定哨兵前位置（与 applyEv 行程锚点口径一致）
    let pi = evIdx - 1;
    while (pi >= 0 && isSentinelPx(evs[pi].px, evs[pi].py, cols, rows)) pi--;
    let ni = evIdx;
    while (ni < evs.length && isSentinelPx(evs[ni].px, evs[ni].py, cols, rows)) ni++;
    const prev = pi >= 0 ? evs[pi] : null;
    const next = ni < evs.length ? evs[ni] : null;
    if (!prev) {
      if (next) moveCursor(next.px, next.py);
      return;
    }
    if (!next) {
      moveCursor(prev.px, prev.py);
      return;
    }
    // 静止期（相邻事件间隔 > 200ms）：鼠标并未移动，光标钉在 prev 不插值，
    // 与 flop 一致；否则会在这段时间里缓慢漂向 next 坐标（张老师 900116 报障）
    if (next.csec - prev.csec > IDLE_GAP_CSEC) {
      moveCursor(prev.px, prev.py);
      return;
    }
    const t =
      next.csec > prev.csec ? Math.max(0, Math.min(1, (csec - prev.csec) / (next.csec - prev.csec))) : 1;
    moveCursor(prev.px + (next.px - prev.px) * t, prev.py + (next.py - prev.py) * t);
  }
  /* ---- seek 光标滑行（2026-11-05 张老师需求：↑/↓ 换行时两行之间的鼠标移动
     过程要渲染出来，不能直接跳到新位置）---- 光标从当前动画位置出发、沿本次跨
     过的真实事件坐标序列（mv 拖动中间点全保留）缓动滑到目标位；时长按路径长度
     140–400ms。连打方向键/拖滑条时每次 seek 取消上一段动画、从当前动画位置续
     滑（平滑追赶不瞬跳）；resume/restart/stop 取消动画。FS 全屏镜像逐帧拷光标
     位置，滑行自动透传。
     落盘同步（2026-11-05 二轮）：按压效果（标雷/开格/chord 按压/踩雷揭示）不得
     先于光标出现——前进 seek 不整段瞬时应用跨过事件，滑抵事件坐标点才逐个应用
     （旗子/开格随光标到位浮现）；反向 seek 撤销无法逐点回放，盘面保持旧态滑回、
     到位后一次性落到目标态。 */
  let glideRaf: number | null = null;
  let glideAbort: (() => void) | null = null;
  function cancelGlide() {
    if (glideRaf !== null) {
      cancelAnimationFrame(glideRaf);
      glideRaf = null;
    }
    if (glideAbort) {
      const f = glideAbort;
      glideAbort = null;
      f();
    }
  }
  /** path 为扁平 [x,y,...] 航点（不含起点）；wpEv 与航点一一对应，滑抵该点即
   *  应用其事件（前进 seek 渐进落盘，null＝纯光标滑行）；onWp 每批落盘后回调
   *  （刷新统计）；finalize 在滑完与被取消时都必须执行（补齐未落盘事件／落目
   *  标盘面态），保证盘面最终与 seek 目标严格一致。滑不动（空/零长）返回 false
   *  由调用方原地收尾。 */
  function startGlide(
    fromX: number,
    fromY: number,
    path: number[],
    target: number,
    wpEv: number[][] | null,
    onWp: (() => void) | null,
    finalize: () => void,
  ) {
    cancelGlide();
    let len = 0;
    const cum: number[] = []; // 各航点累计路程（渐进落盘的触发线）
    let ax = fromX;
    let ay = fromY;
    for (let i = 0; i < path.length; i += 2) {
      len += Math.hypot(path[i] - ax, path[i + 1] - ay);
      cum.push(len);
      ax = path[i];
      ay = path[i + 1];
    }
    if (!(len > 0)) return false;
    const dur = Math.min(400, Math.max(140, len * 0.7));
    let wpDone = 0;
    const flushRest = () => {
      if (!wpEv) return;
      for (let w = wpDone; w < wpEv.length; w++)
        for (const k of wpEv[w]) {
          applyEv(k);
          evIdx = k + 1;
        }
      wpDone = wpEv.length;
    };
    const t0 = performance.now();
    const glideTick = (ts: number) => {
      const t = Math.min(1, (ts - t0) / dur);
      const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; // easeInOutQuad
      let rem = ease * len;
      let x = fromX;
      let y = fromY;
      for (let i = 0; i < path.length; i += 2) {
        const seg = Math.hypot(path[i] - x, path[i + 1] - y);
        if (seg > 0 && rem <= seg) {
          x += ((path[i] - x) * rem) / seg;
          y += ((path[i + 1] - y) * rem) / seg;
          break;
        }
        rem -= seg;
        x = path[i];
        y = path[i + 1];
      }
      /* 滑抵的航点逐批落盘（旗子/开格/按压随光标到位浮现） */
      let applied = false;
      while (wpEv && wpDone < wpEv.length && rem >= cum[wpDone] - 0.01) {
        for (const k of wpEv[wpDone]) {
          applyEv(k);
          evIdx = k + 1;
        }
        wpDone++;
        applied = true;
      }
      moveCursor(x, y);
      if (applied && onWp) onWp();
      if (t < 1) {
        glideRaf = requestAnimationFrame(glideTick);
      } else {
        glideRaf = null;
        glideAbort = null;
        flushRest(); // 浮点兜底：末航点差亚像素路程时强制补齐
        finalize();
      }
    };
    glideAbort = () => {
      flushRest();
      finalize();
    };
    glideRaf = requestAnimationFrame(glideTick);
    return true;
  }
  function tick(ts: number) {
    if (!playing) return;
    const dt = lastFrame ? ((ts - lastFrame) / 10) * speed : 0; // ms → 百分秒（×倍速）
    lastFrame = ts;
    const target = Math.min(data.totalCsec, curCsec + dt);
    while (evIdx < evs.length) {
      if (evs[evIdx].csec > target) break;
      applyEv(evIdx);
      evIdx++;
    }
    curCsec = target;
    interpCursor(target);
    if (target >= data.totalCsec) {
      setPlaying(false);
      onStats(buildStats()); // 终值先于 ended 状态落地（面板/进度条一步到位；ms 已按终点校正）
      onEnd(); // 定格终局画面（练习页桌面口径）；退出由棋盘点击 / Esc / stop 负责
      return;
    }
    if (ts - lastStatTs >= 100) {
      lastStatTs = ts;
      onStats(buildStats());
    }
    /* 下一帧调度：interval 驱动接管期间 rAF 不重复排队（双驱动并发会加速） */
    if (bgTimerId === null) rafId = requestAnimationFrame(tick);
  }
  resetReplay();
  onFace?.("smile"); // 起播复位笑脸
  /* 起播快进（2026-11-29 旁观观看页「刷新续播」）：resetReplay 之后、setPlaying
   * 之前一次性把 ≤startAt 的事件全部瞬时应用。与 seek 前进分支同口径（盘面态
   * 由 applyEv 增量重建、counters 随之正确），但**不走滑行动画、不静音态残留**：
   * noDraw 期间 moveCursor 只记逻辑坐标，结束后一次 interpCursor 落光标；
   * sndMute 拦掉快进期间的 pop/flag/chord（定位动作不该 machine-gun 连响） */
  if (startAt && startAt > 0) {
    const target = Math.max(0, Math.min(data.totalCsec, Math.round(startAt)));
    const saveMute = sndMute;
    sndMute = true;
    noDraw = true;
    for (let k = 0; k < evs.length; k++) {
      if (evs[k].csec > target) break;
      applyEv(k);
      evIdx = k + 1;
    }
    curCsec = target;
    noDraw = false;
    sndMute = saveMute;
    interpCursor(target);
  }
  setPlaying(true);
  /* 前后台驱动切换（2026-11-27 张老师卡顿案）：隐藏→interval 兜底，
     可见→回 rAF（lastFrame 两域同源时间戳直接沿用，dt 无缝） */
  const onVisChange = () => {
    if (!playing) return;
    if (document.hidden) startBgTimer();
    else stopBgTimer();
  };
  document.addEventListener("visibilitychange", onVisChange);
  onStats(buildStats()); // 起播即出面板（全 0 值），不等首帧
  return {
    restart() {
      setPlaying(false);
      cancelGlide(); // 先取消滑行（兜底落盘落在旧盘面，随即被重置覆盖）；否则 resume 分支的 cancelGlide 会把未落盘事件补到空白盘上
      remeasureOff(); // 重播重测布局（窗口在两次播放间可能变了；此处同步一次可接受）
      resetReplay();
      onFace?.("smile");
      setPlaying(true);
      onStats(buildStats());
    },
    stop(keepFinal = false) {
      setPlaying(false);
      cancelGlide();
      curEl.remove();
      /* 掉帧修复：引擎级监听/轮询随 stop 释放（重播走 restart 不经此路；
         rAF 重测的悬挂帧有 remeasureRaf 守卫，stop 后触发也只是幂等重测） */
      window.removeEventListener("resize", scheduleRemeasure);
      window.removeEventListener("wheel", scheduleRemeasure, { capture: true } as EventListenerOptions);
      window.clearInterval(zoomPoll);
      document.removeEventListener("visibilitychange", onVisChange);
      if (remeasureRaf !== null) {
        cancelAnimationFrame(remeasureRaf);
        remeasureRaf = null;
      }
      /* 静态地图恢复：saved 类名回写 + 清内嵌 SVG（旧位图棋盘红雷残留）+
         覆盖层按初始 board 串恢复贴图（雷=b 未开面，与 Board 静态直出一致）。
         keepFinal＝跳过恢复（旁观观看页终局定格：旗/炸雷标记/胜局补旗保留） */
      if (keepFinal) return;
      for (let i = 0; i < N; i++) {
        const td = cellTd(i);
        if (td.className !== saved[i]) td.className = saved[i];
        if (td.innerHTML) td.innerHTML = "";
      }
      if (vecUse.length) {
        /* 恢复静态封面：优先 coverBoard（DB 含旗串，F/X 旗编码），回退解析器
           输出 data.board（纯雷位）。雷=b 未开面、F=红旗、X=错旗，数字照旧
           （2026-11-09：数字 1-8 走 -hd 高清，与 CELL_VEC_MAP 同口径——
           复用 VEC_SYM_CHAR 查表，"0" 亦命中 cell-number-0 不劫持） */
        const cover = coverBoard && coverBoard.length === N ? coverBoard : data.board;
        for (let i = 0; i < N; i++) {
          vecSet(i, VEC_SYM_CHAR[cover[i]] ?? "cell-normal-solid");
        }
      }
    },
    pause() {
      if (!playing) return;
      setPlaying(false);
      onStats(buildStats());
    },
    resume() {
      if (playing) return;
      setPlaying(true);
    },
    seek(csec: number) {
      setPlaying(false);
      cancelGlide();
      sndMute = true; // 跳转静音：瞬时重放/滑行落盘的补声全免（finalize 统一解除）
      const gFromX = lastDrawX;
      const gFromY = lastDrawY;
      const fromIdx = evIdx;
      const target = Math.max(0, Math.min(data.totalCsec, Math.round(csec)));
      let finalIdx = 0;
      while (finalIdx < evs.length && evs[finalIdx].csec <= target) finalIdx++;
      if (fromIdx <= finalIdx) {
        /* 前进：已过事件（<fromIdx）的盘面态**留在原地不重放**（seek 性能修复
           2026-11-14 用户报「移动进度条卡来卡去」：旧版每次拖动 resetReplay
           全盘重画 480 格 + 从事件 0 重放全部已过事件（长录像数千次 applyEv，
           其中 pop 音效被 sndMute 拦但 revealLoss/paintR 全跑），拖一次几十上百
           ms——逐帧 seek 必卡。rstate/counters 等引擎态此刻本就是 fromIdx 时的
           快照（暂停中无人改它），直接沿用；只把光标归位目标起点）。
           注意 resetReplay 归零 evIdx/curCsec 但会全盘重画——这里**不调它**，
           手动只复位时间游标与光标（盘面/统计/键态全部保留） */
        noDraw = true;
        evIdx = fromIdx;
        curCsec = 0; // 先归零，跨过段收集完再设目标（与旧 resetReplay 语义一致）
        onFace?.("smile"); // seek 重置盘面观感：笑脸同步复位（重放过终局事件会再落 win/dead）
        /* 跨过事件挂到航点渐进落盘——标雷/开格/chord 按压随光标到位浮现，
           不先于光标出现 */
        const path: number[] = [];
        const wpEv: number[][] = [];
        const imm: number[] = [];
        let lx = gFromX;
        let ly = gFromY;
        const pushPt = (k: number, isEnd: boolean) => {
          const p = evs[k];
          /* 哨兵＝无真实位置语义（355571）：不挂航点（光标不滑向哨兵），但**绝不能
             imm 提前落盘**——哨兵点击（盘外 lr/rr，411177 案：38 哨兵含 12 点击）
             与其配对按下事件（rc/lc）必须保持时间序。曾把哨兵归 imm 立即落盘，拖动
             进度条逐帧 seek 时哨兵 rr 先于还在航点上的 rc 落盘 → rp 悬空，后续键态
             多米诺错位（chord 误判把雷当开格点下去→踩雷终局渲染）。挂到**最后一个
             已收集航点的批次**＝落盘时机不早于其前驱非哨兵事件；光标滑抵该航点时
             批内按索引序落盘（哨兵对光标透明，位置无影响）。尚无航点（前驱全是
             哨兵/(0,0)）时退回 imm——此时无序可乱。 */
          if (isSentinelPx(p.px, p.py, cols, rows) || (p.px === 0 && p.py === 0 && !isEnd)) {
            if (wpEv.length) wpEv[wpEv.length - 1].push(k);
            else imm.push(k);
            return;
          }
          if (p.px !== lx || p.py !== ly) {
            path.push(p.px, p.py);
            wpEv.push([k]);
            lx = p.px;
            ly = p.py;
          } else if (wpEv.length) {
            /* 同位（与光标当前位一致）也挂最后航点批次（411177 同源）：imm 提前
               落盘会乱序到前一批航点之前（前批尚未滑抵时）——同位落盘无视觉差，
               键态顺序才是命门。 */
            wpEv[wpEv.length - 1].push(k);
          } else {
            imm.push(k);
          }
        };
        for (let k = fromIdx; k < finalIdx; k++) pushPt(k, k === finalIdx - 1);
        curCsec = target; // 归零过，重设目标时间域
        /* imm 已落盘到哪（368776 案）：跨过事件全与光标同位/哨兵时 path 为空，
           startGlide false 落进下方兜底——兜底绝不能从 fromIdx 整段重放（imm
           成员被二次应用：rc 双应用=插旗又拔旗丢旗、键态错位把后续 lr 误判成
           chord，Double/wasted 虚高、旗丢 chord 哑火 3BV 卡死）。从 imm 之后
           续放（正常情况 imm 已含全部跨过事件，此循环零迭代） */
        let appliedTo = fromIdx - 1;
        for (const k of imm) {
          applyEv(k); // noDraw 仍开：只落盘面，不动光标 DOM
          evIdx = k + 1;
          appliedTo = k;
        }
        noDraw = false;
        const gliding = startGlide(gFromX, gFromY, path, target, wpEv, () => onStats(buildStats()), () => {
          sndMute = false; // 滑完/取消落定：解除跳转静音
          interpCursor(target); // 滑完锚回正常插值域（与播放续接无缝）
          onStats(buildStats());
        });
        if (!gliding) {
          /* 无位移（同位簇内 seek）：补放 imm 之后剩余的跨过事件（不整段重放） */
          for (let k = appliedTo + 1; k < finalIdx; k++) {
            applyEv(k);
            evIdx = k + 1;
          }
          interpCursor(target);
          onStats(buildStats());
          sndMute = false;
        }
      } else {
        /* 反向（↑/←）：撤销无法逐点回放——盘面从零重放到目标态（landTarget），
           滑行期间保持旧态沿来路倒序滑回、到位一次性落目标（「效果不先于光标」）。
           性能：反向 seek 低频（键盘逐行），整段重放可接受；高频反向走拖动条时
           每帧一次 resetReplay+O(finalIdx) 重放，与旧版持平（未回退） */
        const path: number[] = [];
        let lx = gFromX;
        let ly = gFromY;
        const pushPt = (k: number, isEnd: boolean) => {
          const p = evs[k];
          if (isSentinelPx(p.px, p.py, cols, rows)) return; // 哨兵不进航点（355571），落点由 landTarget 的 interpCursor 锚定
          if (p.px === 0 && p.py === 0 && !isEnd) return;
          if (p.px !== lx || p.py !== ly) {
            path.push(p.px, p.py);
            lx = p.px;
            ly = p.py;
          }
        };
        // 沿来路倒序滑回，末点＝evs[finalIdx-1]（新逻辑光标位；finalIdx=0 时再补 (0,0)）
        for (let k = fromIdx - 1; k >= finalIdx - 1 && k >= 0; k--) pushPt(k, k === finalIdx - 1);
        if (finalIdx === 0 && (lx !== 0 || ly !== 0)) path.push(0, 0);
        curCsec = target; // 滑行期间时间域先落目标（landTarget 内 resetReplay 归零后再重设）
        const landTarget = () => {
          noDraw = true;
          resetReplay();
          onFace?.("smile");
          for (let k = 0; k < finalIdx; k++) {
            applyEv(k);
            evIdx = k + 1;
          }
          curCsec = target; // resetReplay 归零过，重设目标时间域
          noDraw = false;
          interpCursor(target);
          onStats(buildStats());
          sndMute = false; // 反向滑回落定：解除跳转静音（滑行 finalize 与直落两路都经此）
        };
        if (!startGlide(gFromX, gFromY, path, target, null, null, landTarget)) landTarget();
      }
    },
    setSpeed(v: number) {
      speed = Number.isFinite(v) && v > 0 ? v : 1;
    },
    idleCsec() {
      /* 距最近已应用事件的间隔：evIdx 是下一未应用事件游标——最后已应用
         事件＝evs[evIdx-1]（播完全部事件时钳到最后一条）。事件以应用为准
         （不含未到达的未来事件）：播放中该值随 curCsec 推进而单调增长 */
      const lastEv = evIdx > 0 ? evs[Math.min(evIdx, evs.length) - 1].csec : 0;
      return Math.max(0, curCsec - lastEv);
    },
  };
}

/* ---- 试玩终局成绩（二十期：全屏层「我的评级」的输入面） ----
   纯客观事实，不含任何评级折算：面板拿它 + 本录像所属的分位基准，走 lib/videoscore
   的共享件算出与录像评级同一口径的五轴点。 */
export interface PlayResult {
  /** 胜局（未完成＝踩雷） */
  won: boolean;
  /** 用时（百分秒） */
  csec: number;
  /** 已完成 3BV（与左侧数据面板 3BV 行的分母口径一致） */
  solvedBv: number;
  /** 全盘 3BV */
  board3bv: number;
  /** 总点击（左键 + 右键 + 双击） */
  cl: number;
  /** 有效点击（Ce = Cl − wasted） */
  ce: number;
  /** 鼠标行程（棋盘 1x 像素，mousemove 累加）——回放数据面板 Path 行由共享件
   *  statsRows 直出像素数展示（2026-11-13 张老师定：与 flop player PATH 一致，
   *  2026-11-09 折格口径已废，CPath 行更早已撤）；
   *  「我的评级」路线规划轴 2026-10-29 起改用 cp（跨格次数） */
  path: number;
  /** 跨格次数：轨迹跨格线次数（0.5px 光栅化，replay-core crossings 同口径） */
  cp: number;
}

/* ---- 试玩引擎（十七期：全屏层点笑脸后「自己玩本局」）----
   与在线练习 OnlinePlay 同一套交互口径（左开右旗 / chord / 按下态跟随 / 笑脸
   ooh↔smile / 终局 win·dead / LED 雷数计时），但盘面锁定为本录像的布雷
   （boardStr 反推雷区，无重排无猜救回），纯娱乐局：不录制事件流、不上传。
   返回 { destroy }：退出试玩（回到回放 / 退出全屏）时销毁监听并重置 DOM。
   2026-12-01 导出：旁观页「试玩本局」弹层原地复用同一引擎（张老师定不要跳
   页面——Safari 下新标签导入链路盘面渲染异常）——LED 直写依赖调用方提供
   boardHost.closest(".gwrap") 下的 #fs_led_mines / #fs_led_time 计数条。 */
export function runPlayGame(opts: {
  boardHost: HTMLElement; // .vprfs_board_wrap（试玩态光标隐藏、事件挂这里）
  tbody: HTMLTableSectionElement;
  rows: number;
  cols: number;
  data: ReplayData;
  onFace: (k: FaceKind | "press") => void;
  onStats: (s: ReplayStats) => void;
  /** 终局回调（二十期）：胜/负瞬间发一次，全屏层据此出「我的评级」 */
  onFinish: (r: PlayResult) => void;
  /** 模式开关即时值（二十一期：NF/速旗/连击，与练习页 online_play_settings 同一份；
      引擎每事件入口现读——React 切换即时生效，无需重建引擎（速旗/连击只改行为）。
      2026-10-29 增 leftDbl（左键双击，练习页同款独立开关；速旗收窄为仅右键） */
  getModes: () => { nf: boolean; quickFlag: boolean; combo: boolean; leftDbl: boolean; holdFlag: boolean; holdDelay: number };
  /** 级别（连击开局保护窗时长按级别：初级 0 / 中级 250ms / 高级 500ms，练习页同口径） */
  level: VideoLevel;
  /** NF 模式下右键被拦时的反馈（抖 NF 钮，练习页 shakeModeBtn 同款入口） */
  onNfBlocked?: () => void;
  /** DOMS 精确最少点击数（2026-12-02 替换 ZiNi 估计）：同 runReplay 口径，
   *  缺省/非法（≤0）面板显示 "*" */
  minClicks?: number | null;
  /** 自定义矢量 symbol 解析（同 runReplay.symbolFor；缺省行为不变） */
  symbolFor?: (cls: string) => string;
}): { destroy: () => void } {
  const { boardHost, tbody, rows, cols, data, onFace, onStats, onFinish, getModes, onNfBlocked, level, minClicks, symbolFor } = opts;
  const N = rows * cols;
  const mines = new Uint8Array(N);
  const nums = new Uint8Array(N);
  let mineCount = 0;
  for (let i = 0; i < N; i++) {
    const ch = data.board[i];
    if (ch === "*") {
      mines[i] = 1;
      mineCount++;
    } else nums[i] = ch.charCodeAt(0) - 48;
  }
  const nb: number[][] = new Array(N);
  const nbR = (i: number): number[] => {
    if (nb[i]) return nb[i];
    const x = i % cols,
      y = (i / cols) | 0,
      r: number[] = [];
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = x + dx,
          ny = y + dy;
        if (nx >= 0 && nx < cols && ny >= 0 && ny < rows) r.push(ny * cols + nx);
      }
    nb[i] = r;
    return r;
  };
  const bvSt = buildBvStructures(mines, nums, nbR);
  /* DOMS（2026-12-02 替换 ZiNi）：试玩实时面板同显示——同一盘录像盘面，
     服务端精确解与回放引擎同一份（provider 透传），未传归 0 → 面板 "*" */
  const minClicksVal = minClicks && minClicks > 0 ? minClicks : 0;
  /* 3BV 与录像面板同一分母（试玩实时统计用） */
  const state = new Uint8Array(N); // 0 未开 / 1 开 / 2 旗 / 3 问号
  const cellTd = (i: number) => tbody.rows[(i / cols) | 0].cells[i % cols];
  /* 矢量覆盖层（Board vec 模式；位图棋盘空数组零影响）——paint 同步切 use href */
  const vecUse = boardVecUse(tbody);
  const vecSet = (i: number, sym: string) => vecUse[i]?.setAttribute("href", "#" + sym);
  function paint(i: number) {
    const td = cellTd(i);
    const cls = state[i] === 1 ? "b" + nums[i] : state[i] === 2 ? "bf" : state[i] === 3 ? "bq" : "bb";
    td.className = cls;
    td.innerHTML = "";
    if (vecUse.length) vecSet(i, symbolFor ? symbolFor(cls) : (CELL_VEC_MAP[cls] ?? "cell-normal-solid"));
  }
  /* 按下态（练习页 pressPaint 同款：平面下沉底 b0） */
  let pressCell: number | null = null;
  let chordCells: number[] | null = null;
  function pressPaint(c: number) {
    const td = cellTd(c);
    td.className = "b0";
    td.innerHTML = "";
    if (vecUse.length) vecSet(c, symbolFor ? symbolFor("b0") : "cell-number-0");
  }
  function clearPress() {
    if (pressCell !== null && state[pressCell] === 0) paint(pressCell);
    pressCell = null;
    if (chordCells) {
      chordCells.forEach((c) => {
        if (state[c] === 0) paint(c);
      });
      chordCells = null;
    }
  }
  function pressSingle(i: number) {
    if (pressCell === i) return;
    if (pressCell !== null && state[pressCell] === 0) paint(pressCell);
    pressCell = i;
    if (state[i] === 0) pressPaint(i);
  }
  function pressAround(i: number) {
    if (chordCells) chordCells.forEach((c) => state[c] === 0 && paint(c));
    chordCells = nbR(i).concat([i]).filter((c) => state[c] === 0);
    chordCells.forEach(pressPaint);
  }
  /* ---- 计数条（练习页 led 同款：-99~999 钳制、负数两格） ---- */
  const ledEls = {
    mines: boardHost.closest(".gwrap")?.querySelectorAll<SVGElement>("#fs_led_mines use.d"),
    time: boardHost.closest(".gwrap")?.querySelectorAll<SVGElement>("#fs_led_time use.d"),
  };
  function led(kind: "mines" | "time", v: number) {
    const uses = ledEls[kind];
    if (!uses || uses.length < 3) return;
    v = Math.max(-99, Math.min(999, Math.round(v)));
    const a = Math.abs(v);
    const ds: (string | number)[] =
      v < 0 ? ["minus", ((a / 10) | 0) % 10, a % 10] : [((a / 100) | 0) % 10, ((a / 10) | 0) % 10, a % 10];
    for (let k = 0; k < 3; k++) uses[k].setAttribute("href", "#count-" + ds[k]);
  }
  function flagsLeft() {
    let f = 0;
    for (let i = 0; i < N; i++) if (state[i] === 2) f++;
    return mineCount - f;
  }
  /* ---- 对局状态 ---- */
  let started = false;
  let over = false;
  let playWon = false; /* 胜局（buildStats.won 透出——试玩实时面板/终局消费 */
  let openedSafe = 0;
  const totalSafe = N - mineCount;
  let curCsec = 0; // 首击起计时（练习页同款：百分秒）
  /* 连击开局保护（2026-10-24 与练习页 comboShield 同步）：原口径＝首击手势内
     滑动不开格（comboGuard）；练习页 2026-10-22 已改**时间窗内跳雷**——首格
     开出（openCell 起表）起保护窗内，连击滑动/按下路径上**安全格照常连开**，
     仅**有雷的格子被跳过**（无事件零动作）；窗口到期或开局手势松开（mouseup/
     touchend 置 comboGraceT0=0）后雷格照常触发。时长：初级 0（不设保护）/
     中级 250ms / 高级 500ms（试玩盘面锁定无自定义级别，exp 兜底） */
  let comboGraceT0 = 0;
  const COMBO_GRACE_MS = () => (level === "beg" ? 0 : level === "int" ? 250 : 500);
  /* 保护窗内＝连击开格要跳雷；未开局恒 false（首击即雷的锁定盘与练习页
     重玩本局同口径：保护只从首个安全格开出起算） */
  const comboShield = () => started && performance.now() - comboGraceT0 < COMBO_GRACE_MS();
  let timerId: number | null = null;
  let lastTick: number | null = null;
  /* 统计（练习页结算同源 ReplayCounts 口径的轻量子集——试玩实时面板） */
  let cLeft = 0,
    cRight = 0,
    cDouble = 0,
    wLeft = 0,
    wRight = 0,
    wDouble = 0;
  function buildStats(): ReplayStats {
    const { solvedBv, solvedOps, solvedIsls } = solvedScan(bvSt, (i) => state[i] === 1);
    let flags = 0;
    for (let i = 0; i < N; i++) if (state[i] === 2) flags++;
    const cl = cLeft + cRight + cDouble;
    const ce = cl - (wLeft + wRight + wDouble);
    return {
      csec: curCsec,
      ms: Math.round(curCsec * 10),
      /* 试玩没有「总长」概念：totalCsec 给 Est 折算一个非零基数（同录像长度，
         面板 RTime/Est 只显示不参与游戏逻辑） */
      totalCsec: data.totalCsec || 1,
      totalMs: data.totalMs || 10,
      board3bv: bvSt.board3bv,
      totalMines: mineCount,
      solvedBv,
      solvedOps,
      totalOps: bvSt.bvRegions.length,
      solvedIsls,
      totalIsls: bvSt.bvIslands.length,
      clLeft: cLeft,
      clRight: cRight,
      clDouble: cDouble,
      ce,
      path: Math.round(playPathPx),
      cp: playCrossings,
      flags,
      minClicks: minClicksVal,
      won: playWon, /* 试玩终态（PlayResult.won 同源判定，emitStats 时随帧带出） */
    };
  }
  function emitStats() {
    onStats(buildStats());
  }
  /* 终局成绩快照（二十期）：判负/判胜各发一次。「已完成 3BV」走 buildStats 的
     solvedScan（空区/孤块按完成度算），不是「开格数」——与左侧面板 3BV 行同源 */
  function emitFinish(won: boolean) {
    const s = buildStats();
    onFinish({
      won,
      csec: s.csec,
      solvedBv: s.solvedBv,
      board3bv: s.board3bv,
      cl: cLeft + cRight + cDouble,
      ce: s.ce,
      path: s.path,
      cp: s.cp,
    });
  }
  function startTimer() {
    lastTick = null;
    timerId = window.setInterval(() => {
      const now = performance.now();
      if (lastTick !== null) curCsec = Math.min(99900, curCsec + (now - lastTick) / 10);
      lastTick = now;
      led("time", Math.floor(curCsec / 100));
      emitStats();
    }, 100);
  }
  function stopTimer() {
    if (timerId !== null) window.clearInterval(timerId);
    timerId = null;
  }
  function flood(i: number) {
    const stack = [i];
    while (stack.length) {
      const c = stack.pop()!;
      if (state[c] === 1 || state[c] === 2 || mines[c]) continue;
      state[c] = 1;
      openedSafe++;
      paint(c);
      if (nums[c] === 0) for (const a of nbR(c)) if (state[a] === 0) stack.push(a);
    }
  }
  function openCell(i: number) {
    if (over || state[i] === 1 || state[i] === 2) return;
    if (!started) {
      started = true;
      startTimer();
      comboGraceT0 = performance.now(); // 连击开局保护窗起点＝起表时刻（练习页同口径）
    }
    if (mines[i]) {
      lose(i);
      return;
    }
    flood(i);
    checkWin();
  }
  function chord(i: number) {
    if (over || state[i] !== 1 || nums[i] === 0) return;
    const around = nbR(i);
    let f = 0;
    for (const a of around) if (state[a] === 2) f++;
    if (f !== nums[i]) return;
    for (const a of around) {
      if (state[a] === 0) {
        openCell(a);
        if (over) return;
      }
    }
  }
  /* 速旗 chord 联动（二十一期，练习页 autoChordAround 同口径不录事件版）：
     插上旗后对周围已开数字格做 chord——预检「旗数满足且有未开非旗邻格」
     才执行；开不出格的空 chord 不做也不计数 */
  function quickChordAround(i: number) {
    for (const a of nbR(i)) {
      if (over || state[a] !== 1 || nums[a] === 0) continue;
      const around = nbR(a);
      let f = 0;
      for (const c of around) if (state[c] === 2) f++;
      if (f !== nums[a]) continue;
      if (!around.some((c) => state[c] === 0)) continue;
      cDouble++; // 有效 chord 计一次 Double（练习页 mr 引擎计 Double 同价）
      chord(a);
    }
  }
  function toggleFlag(i: number) {
    if (over || state[i] === 1) return;
    /* 问号三态跟随录像 marks（试玩延续本局文件口径） */
    if (state[i] === 0) state[i] = 2;
    else if (state[i] === 2) state[i] = data.marks ? 3 : 0;
    else state[i] = 0;
    paint(i);
    led("mines", flagsLeft());
  }
  /* 连击单格动作（二十一期，练习页 comboLeftClick/comboRightClick 同口径）：
     左＝未开格开 / 已开数字有效才 chord（滑过已开格零动作）；右＝未开格插旗 +
     速旗联动 / 已开数字（速旗开）有效才 chord；旗问号格不动作 */
  function comboLeft(i: number, slide = false) {
    if (over) return;
    if (state[i] === 1) {
      if (slide) return; // 滑过已开格：零动作（练习页四定）
      if (nums[i] === 0) return;
      const around = nbR(i);
      let f = 0;
      for (const c of around) if (state[c] === 2) f++;
      if (f !== nums[i] || !around.some((c) => state[c] === 0)) return;
      cDouble++;
      comboHit = true;
      chord(i);
    } else if (state[i] === 0) {
      /* 开局保护窗内跳雷（与练习页 comboLeftClick 同口径）：安全格照常开，
         仅有雷格被跳过（无事件零动作，玩家无感）；窗口到期后雷格照常触发 */
      if (comboShield() && mines[i]) return;
      comboHit = true;
      cLeft++;
      openCell(i);
    }
  }
  function comboRight(i: number) {
    if (over) return;
    const m = getModes();
    if (m.nf) return; // NF：右键禁用（入口已拦，双保险）
    if (m.quickFlag && state[i] === 1) {
      /* 连击右键在已开数字格（按下与滑动同口径，「有效才计」）：
         旗数恰好满足且有未开非旗邻格才 chord；否则静默跳过（slide 语义内置） */
      if (nums[i] === 0) return;
      const around = nbR(i);
      let f = 0;
      for (const c of around) if (state[c] === 2) f++;
      if (f !== nums[i] || !around.some((c) => state[c] === 0)) return;
      cDouble++;
      comboHit = true;
      chord(i);
      return;
    }
    if (state[i] !== 0) return; // 旗/问号格（含滑动经过）：不动作不误拔
    comboHit = true;
    cRight++;
    toggleFlag(i);
    /* toggleFlag 改过盘面，重读判定（TS 对 Uint8Array 元素的控制流窄化跨函数
       调用不失效——直接写 state[i] === 2 会被窄化成 0 恒 false 报 TS2367） */
    const st: number = state[i];
    if (m.quickFlag && st === 2) quickChordAround(i);
  }
  function lose(hit: number) {
    over = true;
    stopTimer();
    emitStats();
    for (let i = 0; i < N; i++) {
      if (mines[i] && state[i] !== 2 && state[i] !== 3) paintCellCls(cellTd(i), "bm");
      if (!mines[i] && state[i] === 2) paintCellCls(cellTd(i), "bn");
    }
    /* 被踩中的雷：红底雷（#cell-mine-bomb，与练习页踩雷同图；bc 位图是灰雷） */
    paintCellCls(cellTd(hit), "bmb");
    onFace("dead");
    playWon = false;
    emitFinish(false); // 二十期：全屏层据此出「我的评级」
  }
  function checkWin() {
    if (openedSafe < totalSafe) return;
    over = true;
    stopTimer();
    emitStats();
    for (let i = 0; i < N; i++)
      if (mines[i] && state[i] !== 2) {
        state[i] = 2;
        paint(i);
      }
    led("mines", 0);
    onFace("win");
    playWon = true;
    emitFinish(true); // 二十期：全屏层据此出「我的评级」
  }
  function paintCellCls(td: HTMLTableCellElement, cls: string) {
    td.className = cls;
    td.innerHTML = "";
    if (vecUse.length) {
      const i = (td.parentElement as HTMLTableRowElement).rowIndex * cols + td.cellIndex;
      vecSet(i, symbolFor ? symbolFor(cls) : (CELL_VEC_MAP[cls] ?? "cell-normal-solid"));
    }
  }
  /* ---- 事件绑定（练习页 mousedown/mouseover/mouseup 口径 + 三模式） ---- */
  const ac = new AbortController();
  const sig = { signal: ac.signal };
  const boardDiv = boardHost.querySelector<HTMLElement>(".board")!;
  const on = <E extends Event>(
    el: Element | Window,
    type: string,
    fn: (e: E) => void,
    opts?: AddEventListenerOptions
  ) => el.addEventListener(type, fn as EventListener, opts ? { ...sig, ...opts } : sig);
  on<MouseEvent>(boardDiv, "contextmenu", (e) => e.preventDefault());
  /* 试玩鼠标行程（2026-10-28）：mousemove 按棋盘 1x 像素累加欧氏距离——
     rect 已含 zoom，除以 (cols×16) 归一到 1x 口径，与录像引擎 pathPx 同量纲。
     「我的评级」路线规划轴 2026-10-29 起改用跨格次数（playCrossings，replay-core
     同款 0.5px 光栅化），行程仅留作数据面板展示 */
  const playTable = boardDiv.querySelector("table") ?? (boardDiv.querySelector("tbody")?.parentElement as HTMLTableElement | null);
  let playPathPx = 0;
  let playCrossings = 0;
  let playLastCell = -1;
  let lastMX: number | null = null;
  let lastMY: number | null = null;
  on<MouseEvent>(boardDiv, "mousemove", (e) => {
    const table = playTable;
    if (!table) return;
    const rect = table.getBoundingClientRect();
    if (!rect.width) return;
    const scale = rect.width / (cols * 16);
    const mx = (e.clientX - rect.left) / scale;
    const my = (e.clientY - rect.top) / scale;
    /* 首格点开起算（2026-11-22 张老师定）：开局前的移动不进行程/跨格——
       练习页 recordMv !started 不录 mv 同口径（事件流里开局前轨迹天然不存在）。
       未开局只跟进锚点（lastMX/lastCell 贴住当前位），开局后第一段从首击格起算 */
    if (started && lastMX !== null && lastMY !== null) {
      const seg = Math.hypot(mx - lastMX, my - lastMY);
      playPathPx += seg;
      const steps = Math.max(1, Math.ceil(seg * 2));
      let prevCell = playLastCell;
      for (let t = 0; t <= steps; t++) {
        const px = lastMX + ((mx - lastMX) * t) / steps;
        const py = lastMY + ((my - lastMY) * t) / steps;
        const cx = Math.floor(px / 16);
        const cy = Math.floor(py / 16);
        const idx = cx >= 0 && cx < cols && cy >= 0 && cy < rows ? cy * cols + cx : -1;
        if (idx < 0) {
          prevCell = -1;
          continue;
        }
        if (idx !== prevCell) {
          playCrossings++;
          prevCell = idx;
        }
      }
      playLastCell = prevCell;
    } else {
      const cx = Math.floor(mx / 16);
      const cy = Math.floor(my / 16);
      playLastCell = cx >= 0 && cx < cols && cy >= 0 && cy < rows ? cy * cols + cx : -1;
    }
    lastMX = mx;
    lastMY = my;
  });
  const eventCell = (e: { target: EventTarget | null }): number => {
    const td = (e.target as HTMLElement).closest("td");
    if (!td || !tbody.contains(td)) return -1;
    return (td.parentNode as HTMLTableRowElement).rowIndex * cols + td.cellIndex;
  };
  let leftDown = false,
    rightDown = false,
    chordDone = false;
  /* 连击手势标记（练习页同款）：comboHit＝本次按下已产生过动作（松开拔旗只放行
     空手松开）。开局保护窗改时间窗跳雷（comboShield，见对局状态区），不再有
     手势级闸门 */
  let comboHit = false;
  on<MouseEvent>(boardDiv, "mousedown", (e) => {
    if (over) return;
    const i = eventCell(e);
    if (i < 0) return;
    const m = getModes();
    /* 连击模式按下即触发（练习页同款）：左＝完整一次点击、右＝完整一次右击，
       按住滑动逐格连点（见 mouseover），松开只复位（拔旗例外，见 mouseup） */
    if (m.combo && e.button === 0) {
      leftDown = true;
      rightDown = false;
      chordDone = false;
      comboHit = false;
      onFace("ooh");
      comboLeft(i); // 按下即触发（开局保护窗内雷格由 comboLeft 内部跳过）
      return;
    }
    if (m.combo && e.button === 2) {
      if (m.nf) {
        onNfBlocked?.();
        return;
      }
      rightDown = true;
      leftDown = false;
      chordDone = false;
      comboHit = false;
      onFace("ooh");
      comboRight(i);
      return;
    }
    if (e.buttons === 3) {
      clearPress();
      pressAround(i);
      onFace("ooh");
      /* 双键手势期间另一键再按下＝新一发 chord 上膛（2026-11-10 修）：必须
         重置 chordDone，否则首击置 true 后「按住右键连点左键」/「按住左键
         连点右键」第二次起 mouseup 全走尾随分支零动作。练习页 mouseup 判据
         是 rightDown 不看 chordDone 天然连发；试玩判据带 !chordDone，就得
         在按下侧重置——2026-10-18「每次松开都触发」口径当时漏了这处同步 */
      if (e.button === 2) rightDown = true;
      else leftDown = true;
      chordDone = false;
    } else if (e.button === 0) {
      leftDown = true;
      rightDown = false;
      chordDone = false;
      pressSingle(i);
      onFace("ooh");
    } else if (e.button === 2) {
      if (m.nf) {
        // NF 模式：右键禁用（练习页口径——只抖 NF 钮反馈，无动作）
        onNfBlocked?.();
        return;
      }
      rightDown = true;
      leftDown = false;
      chordDone = false;
      cRight++;
      /* 速旗开＋点已开数字＝双击（练习页 flagWithAutoChord 口径）；否则插旗，
         插上后速旗联动 quickChordAround */
      if (m.quickFlag && state[i] === 1) {
        cRight--; // 双击口径：不计右键，计 Double
        cDouble++;
        const before = openedSafe;
        chord(i);
        if (openedSafe === before && state[i] === 1) {
          /* 预检不满足（旗数未满足/无可开格）＝走位失误：练习页不录不计——
             这里回退计数（wasted 口径与练习页「有效才计」一致） */
          cDouble--;
          cRight++;
          wRight++;
        }
      } else {
        toggleFlag(i); // 插旗即刻生效（练习页 rc 口径）；无效右键（已开格上）进 wasted
        if (m.quickFlag && state[i] === 2) quickChordAround(i);
        if (state[i] === 1) wRight++;
      }
    }
  });
  on<MouseEvent>(boardDiv, "mouseover", (e) => {
    if (over) return;
    if (e.buttons === 0 && (leftDown || rightDown)) leftDown = rightDown = chordDone = false;
    const i = eventCell(e);
    if (i < 0) return;
    const m = getModes();
    /* 连击滑动连点（练习页同款）：按住左键滑过未开格即开（开局保护窗内雷格
       在 comboLeft 内部跳过）、只按右键滑过未开格即插旗；无需按下态高亮（动作瞬时完成） */
    if (m.combo) {
      if (leftDown) {
        onFace("ooh");
        comboLeft(i, true);
      } else if (rightDown) {
        onFace("ooh");
        comboRight(i);
      }
      return;
    }
    if (e.buttons === 3) {
      if (pressCell !== null) {
        if (state[pressCell] === 0) paint(pressCell);
        pressCell = null;
      }
      pressAround(i);
      onFace("ooh");
    } else if (e.buttons === 1) {
      if (chordCells) {
        chordCells.forEach((c) => state[c] === 0 && paint(c));
        chordCells = null;
      }
      pressSingle(i);
      onFace("ooh");
    }
  });
  on<MouseEvent>(window, "mouseup", (e) => {
    if (!leftDown && !rightDown) return;
    if (over) {
      clearPress();
      leftDown = rightDown = chordDone = false;
      return;
    }
    const i = eventCell(e);
    const m = getModes();
    /* 连击松开＝纯复位（练习页同款）：配对在按下/滑过触发时已闭合。
       例外＝松开拔旗：右键在旗格上松开＝取消标记，仅空手松开放行
       （comboHit 守卫：按下插过旗不拔自己的旗） */
    if (m.combo) {
      const ui = rightDown ? i : -1;
      if (ui >= 0 && !comboHit && !m.nf && state[ui] === 2) {
        cRight++;
        state[ui] = 0;
        paint(ui);
        led("mines", flagsLeft());
        cRight--; // 拔旗不计右键（练习页松开拔旗录 rc+rr 但引擎 rr 不计右键；对齐计数）
      }
      clearPress();
      onFace("smile");
      comboGraceT0 = 0; // 开局保护随开局手势松开即刻终止（练习页 mouseup 同口径）
      leftDown = rightDown = chordDone = false;
      if (started && !over) emitStats();
      return;
    }
    clearPress();
    onFace("smile");
    if (e.button === 0) {
      if (rightDown && !chordDone) {
        chordDone = true;
        cDouble++;
        const ok = ((): boolean => {
          if (i < 0) return false;
          const before = openedSafe;
          chord(i);
          return openedSafe > before || state[i] === 1;
        })();
        if (!ok) wDouble++;
      } else if (chordDone) {
        /* 尾随松开：只闭合手势 */
      } else if (m.leftDbl && i >= 0 && state[i] === 1) {
        /* 左键单击已开数字格＝双击：「左键双击」模式专属（2026-10-29 练习页口径
           同步——从速旗移交独立开关，速旗收窄为仅右键；关掉后点数字格零动作，
           落 else 计左键 wasted，openCell 已开格守卫吞掉） */
        cDouble++;
        const before = openedSafe;
        chord(i);
        if (openedSafe === before) wDouble++;
      } else {
        cLeft++;
        if (i >= 0) openCell(i);
        else wLeft++;
      }
      leftDown = false;
    } else if (e.button === 2) {
      if (leftDown && !chordDone) {
        /* 按住左键连点右键＝连续 chord（2026-10-18 练习页口径，二十一期同步到
           试玩引擎）：每次右键松开都触发，不再只第一次 */
        chordDone = true;
        cDouble++;
        const before = openedSafe;
        if (i >= 0) chord(i);
        if (openedSafe === before) wDouble++;
      } else if (leftDown && chordDone) {
        /* 尾随松开：只闭合手势 */
      } else {
        /* rr 闭合（插旗在 mousedown 已生效，练习页 AVF 配对口径） */
      }
      rightDown = false;
    }
    if (!leftDown && !rightDown) chordDone = false;
    if (started && !over) emitStats();
  });
  on<MouseEvent>(boardDiv, "mouseleave", () => {
    clearPress();
    if (!over) onFace("smile");
  });
  /* 触屏（练习页口径：点按开格 / 长按 ≥150ms 插旗；超容差滑动取消；
      连击开＝滑动沿轨迹连开（半格步长插值防跳格），长按插旗保留不受影响） */
  let touchTimer: number | null = null,
    touchCell = -1,
    longFired = false,
    tX = 0,
    tY = 0;
  /* 连击触屏轨迹采样（练习页同款）：上一采样点（棋盘 1x 像素）+ 已滑动标记 */
  let touchMoved = false,
    touchLastX = 0,
    touchLastY = 0;
  /* 触点屏幕坐标 → 棋盘 1x 像素（touch target 恒为起始格，滑动须按坐标算格；
      渲染尺寸÷格子总数＝单格渲染尺寸，client 偏移÷单格＝1x 像素域坐标——
      不依赖 --vfz 读取，zoom 域变化自动适应） */
  const touchBoardPx = (cx: number, cy: number) => {
    const br = boardDiv.getBoundingClientRect();
    return {
      x: ((cx - br.left) / br.width) * cols * 16,
      y: ((cy - br.top) / br.height) * rows * 16,
    };
  };
  on<TouchEvent>(boardDiv, "touchstart", (e) => {
    if (over || e.touches.length !== 1) return;
    const i = eventCell(e);
    if (i < 0) return;
    touchCell = i;
    longFired = false;
    touchMoved = false;
    tX = e.touches[0].clientX;
    tY = e.touches[0].clientY;
    const bp0 = touchBoardPx(tX, tY);
    touchLastX = bp0.x;
    touchLastY = bp0.y;
    onFace("ooh");
    /* 连击开：触点不即开（让位长按插旗），点按在 touchend 开、滑动在 touchmove 连开。
       长按标雷（2026-10-29 练习页口径同步）：m.holdFlag 关＝长按零动作不挂定时器，
       时长＝m.holdDelay（100-400ms） */
    if (getModes().combo) return;
    if (!getModes().holdFlag) {
      touchTimer = null;
      return;
    }
    touchTimer = window.setTimeout(() => {
      if (over || touchCell < 0) return;
      const m = getModes();
      if (m.nf) {
        onNfBlocked?.();
        return;
      }
      longFired = true;
      cRight++;
      toggleFlag(touchCell);
      pressPaint(touchCell);
      if (m.quickFlag && state[touchCell] === 2) quickChordAround(touchCell);
    }, getModes().holdDelay);
  });
  on<TouchEvent>(boardDiv, "touchmove", (e) => {
    const t = e.changedTouches[0];
    if (!t || touchCell < 0) return;
    if (getModes().combo) {
      /* 连击滑动连开（练习页同款）：容差内不算滑动（保长按插旗）；超容差沿轨迹
         半格步长插值逐格开（快滑跳格防漏）；起始格在此补开（touchstart 不即开，
         开局保护窗内雷格由 comboLeft 内部跳过） */
      if (Math.hypot(t.clientX - tX, t.clientY - tY) <= 12) return;
      if (touchTimer) {
        window.clearTimeout(touchTimer);
        touchTimer = null;
      }
      if (over) {
        touchCell = -1;
        return;
      }
      touchMoved = true;
      /* 起始格补开（touchstart 不即开，这里是首击唯一入口）＋沿轨迹插值逐格开——
         开局保护窗内的跳雷收在 comboLeft 内部（无事件零动作），不再有手势级
         闸门（2026-10-24 与练习页同步） */
      if (state[touchCell] === 0) comboLeft(touchCell);
      {
        const bp = touchBoardPx(t.clientX, t.clientY);
        const steps = Math.max(1, Math.ceil(Math.hypot(bp.x - touchLastX, bp.y - touchLastY) / 8));
        for (let s = 1; s <= steps; s++) {
          const px = touchLastX + ((bp.x - touchLastX) * s) / steps;
          const py = touchLastY + ((bp.y - touchLastY) * s) / steps;
          const cx = (px / 16) | 0,
            cy = (py / 16) | 0;
          if (cx < 0 || cx >= cols || cy < 0 || cy >= rows) continue;
          const i = cy * cols + cx;
          if (state[i] === 0 && i !== touchCell) {
            touchCell = i;
            comboLeft(i);
          }
        }
        touchLastX = bp.x;
        touchLastY = bp.y;
      }
      return;
    }
    if (Math.hypot(t.clientX - tX, t.clientY - tY) > 12) {
      if (touchTimer) window.clearTimeout(touchTimer);
      touchTimer = null;
      touchCell = -1;
      if (!over) onFace("smile");
    }
  }, { passive: true });
  on<TouchEvent>(boardDiv, "touchend", (e) => {
    if (touchTimer) window.clearTimeout(touchTimer);
    touchTimer = null;
    onFace("smile");
    if (getModes().combo) {
      /* 连击触屏：点按在松开开格（touchstart 未即开）；滑动已在 touchmove 完成 */
      if (over || touchCell < 0) {
        touchCell = -1;
        longFired = false;
        touchMoved = false;
        return;
      }
      const i = touchCell;
      touchCell = -1;
      const moved = touchMoved;
      touchMoved = false;
      comboGraceT0 = 0; // 开局保护随抬起即刻终止（练习页 touchend 同口径）
      e.preventDefault();
      if (!moved && !longFired) comboLeft(i);
      if (started && !over) emitStats();
      return;
    }
    if (over || longFired || touchCell < 0) {
      touchCell = -1;
      longFired = false;
      return;
    }
    const i = touchCell;
    touchCell = -1;
    e.preventDefault(); // 防 touch 后合成 click 再开一格
    cLeft++;
    openCell(i);
    if (started && !over) emitStats();
  });
  /* 初始计数条 + 面板 + 全盘重置（进入/重开都从全未开的干净盘面起步——
     上局试玩或回放镜像残留的类名全部刷回 bb） */
  for (let i = 0; i < N; i++) {
    state[i] = 0;
    paint(i);
  }
  led("mines", flagsLeft());
  led("time", 0);
  emitStats();
  return {
    destroy() {
      ac.abort();
      stopTimer();
      clearPress();
    },
  };
}


export { isSentinelPx, boardVecUse, CELL_VEC_MAP, VEC_SYM_CHAR };
