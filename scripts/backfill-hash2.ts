// 存量回填 video.hash2（2026-12-03 张老师需求）：按 video_info.filepath 读文件，
// 现算 sha256 hex 前 96 位（前 24 个 hex 字符）落 video.hash2；NULL 行全部补齐。
//
// 口径与上传/同步/修补管线一致（src/lib/videofile.ts:sha256Head96）：
//   hash2 = sha256(文件字节) hex 的 slice(0, 24)
// 边界处理：
//   · 文件缺失（本地 dev 不带全量文件 / 历史丢失）→ 跳过记数，行保持 NULL，可重跑补
//   · filepath 为空（2008 残留 /Video/% 旧路径）→ 跳过记数，行保持 NULL
//   · hash2 已有值且 --force 未开 → 跳过（幂等增量）
//   · DB 更新失败 → 记 /tmp/backfill-hash2-fail.jsonl，不中断整轮
//
// 用法（生产机 /home/deploy/saolei.wang，需先载入 .env 的 DATABASE_URL）：
//   set -a && source .env && set +a
//   env -u NODE_OPTIONS node --experimental-transform-types \
//     --import ./scripts/sync/ts-extension-loader.mjs scripts/backfill-hash2.ts [--force] [--limit=N]
// 本地试跑同上（本地 videos/ 不全，缺失按跳过计）。

import { createReadStream, existsSync, statSync } from "fs";
import path from "path";
import { appendFileSync } from "fs";
import { createHash } from "crypto";
import { prisma } from "../src/lib/db";

const arg = (name: string) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.split("=").slice(1).join("=") : undefined;
};
const FORCE = process.argv.includes("--force");
const LIMIT = Number(arg("limit") ?? 0) || 0;
const REPO = process.cwd();
const VIDEOS = path.join(REPO, "videos");
const FAIL_LOG = "/tmp/backfill-hash2-fail.jsonl";

interface Row {
  id: bigint;
  filepath: string | null;
}

/** 流式 sha256（录像单文件 ≤500KB，createReadStream 只是统一习惯） */
const sha256HexOf = (p: string) =>
  new Promise<string>((resolve, reject) => {
    const h = createHash("sha256");
    createReadStream(p).on("data", (d) => h.update(d)).on("end", () => resolve(h.digest("hex"))).on("error", reject);
  });

async function main() {
  // 只取需要回填的行：hash2 为空（--force 时全量重算 NULL 行以外也重刷）
  const where = FORCE ? `` : `AND v.hash2 IS NULL`;
  const limSql = LIMIT > 0 ? `LIMIT ${LIMIT}` : ``;
  const rows: Row[] = (await prisma.$queryRawUnsafe(
    `SELECT v.id, i.filepath
       FROM saolei.video v JOIN saolei.video_info i ON i.id = v.id
      WHERE i.filepath IS NOT NULL AND i.filepath != '' ${where}
      ORDER BY v.id ASC ${limSql}`
  )) as Row[];
  console.log(`待回填 ${rows.length} 条（--force=${FORCE}，--limit=${LIMIT || "无"}）`);

  let done = 0, ok = 0, missing = 0, emptyPath = 0, failed = 0;
  const t0 = Date.now();
  const queue = rows.slice();
  // 并发 8：IO 密集读文件，与 phasec-audit 同档
  const CONC = 8;
  async function worker() {
    for (;;) {
      const r = queue.shift();
      if (!r) return;
      const rel = r.filepath as string;
      try {
        if (!rel) { emptyPath++; }
        else {
          // filepath 带前导斜杠（/YYYY/MM/DD/<md5>.<ext>）；2008 残留 /Video/% 老路径本地无文件按缺失计
          const p = path.join(VIDEOS, rel.replace(/^\//, ""));
          if (!existsSync(p) || !statSync(p).isFile()) {
            missing++;
          } else {
            const hash2 = (await sha256HexOf(p)).slice(0, 24);
            await prisma.$executeRawUnsafe(`UPDATE saolei.video SET hash2 = ? WHERE id = ?`, hash2, r.id);
            ok++;
          }
        }
      } catch (e) {
        failed++;
        try {
          appendFileSync(FAIL_LOG, JSON.stringify({ id: r.id.toString(), filepath: rel, err: e instanceof Error ? e.message : String(e) }) + "\n");
        } catch { /* 日志失败不阻断 */ }
      }
      done++;
      if (done % 20000 === 0) {
        console.log(`  ${done}/${rows.length} 用时 ${((Date.now() - t0) / 60000).toFixed(1)}min（ok=${ok} 缺失=${missing} 失败=${failed}）`);
      }
    }
  }
  await Promise.all(Array.from({ length: CONC }, () => worker()));

  console.log(`完成：回填 ${ok}，文件缺失 ${missing}，空路径 ${emptyPath}，失败 ${failed}${failed ? `（详见 ${FAIL_LOG}）` : ""}，用时 ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  await prisma.$disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
