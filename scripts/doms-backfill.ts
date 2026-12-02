// DOMS min_clicks 存量回填（2026-12-02，配合 triageVideo 上传链路现算）
//
// 扫描 video_info.min_clicks IS NULL 且 board 非空的录像，逐盘调 DOMS 求解器
// （lib/doms.ts：全局并发闸 + 8s 超时）算精确最少点击数并落库。
//
// 运行（cwd=仓库根）：
//   node_modules/.bin/jiti scripts/doms-backfill.ts [--conc 4] [--limit 1000]
//   --conc   求解并发（默认 2；即 DOMS_CONCURRENCY，必须在 import 前生效）
//   --limit  本次最多处理盘数（默认不限）
//
// 断点续跑：已落库的行不再命中 NULL 筛选；求解失败/尺寸异常的行保持 NULL，
// 重跑会重试一次（量级小，无妨）。单 run 内按 id 游标前进，失败行不卡批。
// CPU 占用：每并发槽一个单线程求解进程，--conc 2 约两个核，随时 Ctrl-C 安全。

const argv = process.argv.slice(2);
const argVal = (k: string) => {
  const i = argv.indexOf(k);
  return i >= 0 ? argv[i + 1] : undefined;
};
if (argVal("--conc")) process.env.DOMS_CONCURRENCY = argVal("--conc")!;
const LIMIT = parseInt(argVal("--limit") ?? "0", 10) || 0;

import { prisma } from "../src/lib/db";
import { solveMinClicks } from "../src/lib/doms";
import { BOARD_SIZE } from "../src/lib/config";

const BATCH = 500;

async function main() {
  // 注意：根 tsconfig target=ES2017，BigInt 字面量（0n）在 CI type-check 会挂，必须用 BigInt(0)
  let cursor = BigInt(0);
  let done = 0, ok = 0, fail = 0, skip = 0;
  const t0 = Date.now();
  for (;;) {
    const rows = await prisma.$queryRaw<{ id: bigint; board: string; level: string }[]>`
      SELECT vi.id, vi.board, v.level
      FROM video_info vi JOIN video v ON v.id = vi.id
      WHERE vi.min_clicks IS NULL AND vi.board <> '' AND vi.id > ${cursor}
      ORDER BY vi.id LIMIT ${BATCH}`;
    if (rows.length === 0) break;
    for (const r of rows) {
      cursor = r.id;
      const size = BOARD_SIZE[r.level as keyof typeof BOARD_SIZE];
      if (!size || r.board.length !== size.x * size.y) {
        skip++;
        continue;
      }
      const v = await solveMinClicks(r.board, size.x, size.y);
      if (v !== null && v > 0) {
        await prisma.videoInfo.update({ where: { id: r.id }, data: { minClicks: v } });
        ok++;
      } else fail++;
      done++;
      if (done % 500 === 0) {
        const el = (Date.now() - t0) / 1000;
        console.log(`[doms-backfill] ${done} 盘（OK ${ok} / 失败 ${fail} / 跳过 ${skip}） ${(done / el).toFixed(0)} 盘/s`);
      }
      if (LIMIT > 0 && done >= LIMIT) break;
    }
    if (LIMIT > 0 && done >= LIMIT) break;
  }
  const el = (Date.now() - t0) / 1000;
  console.log(`[doms-backfill] 完成：共 ${done} 盘（OK ${ok} / 失败 ${fail} / 跳过 ${skip}），耗时 ${el.toFixed(0)}s`);
  await prisma.$disconnect();
}

void main();
