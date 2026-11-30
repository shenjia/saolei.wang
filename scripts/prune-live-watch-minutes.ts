// 旁观分钟桶清理（2026-11-30）：删除 user_live_watch_minute 中 30 天前的行。
// 活跃快照只用近 7 个自然日（WHERE day >= ?），保留 30 天留足排查/回溯余量。
// 行粒度＝观众×分钟，不清理会无限增长（每观众每天最多 1440 行）。
//
// 用法（crontab 每日 03:40，见文件尾注释）：
//   env -u NODE_OPTIONS node --experimental-transform-types \
//     --import ./scripts/sync/ts-extension-loader.mjs scripts/prune-live-watch-minutes.ts
//
// 运行环境：项目根目录（.env 由 src/lib/db 读入；生产在 /home/deploy/saolei.wang）。

import { prisma } from "../src/lib/db";

/** 保留天数（+08:00 自然日序号，与写入侧同口径） */
const KEEP_DAYS = 30;

async function main() {
  const t0 = Date.now();
  const nowSec = Math.floor(t0 / 1000);
  const keepFrom = Math.floor((nowSec + 28800) / 86400) - KEEP_DAYS;
  console.log("[prune-live-watch] start, keep day >=", keepFrom);
  // 分批删（每批 ≤5 万行，短事务不长时间持锁）；直到一批删到 0 行为止
  let total = 0;
  for (let batch = 0; batch < 200; batch++) {
    const deleted = await prisma.$executeRawUnsafe(
      `DELETE FROM user_live_watch_minute WHERE day < ? LIMIT 50000`,
      keepFrom,
    );
    total += deleted;
    if (deleted < 50000) break;
  }
  console.log(`[prune-live-watch] deleted ${total} rows in ${Date.now() - t0}ms`);
  await prisma.$disconnect();
}

main().catch(async (e) => {
  console.error("[prune-live-watch] FAILED:", e);
  await prisma.$disconnect().catch(() => {});
  process.exit(1);
});

// ── crontab 配置（生产 deploy@60.205.137.210，上线部署时配置）──────────
// 每日 03:40 清理（避开 03:xx 其他任务）：
//   40 3 * * * cd /home/deploy/saolei.wang && /usr/bin/env -u NODE_OPTIONS node \
//     --experimental-transform-types \
//     --import ./scripts/sync/ts-extension-loader.mjs scripts/prune-live-watch-minutes.ts \
//     >> /home/deploy/logs/prune-live-watch.log 2>&1
