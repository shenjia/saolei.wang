/**
 * NF 纪录动态存量回填（2026-12-25 张老师需求，9368ff3e 上线后配套）。
 *
 * 对每个「有 NF 过审成绩」的 (user, level) 对，调用 syncRecordNewsChain 全量重放
 * flag 链 + NF 链：补发缺失的 NF 纪录动态（details.nf=1）、同盘双破打 nfm 标、
 * 顺带对齐历史 flag 链 or/cr。幂等可重跑（重放=期望集比对，已有行不重写）。
 *
 * 用法：env -u NODE_OPTIONS npx tsx scripts/backfill-nfnews.ts [起始偏移]
 * 仅本地/维护窗口跑；生产跑之前先按慢查询三道闸评估（news 表 user+type 有索引，
 * 单用户查询量小，逐用户重放不走大表扫描）。
 */
import { PrismaClient, Prisma } from "@prisma/client";import { syncRecordNewsChain } from "../src/lib/review";

type Tx = Prisma.TransactionClient;

const prisma = new PrismaClient();
const LEVELS = ["beg", "int", "exp"] as const;
const CONCURRENCY = 6;

async function main() {
  const offset = Number(process.argv[2] ?? 0) || 0;
  // ① 收集 (user, level) 对：只处理 NF 表里有行的组合
  const pairs: { uid: number; lv: (typeof LEVELS)[number] }[] = [];
  for (const lv of LEVELS) {
    const rows = await prisma.$queryRaw<{ uid: bigint }[]>`
      SELECT DISTINCT user uid FROM video_scores_${Prisma.raw(lv)}_nf
    `; // lv 来自常量白名单，无注入
    for (const r of rows) pairs.push({ uid: Number(r.uid), lv });
  }
  pairs.sort((a, b) => a.uid - b.uid || LEVELS.indexOf(a.lv) - LEVELS.indexOf(b.lv));
  const todo = pairs.slice(offset);
  console.log(`total pairs=${pairs.length}, running from offset=${offset} -> ${todo.length}`);

  const before = await prisma.$queryRaw<{ c: bigint }[]>`
    SELECT
      (SELECT COUNT(*) FROM news WHERE type=20 AND details_data LIKE '%"nf":1%') c`;
  console.log(`nf news rows before: ${Number(before[0].c)}`);

  // ② 逐对重放（有限并发；单对查询都是 user 索引小查询，互不依赖可并行）
  let done = 0;
  let fail = 0;
  const queue = [...todo];
  async function worker(w: number) {
    for (;;) {
      const item = queue.shift();
      if (!item) return;
      try {
        await syncRecordNewsChain(prisma as unknown as Tx, item.uid, item.lv);
      } catch (e) {
        fail++;
        console.error(`FAIL uid=${item.uid} lv=${item.lv}:`, e instanceof Error ? e.message : e);
      }
      done++;
      if (done % 200 === 0) console.log(`progress ${done}/${todo.length} (fail=${fail})`);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, (_, i) => worker(i)));

  const after = await prisma.$queryRaw<{ nf: bigint; nfm: bigint }[]>`
    SELECT
      (SELECT COUNT(*) FROM news WHERE type=20 AND details_data LIKE '%"nf":1%') nf,
      (SELECT COUNT(*) FROM news WHERE type=20 AND details_data LIKE '%"nfm":1%') nfm`;
  console.log(`done pairs=${done} fail=${fail}`);
  console.log(`nf news rows after: ${Number(after[0].nf)}, nfm rows: ${Number(after[0].nfm)}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .then(() => prisma.$disconnect());
