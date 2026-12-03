// 存量回填 video_info.finished_time（2026-12-03 张老师需求：录像完成时间全量落库）。
// 按 video_info.filepath 只读文件头前 300 字节，经 src/lib/videofile.ts:extractFinishedTime
// 提取「对局完成时刻」落库——与上传/同步管线同一函数同一口径。
//
// 口径：
//   · EVF v0.4 头 u64 结束时间戳；MVF 头开局墙钟（按 +08:00）+ real_time；RMV 明文 TIMESTAMP + real_time
//   · AVF（Arbiter）头不写时间戳（全库 100% 空）→ 保持 NULL，不杜撰
//   · 合法性：完成时刻 ≤ 上传时刻 + 60min（钟差容差），否则视为头不可信记 invalid，保持 NULL
//   · finished_time 已有值且 --force 未开 → 跳过（幂等增量）
//
// 用法（生产机 /home/deploy/saolei.wang，需先载入 .env 的 DATABASE_URL）：
//   set -a && source .env && set +a
//   env -u NODE_OPTIONS node --experimental-transform-types \
//     --import ./scripts/sync/ts-extension-loader.mjs scripts/backfill-finished-time.ts [--dry-run] [--force] [--limit=N] [--batch=N]
// --dry-run 只统计不写库（上生产前先看覆盖率）；--batch 每批 UPDATE 条数（默认 2000，批间 sleep 200ms）。

import { existsSync, statSync, readFileSync } from "fs";
import { openSync, readSync, closeSync } from "fs";
import path from "path";
import { prisma } from "../src/lib/db";
import { extractFinishedTime } from "../src/lib/videofile";

const arg = (name: string) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.split("=").slice(1).join("=") : undefined;
};
const DRY = process.argv.includes("--dry-run");
const FORCE = process.argv.includes("--force");
const LIMIT = Number(arg("limit") ?? 0) || 0;
const BATCH = Number(arg("batch") ?? 2000) || 2000;
const REPO = process.cwd();
const VIDEOS = path.join(REPO, "videos");
const HEAD_BYTES = 300;

interface Row {
  id: bigint;
  filepath: string | null;
  real_time: number;
  create_time: bigint;
  software: string | null;
}

/** 只读文件头 HEAD_BYTES 字节 */
function readHead(p: string): Buffer | null {
  let fd: number;
  try {
    fd = openSync(p, "r");
  } catch {
    return null;
  }
  try {
    const buf = Buffer.alloc(HEAD_BYTES);
    const n = readSync(fd, buf, 0, HEAD_BYTES, 0);
    return buf.subarray(0, n);
  } finally {
    closeSync(fd);
  }
}

async function main() {
  const where = FORCE ? `` : `AND i.finished_time IS NULL`;
  const limSql = LIMIT > 0 ? `LIMIT ${LIMIT}` : ``;
  const rows: Row[] = (await prisma.$queryRawUnsafe(
    `SELECT i.id, i.filepath, i.real_time, i.create_time, i.software
       FROM saolei.video v JOIN saolei.video_info i ON i.id = v.id
      WHERE i.filepath IS NOT NULL AND i.filepath != '' ${where}
      ORDER BY i.id ASC ${limSql}`
  )) as Row[];
  console.log(`待处理 ${rows.length} 条（dry-run=${DRY} force=${FORCE} limit=${LIMIT || "无"} batch=${BATCH}）`);

  const byExt = new Map<string, { total: number; ok: number; null: number; invalid: number; missing: number }>();
  const bump = (k: string, f: "total" | "ok" | "null" | "invalid" | "missing") => {
    const o = byExt.get(k) ?? { total: 0, ok: 0, null: 0, invalid: 0, missing: 0 };
    o[f]++;
    byExt.set(k, o);
  };
  let done = 0, ok = 0, pending: { id: bigint; v: bigint }[] = [];
  const samples: string[] = [];
  const t0 = Date.now();

  const flush = async () => {
    if (pending.length === 0 || DRY) { pending = []; return; }
    // 分批 CASE 原子更新：一批一条语句，避免 41 万条单行 UPDATE 刷慢日志
    const ids = pending.map((p) => p.id);
    const cases = pending.map((p) => `WHEN ${p.id} THEN ${p.v}`).join(" ");
    await prisma.$executeRawUnsafe(
      `UPDATE saolei.video_info SET finished_time = CASE id ${cases} END WHERE id IN (${ids.join(",")})`
    );
    pending = [];
    await new Promise((r) => setTimeout(r, 200));
  };

  for (const r of rows) {
    const rel = r.filepath as string;
    const ext = path.extname(rel).slice(1).toLowerCase() || "(none)";
    bump(ext, "total");
    const p = path.join(VIDEOS, rel.replace(/^\//, ""));
    if (!existsSync(p) || !statSync(p).isFile()) { bump(ext, "missing"); }
    else {
      const head = readHead(p);
      const uploadMs = Number(r.create_time) * 1000;
      // 上限用上传时刻 +60min（函数内 FINISHED_CLOCK_TOLERANCE_MS 同口径）：「头不携带」与「头不可信」都返回 null。
      // 为区分两者用于统计，先用远期上限取原始值，再做同一个校验（上限取整数且不溢出）。
      const raw = extractFinishedTime(head ?? Buffer.alloc(0), ext, r.real_time, uploadMs);
      if (raw === null) {
        const rawAny = extractFinishedTime(head ?? Buffer.alloc(0), ext, r.real_time, 4102444800000); // 2100-01-01
        bump(ext, rawAny === null ? "null" : "invalid");
      } else {
        bump(ext, "ok");
        ok++;
        pending.push({ id: r.id, v: BigInt(raw) });
        if (samples.length < 12 && ext !== "evf") samples.push(`${r.id} ${ext} ${rel} → ${new Date(raw).toISOString()}`);
      }
    }
    done++;
    if (pending.length >= BATCH) await flush();
    if (done % 20000 === 0) console.log(`  ${done}/${rows.length} 用时 ${((Date.now() - t0) / 60000).toFixed(1)}min（ok=${ok}）`);
  }
  await flush();

  console.log(`\n按扩展名统计（${DRY ? "dry-run 未写库" : "已写库"}）：`);
  console.log("ext      total      ok   null  invalid  missing   覆盖率");
  for (const [k, o] of [...byExt.entries()].sort((a, b) => b[1].total - a[1].total)) {
    const cov = o.total ? ((o.ok / o.total) * 100).toFixed(1) : "0.0";
    console.log(`${k.padEnd(8)} ${String(o.total).padStart(7)} ${String(o.ok).padStart(7)} ${String(o.null).padStart(6)} ${String(o.invalid).padStart(8)} ${String(o.missing).padStart(8)}   ${cov}%`);
  }
  console.log(`\n完成：可落库 ${ok}，用时 ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  if (samples.length) console.log("样本：\n  " + samples.join("\n  "));
  await prisma.$disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
