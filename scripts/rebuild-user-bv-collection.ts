// user_bv_collection 全量重建（幂等，对账/回填用）——2026-12-15 BV 收集榜落盘改版配套
// 用法：env -u NODE_OPTIONS node --experimental-transform-types \
//   --import ./scripts/sync/ts-extension-loader.mjs scripts/rebuild-user-bv-collection.ts
// ⚠️ 生产避峰守卫（同 scripts/rebuild-site-bv-best.ts / scripts/sync/rebuild-user-stnb.ts
//   判例）：生产环境 + 高峰时段（本地 14-17 点）拒绝执行——全表 DELETE+INSERT 与前台
//   抢资源；低峰期运行，或加 --off-peak-ok 显式放行。本地库不受限。
import { existsSync } from "fs";
import { rebuildUserBvCollection } from "../src/lib/userbvcollection";
import { prisma } from "../src/lib/db";

const isProd =
  existsSync("/home/deploy/saolei.wang/.env") ||
  !/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "");
const hour = new Date().getHours();
if (isProd && hour >= 14 && hour < 17 && !process.argv.includes("--off-peak-ok")) {
  console.error(
    `[避峰守卫] 当前 ${hour} 点处于生产高峰期（14-17 点），拒绝执行 user_bv_collection 全量重建。` +
      `请在低峰期运行，或确认无碍后加 --off-peak-ok 放行。`
  );
  process.exit(1);
}

const t0 = Date.now();
const { rows } = await rebuildUserBvCollection();
console.log(`user_bv_collection 重建完成：${rows} 行（混合+NF 双池），耗时 ${Date.now() - t0}ms`);

// 抽样对账：随机 5 个用户与实时聚合逐值比对（口径 = 原 fetchBvCollection 聚合）
const sample = await prisma.$queryRaw<{ user: bigint }[]>`
  SELECT user FROM user_bv_collection WHERE nf = 0 ORDER BY RAND() LIMIT 5`;
for (const s of sample) {
  const uid = s.user;
  const live = await prisma.$queryRaw<
    { beg: number; inter: number; exp: number }[]
  >`
    SELECT
      COUNT(DISTINCT CASE WHEN v.level = 'beg' AND vi.board_3bv >= 2 THEN vi.board_3bv END) AS beg,
      COUNT(DISTINCT CASE WHEN v.level = 'int' AND vi.board_3bv >= 30 THEN vi.board_3bv END) AS inter,
      COUNT(DISTINCT CASE WHEN v.level = 'exp' AND vi.board_3bv >= 100 THEN vi.board_3bv END) AS exp
    FROM video v JOIN video_info vi ON vi.id = v.id
    WHERE v.user = ${uid} AND v.status = 20`;
  const row = await prisma.$queryRaw<
    { beg: number; inter: number; exp: number; total: number; exp_time: bigint }[]
  >`
    SELECT beg, inter, exp, total, exp_time FROM user_bv_collection WHERE user = ${uid} AND nf = 0`;
  const l = live[0];
  const r = row[0];
  const ok = r && Number(l.beg) === r.beg && Number(l.inter) === r.inter && Number(l.exp) === r.exp;
  console.log(
    `user=${uid}: 表(beg=${r?.beg},inter=${r?.inter},exp=${r?.exp},total=${r?.total}) ` +
      `实时(beg=${l.beg},inter=${l.inter},exp=${l.exp}) ${ok ? "✓ 一致" : "✗ 不一致（需排查）"}`
  );
}
await prisma.$disconnect();
