// DOMS 模块正确性验证（2026-12-02）：真实盘面（本地库抽样 200 盘，含 F/X 含旗编码）
// 不变量：① 0 < doms ≤ zini（贪心是合法策略，精确最优不会更差）② doms ≤ board_3bv 非强制但实测恒成立
// 运行：node_modules/.bin/jiti scripts/doms-verify.ts（cwd=仓库根，DOMS 默认取 bin/doms）
import { readFileSync } from "fs";
import { solveMinClicks } from "../src/lib/doms";
import { calZini } from "../src/lib/zini";

const SIZE: Record<string, [number, number]> = { beg: [8, 8], int: [16, 16], exp: [30, 16] };

async function main() {
  const lines = readFileSync("/tmp/doms_sample_exp.tsv", "utf8").trim().split("\n");
  let ok = 0, fail = 0;
  const ratios: number[] = [];
  const t0 = Date.now();
  for (const line of lines) {
    const [id, level, board] = line.split("\t");
    const [w, h] = SIZE[level];
    if (board.length !== w * h) { console.log(`SKIP ${id} ${level} 长度不符 ${board.length}`); continue; }
    const doms = await solveMinClicks(board, w, h);
    const zini = calZini(board, w, h);
    if (doms === null) { console.log(`NULL ${id} ${level}`); fail++; continue; }
    if (doms > zini || doms <= 0) { console.log(`BAD  ${id} ${level} doms=${doms} zini=${zini}`); fail++; continue; }
    ratios.push(doms / zini);
    ok++;
  }
  const avg = ratios.reduce((a, b) => a + b, 0) / ratios.length;
  console.log(`\nOK=${ok} FAIL=${fail}  doms/zini 均值=${avg.toFixed(3)} min=${Math.min(...ratios).toFixed(3)} max=${Math.max(...ratios).toFixed(3)}  耗时=${Date.now() - t0}ms`);
}
void main();
