// 库 vs 盘差集审计（2026-12-06 张老师需求）：11 月 19 条已入库录像文件静默丢失
// （353362~354877，2026-11-08 北京权威拆机迁移窗口遗留，12-06 巡检经 Winston2 404 发现）
// 暴露了「文件丢了没人知道」的监控空洞——本脚本每日对账，防再发。
//
// 口径：
//   · 库侧 = video(status<>0) JOIN video_info.filepath（屏蔽 0 不对账——其文件本就不在前台）
//   · 盘侧 = videos/ 全量递归（排除 2008 旧结构 /Video/ 大写目录，含 .avf/.evf/.mvf/.rmv 等）
//   · missing = 库有盘无（严重：前台下载/回放 404）→ exit 2 告警
//   · orphan  = 盘有库无（含已物理删/屏蔽后遗留，噪声为主，仅计数列出）
//   · 任意一侧异常都打印明细，missing 为空时 exit 0（cron 安静通过）
//
// 用法（生产机 /home/deploy/saolei.wang，需先载入 .env 的 DATABASE_URL）：
//   set -a && source .env && set +a
//   env -u NODE_OPTIONS node --experimental-transform-types \
//     --import ./scripts/sync/ts-extension-loader.mjs scripts/videos-disk-audit.ts
// cron（deploy 用户，06:20 每日）：见仓库 scripts/videos-disk-audit.cron 注释或 crontab 行。

import { readdirSync, statSync } from "fs";
import path from "path";
import { prisma } from "../src/lib/db";

const REPO = process.cwd();
const VIDEOS = path.join(REPO, "videos");
const EXT_RE = /\.(avf|evf|mvf|rmv)$/i;

/** 递归收集 videos/ 下全部录像文件（相对路径，前导 /，与 video_info.filepath 同形） */
function walk(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    // 2008 旧结构 Video/Mvf/... 大写目录：不在 video_info.filepath 对账口径内
    if (name === "Video") continue;
    const full = path.join(dir, name);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) walk(full, out);
    else if (EXT_RE.test(name)) out.push("/" + path.relative(VIDEOS, full).split(path.sep).join("/"));
  }
  return out;
}

async function main() {
  const t0 = Date.now();
  const dbRows: { id: bigint; filepath: string }[] = await prisma.$queryRawUnsafe(
    `SELECT vi.id AS id, vi.filepath AS filepath
       FROM video_info vi JOIN video v ON v.id = vi.id
      WHERE v.status <> 0 AND vi.filepath IS NOT NULL AND vi.filepath != ''`
  );
  const dbSet = new Map<string, number>();
  for (const r of dbRows) if (!dbSet.has(r.filepath)) dbSet.set(r.filepath, Number(r.id));

  const diskList = walk(VIDEOS);
  const diskSet = new Set(diskList);

  const missing: string[] = [];
  for (const [fp, id] of dbSet) if (!diskSet.has(fp)) missing.push(`${fp} (video #${id})`);
  const orphans = diskList.filter((fp) => !dbSet.has(fp));

  const ts = new Date().toISOString();
  console.log(`[${ts}] 库 ${dbSet.size} 文件 / 盘 ${diskSet.size} 文件 / 缺失 ${missing.length} / 孤儿 ${orphans.length}（${((Date.now() - t0) / 1000).toFixed(1)}s）`);
  if (missing.length) {
    console.log(`缺失清单（库有盘无，前台下载/回放 404）：`);
    for (const m of missing) console.log("  MISS " + m);
    console.log(`⚠️ ${missing.length} 条录像文件丢失！`);
  }
  if (orphans.length) {
    console.log(`孤儿清单（盘有库无，前 30 条）：`);
    for (const o of orphans.slice(0, 30)) console.log("  ORPH " + o);
    if (orphans.length > 30) console.log(`  …共 ${orphans.length} 条`);
  }
  if (missing.length) process.exit(2);
}

main()
  .catch((e) => {
    console.error("审计脚本异常：", e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
