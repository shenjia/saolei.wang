// site_bv_best 全量重建（幂等，对账/回填用）——2026-12-15 落盘改版配套
// 用法：env -u NODE_OPTIONS node --experimental-transform-types \
//   --import ./scripts/sync/ts-extension-loader.mjs scripts/rebuild-site-bv-best.ts
// ⚠️ 生产避峰守卫（同 scripts/sync/rebuild-user-stnb.ts 判例）：生产环境 + 高峰时段
//   （本地 14-17 点）拒绝执行——全表 DELETE+INSERT 与前台抢资源；低峰期运行，
//   或加 --off-peak-ok 显式放行。本地库不受限。
import { existsSync } from "fs";
import { rebuildSiteBvBest } from "../src/lib/site-bv-best";
import { prisma } from "../src/lib/db";

const isProd =
  existsSync("/home/deploy/saolei.wang/.env") ||
  !/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "");
const hour = new Date().getHours();
if (isProd && hour >= 14 && hour < 17 && !process.argv.includes("--off-peak-ok")) {
  console.error(
    `[避峰守卫] 当前 ${hour} 点处于生产高峰期（14-17 点），拒绝执行 site_bv_best 全量重建。` +
      `请在低峰期运行，或确认无碍后加 --off-peak-ok 放行。`
  );
  process.exit(1);
}

const t0 = Date.now();
const { rows } = await rebuildSiteBvBest();
console.log(`site_bv_best 重建完成：${rows} 行，耗时 ${Date.now() - t0}ms`);

// 抽样对账：每级别打印 top3 纪录格（与全站纪录曲线口径人工比对用）
const sample = await prisma.$queryRaw<
  { level: string; bv: number; time_ms: number; time_vid: bigint; bvs: number; bvs_vid: bigint; stnb: number; stnb_vid: bigint }[]
>`SELECT level, bv, time_ms, time_vid, bvs, bvs_vid, stnb, stnb_vid FROM site_bv_best
  WHERE (level, bv) IN (('beg',10),('beg',54),('int',30),('int',133),('exp',100),('exp',271))
  ORDER BY level, bv`;
for (const r of sample) {
  console.log(
    `${r.level} 3BV=${r.bv}: time=${r.time_ms}ms vid=${r.time_vid} | bvs=${r.bvs} vid=${r.bvs_vid} | stnb=${r.stnb} vid=${r.stnb_vid}`
  );
}
await prisma.$disconnect();
