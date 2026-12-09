// DOMS 精确最少点击数（2026-12-02 引入，替换 Greedy ZiNi 估计）
//
// qqwref/doms（Deterministically Optimal Minesweeper Solver）：已知全部雷位时，
// 前沿 DP + 支配剪枝求拆完一盘的精确最少点击数（左键/右键/chord 各计 1）。
// 与 ZiNi（贪心估计）的关系：DOMS ≤ ZiNi 恒成立（贪心是合法策略之一，精确最优
// 不会更差）；官方基准 3000 盘高级 DOMS/3BV 均值 0.663。
//
// 集成形态：单文件 C++17 编译产物（bin/doms），本模块以子进程调用、解析 stdout
// 的 "Optimal clicks: N"。实测单盘高级 ~8ms CPU，主要成本是进程 spawn。
//
// ⚠️ CPU 保护（张老师 2026-12-02 指令「不要把 CPU 撑爆」）：
//   ① 全局并发闸 DOMS_GATE（默认 2，env DOMS_CONCURRENCY 可调）——上传链路、
//      回填脚本等全部调用方共享同一闸，任意时刻最多 2 个求解进程；
//      ⚠️ 本闸的排队等待不计入下方 8s 超时——调用方越多、闸越容易占满后
//      相互拖累，故不再对外暴露现算端点（/api/doms 已于 2026-12-09 下线）；
//   ② 每盘 timeout 8s（算法精确但最坏指数级，异常高连通盘可能爆——超时杀进程
//      返回 null，调用方按「无值」降级）；
//   ③ 二进制缺失时静默降级返回 null（记一次日志），全站功能不受影响。
//
// 二进制位置：env DOMS_BIN 优先（生产 .env 配 /home/deploy/bin/doms——仓库 bin/
// 不在 deploy rsync 排除清单里，放仓库内会被 --delete 抹掉），缺省 <cwd>/bin/doms
// （本地 dev）。编译：g++/clang++ -std=c++17 -O3 -DNDEBUG -pthread。
//
// 输入格式：命令行传 MBF hex（空格分隔的两字符十六进制字节串）——
// [宽, 高, 雷数hi, 雷数lo, (x=列, y=行)...]，x/y 均 0 起。

import { execFile } from "child_process";
import { existsSync } from "fs";
import path from "path";

const TIMEOUT_MS = 8000;
const MAX_CONCURRENT = Math.max(1, parseInt(process.env.DOMS_CONCURRENCY ?? "2", 10) || 2);

let running = 0;
const waiters: (() => void)[] = [];

async function withGate<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= MAX_CONCURRENT) await new Promise<void>((resolve) => waiters.push(resolve));
  running++;
  try {
    return await fn();
  } finally {
    running--;
    waiters.shift()?.();
  }
}

let missingLogged = false;

function domsBin(): string | null {
  const p = process.env.DOMS_BIN || path.join(process.cwd(), "bin", "doms");
  if (existsSync(p)) return p;
  if (!missingLogged) {
    missingLogged = true;
    console.warn(`[doms] 求解器二进制不存在（${p}），min_clicks 降级为 null——本地编译 bin/doms 或配置 DOMS_BIN`);
  }
  return null;
}

/**
 * 纯雷位盘面串 → MBF hex 入参。雷格判定兼容 video_info.board 的含旗编码
 * （`*`=雷、`F`=雷+玩家旗，见 lib/videoflags.ts）；数字/空格/`X`（错旗）均非雷。
 * @returns null＝盘面非法（长度不符/宽高越界/无雷/全雷）
 */
export function boardToMbfHex(board: string, width: number, height: number): string | null {
  if (width < 1 || height < 1 || width > 255 || height > 255) return null;
  if (board.length !== width * height) return null;
  const bytes: number[] = [width, height, 0, 0]; // 雷数后补
  let mines = 0;
  for (let i = 0; i < board.length; i++) {
    const ch = board.charCodeAt(i);
    if (ch === 42 /* * */ || ch === 70 /* F */) {
      bytes.push(i % width, (i / width) | 0);
      mines++;
    }
  }
  if (mines === 0 || mines >= width * height || mines > 65535) return null;
  bytes[2] = (mines >> 8) & 0xff;
  bytes[3] = mines & 0xff;
  return bytes.map((b) => b.toString(16).padStart(2, "0")).join(" ");
}

/**
 * 求一盘局面的 DOMS 精确最少点击数。
 * @returns 正整数；求解失败/超时/二进制缺失/盘面非法 → null（调用方降级处理）
 */
export function solveMinClicks(board: string, width: number, height: number): Promise<number | null> {
  const hex = boardToMbfHex(board, width, height);
  if (hex === null) return Promise.resolve(null);
  const bin = domsBin();
  if (!bin) return Promise.resolve(null);
  return withGate(
    () =>
      new Promise<number | null>((resolve) => {
        execFile(
          bin,
          [hex, "--count-only"],
          { timeout: TIMEOUT_MS, maxBuffer: 1024 * 1024 },
          (err, stdout) => {
            if (err) {
              // 超时/崩溃/退出码非 0——指数爆炸盘兜底，不阻断主流程
              console.warn(`[doms] 求解失败（${width}x${height}，${err.killed ? "超时" : err.message}）`);
              resolve(null);
              return;
            }
            const m = /Optimal clicks: (\d+)/.exec(stdout);
            resolve(m ? parseInt(m[1], 10) : null);
          }
        );
      })
  );
}
