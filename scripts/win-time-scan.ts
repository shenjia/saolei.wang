// 全站扫描：video_info.real_time vs 胜局事件毫秒（2026-12-22 张老师定口径「成绩＝胜局
// 事件毫秒」）。real_time 存量有三路来源：旧站 MSSQL score（2026-09-26 批量）、
// 2026-10-30 recalc 的「事件流末端」、上传解析——与胜局事件毫秒均有错位形态
// （判例 270417 胜局 77.07/库 77.07/尾 80.30；119764 库 37.51 无对应事件；
// 134808 库 10.47=最后 mv）。本脚本只扫描产出差异清单，不写库。
// 用法（在仓库根目录跑，videos/ 路径取 cwd）：
//   env -u NODE_OPTIONS node --experimental-transform-types \
//     --import ./scripts/sync/ts-extension-loader.mjs scripts/win-time-scan.ts \
//     [--out=/tmp/win-time.tsv] [--sample=N] [--from=ID] [--to=ID] [--quiet]
// 输出 TSV（差异行）：id\tlevel\tnoflag\tuser\tstatus\told_rt\twin_ms\tdelta\tfilepath
// winMs=null（败局/解析失败/文件缺失）跳过不计入差异。
import { readFileSync, appendFileSync } from "fs";
import { prisma } from "../src/lib/db";
import { avfToRawvf } from "../src/lib/avf";
import { mvfToRawvfBest } from "../src/lib/mvf-best";
import { rmvToRawvf } from "../src/lib/rmv";
import { evfToRawvf } from "../src/lib/evf";
import { formatRawvf } from "../src/lib/rawvf";

const outArg = process.argv.find((a) => a.startsWith("--out="));
const sampleArg = process.argv.find((a) => a.startsWith("--sample="));
const fromArg = process.argv.find((a) => a.startsWith("--from="));
const toArg = process.argv.find((a) => a.startsWith("--to="));
const quiet = process.argv.includes("--quiet");
const OUT = outArg ? outArg.slice("--out=".length) : "/tmp/win-time.tsv";

type Row = {
  id: bigint;
  level: string;
  user: bigint;
  status: number;
  filepath: string;
  real_time: number;
  noflag: number;
};

function parseToRawvf(buf: Uint8Array, ext: string): string[] | null {
  try {
    return ext === "avf"
      ? avfToRawvf(buf)
      : ext === "mvf"
        ? (mvfToRawvfBest(buf)?.lines ?? null)
        : ext === "rmv"
          ? rmvToRawvf(buf)
          : ext === "evf"
            ? evfToRawvf(buf)
            : null;
  } catch {
    return null;
  }
}

let scanned = 0;
let missing = 0;
let parseFail = 0;
let noWin = 0;
let diffCount = 0;
let cursor = fromArg ? Number(fromArg.slice("--from=".length)) : 0;
const toId = toArg ? Number(toArg.slice("--to=".length)) : Number.MAX_SAFE_INTEGER;
const PAGE = 2000;

const t0 = Date.now();
for (;;) {
  const rows = await prisma.$queryRawUnsafe<Row[]>(
    `SELECT v.id, v.level, v.user, v.status, i.filepath, i.real_time, i.noflag
       FROM video v JOIN video_info i ON i.id = v.id
      WHERE i.id > ? AND i.id <= ? AND i.real_time > 0
      ORDER BY i.id ASC LIMIT ${PAGE}`,
    cursor,
    toId,
  );
  if (!rows.length) break;
  for (const r of rows) {
    cursor = Number(r.id);
    if (sampleArg) {
      const n = Number(sampleArg.slice("--sample=".length));
      if (scanned >= n) {
        cursor = toId; // 结束外层
        break;
      }
    }
    let winMs: number | null = null;
    let fp = "";
    try {
      fp = `videos${r.filepath}`;
      const buf = readFileSync(fp);
      const ext = (r.filepath.split(".").pop() ?? "").toLowerCase();
      const lines = parseToRawvf(new Uint8Array(buf), ext);
      if (!lines) {
        parseFail++;
        continue;
      }
      winMs = formatRawvf(lines).winMs;
    } catch {
      missing++;
      continue;
    }
    scanned++;
    if (winMs == null || winMs <= 0) {
      noWin++;
      continue;
    }
    if (winMs !== r.real_time) {
      diffCount++;
      const line = `${r.id}\t${r.level}\t${r.noflag}\t${r.user}\t${r.status}\t${r.real_time}\t${winMs}\t${winMs - r.real_time}\t${r.filepath}\n`;
      if (!quiet) process.stdout.write(line);
      appendFileSync(OUT, line);
    }
  }
  if (cursor >= toId || (sampleArg && scanned >= Number(sampleArg.slice("--sample=".length)))) break;
  if (!quiet && scanned % 20000 < PAGE)
    console.error(`进度 id<=${cursor} 扫描=${scanned} 差异=${diffCount} 缺文件=${missing} 解析失败=${parseFail} 无胜局=${noWin} ${((Date.now() - t0) / 1000).toFixed(0)}s`);
}

console.error(`== 扫描完成 ==`);
console.error(`扫描 ${scanned} 条（范围 id>${fromArg ? fromArg.slice(7) : 0}..${toId === Number.MAX_SAFE_INTEGER ? "末" : toId}）`);
console.error(`缺文件 ${missing} / 解析失败 ${parseFail} / 无胜局(败局或异常) ${noWin}`);
console.error(`real_time ≠ 胜局毫秒：${diffCount} 条 → ${OUT}`);
await prisma.$disconnect();
