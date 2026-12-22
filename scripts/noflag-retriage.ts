// NF 判定口径修正 · 全站补判（2026-12-22 张老师定）
//
// 背景：旧 NF 判定 = 事件流里按下过右键（存在 rc 行）即 FL（rawvf.ts 旧 185 行），
// 误伤 chord/双击中落在已开格上的废右键——右键计数先涨后随双击回落，全程未插旗仍判 FL。
// Winston2 2026-12-22 全站核验 1,816 条假 FL（判例 492020）。新口径（已入 src/lib/rawvf.ts）：
// 按 flop 键态机回放后的有效右键计数 clRight === 0 判 NF（与回放面板 Right 同源）。
//
// 新口径只会把 FL 翻成 NF（无 rc 行 ⟹ clRight=0 恒成立），不会反向——
// 因此本脚本只扫 noflag=0 的行，逐个解析文件重算，命中即翻盘。
//
// 翻盘动作（--apply）：
//   ① UPDATE video_info SET noflag=1
//   ② UPDATE video_metrics SET noflag=1（行可能不存在，0 行属正常）
//   ③ status=20 且 no_record=0 时：upsert video_scores_{level}_nf（口径同 review.ts
//      upsertVideoScores nf=true 分支；运气盘不入池）
//   ④ 翻盘清单写 manifest JSON（供 --rebuild 与对账）
//
// --rebuild <manifest.json>：下游重建（在 repair-user-scores.ts --apply 与
//   video-metrics.ts --dist-only 之后跑）：
//   rebuildUserStnbBestNf() / rebuildUserBvCollection() / rebuildSiteBvBest() /
//   invalidateVideoDetailCache(全部翻盘 id)
//
// user_scores_nf 不在本脚本里动——统一交 repair-user-scores.ts --apply
// （真值来源 video_scores_*(_nf)，含 sum 合计，口径与 review.ts 完全同源）。
//
// 用法：
//   env -u NODE_OPTIONS node --experimental-transform-types \
//     --import ./scripts/sync/ts-extension-loader.mjs scripts/noflag-retriage.ts \
//     [--apply] [--ids=1,2] [--from=ID] [--limit=N] [--manifest=path] [--expect=ids.json]
//   ... scripts/noflag-retriage.ts --rebuild /tmp/noflag-flip-manifest.json

import { readFileSync, writeFileSync, existsSync } from "fs";
import path from "path";
import { prisma } from "../src/lib/db";
import { parseVideoBinary } from "../src/lib/videoradar";
import { videoScores } from "../src/lib/format";
import { invalidateVideoDetailCache } from "../src/lib/videocache";
import { rebuildUserStnbBestNf } from "../src/lib/userstnb";
import { rebuildUserBvCollection } from "../src/lib/userbvcollection";
import { rebuildSiteBvBest } from "../src/lib/site-bv-best";

const APPLY = process.argv.includes("--apply");
const REBUILD_ARG = process.argv.find((a) => a.startsWith("--rebuild="));
const IDS_ARG = process.argv.find((a) => a.startsWith("--ids="));
const FROM_ARG = process.argv.find((a) => a.startsWith("--from="));
const LIMIT_ARG = process.argv.find((a) => a.startsWith("--limit="));
const MANIFEST_ARG = process.argv.find((a) => a.startsWith("--manifest="));
const EXPECT_ARG = process.argv.find((a) => a.startsWith("--expect="));

const N = (v: unknown): number => (v == null ? 0 : Number(v));
const VIDEOS_ROOT = process.env.VIDEOS_ROOT || path.join(process.cwd(), "videos");

interface Row {
  id: number;
  status: number;
  level: string;
  user: number;
  createTime: number;
  filepath: string;
  noRecord: number;
  board3bv: number;
  realTime: number;
}

interface Flip {
  id: number;
  user: number;
  level: string;
  status: number;
  noRecord: number;
}

async function scan(): Promise<Flip[]> {
  const conds: string[] = [];
  if (IDS_ARG) {
    const ids = IDS_ARG.slice(7)
      .split(",")
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0);
    conds.push(`vi.id IN (${ids.join(",") || "0"})`);
  }
  if (FROM_ARG) conds.push(`vi.id >= ${Number(FROM_ARG.slice(7))}`);
  const limit = LIMIT_ARG ? ` LIMIT ${Number(LIMIT_ARG.slice(8))}` : "";
  const rows = (await prisma.$queryRawUnsafe<Record<string, unknown>[]>(
    `SELECT v.id, v.status, v.level, v.user, v.create_time, vi.filepath, vi.no_record, vi.board_3bv, vi.real_time
     FROM video_info vi JOIN video v ON v.id = vi.id
     WHERE vi.noflag = 0 ${conds.length ? `AND ${conds.join(" AND ")}` : ""} ORDER BY v.id${limit}`
  )) as Record<string, unknown>[];
  console.log(`待扫 noflag=0 行数: ${rows.length}`);

  const flips: Flip[] = [];
  let parseFail = 0;
  let missing = 0;
  const t0 = Date.now();
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const id = N(r.id);
    const filepath = String(r.filepath ?? "");
    const ext = path.extname(filepath).slice(1).toLowerCase();
    const full = path.join(VIDEOS_ROOT, filepath);
    if (!existsSync(full)) {
      missing++;
      continue;
    }
    const parsed = parseVideoBinary(readFileSync(full), ext);
    if (!parsed) {
      parseFail++;
      continue;
    }
    if (parsed.noflag) {
      flips.push({
        id,
        user: N(r.user),
        level: String(r.level),
        status: N(r.status),
        noRecord: N(r.no_record),
        // createTime/board3bv/realTime 在 apply 阶段按需重查，scan 不背
      } as Flip);
    }
    if ((i + 1) % 20000 === 0) {
      const sec = Math.round((Date.now() - t0) / 1000);
      console.log(`  进度 ${i + 1}/${rows.length}（${sec}s，命中 ${flips.length}，解析失败 ${parseFail}，缺文件 ${missing}）`);
    }
  }
  console.log(`扫描完成：解析失败 ${parseFail}，缺文件 ${missing}`);
  return flips;
}

async function apply(flips: Flip[]): Promise<void> {
  for (const f of flips) {
    const full = await prisma.$queryRawUnsafe<Record<string, unknown>[]>(
      `SELECT v.status, v.user, v.level, v.create_time, vi.no_record, vi.board_3bv, vi.real_time
       FROM video_info vi JOIN video v ON v.id = vi.id WHERE vi.id = ? LIMIT 1`,
      BigInt(f.id)
    );
    const r = full[0];
    if (!r) continue;
    const status = N(r.status);
    const noRecord = N(r.no_record);
    const board3bv = N(r.board_3bv);
    const realTime = N(r.real_time);
    const level = String(r.level) as "beg" | "int" | "exp";
    const user = N(r.user);
    const createTime = N(r.create_time);

    await prisma.$executeRawUnsafe(`UPDATE video_info SET noflag = 1 WHERE id = ? AND noflag = 0`, BigInt(f.id));
    await prisma.$executeRawUnsafe(`UPDATE video_metrics SET noflag = 1 WHERE id = ?`, BigInt(f.id));
    if (status === 20 && noRecord === 0) {
      const s = videoScores(board3bv, realTime, level);
      // 三档模型委托联合无法直接调用（TS2349）——按 review.ts VideoScoresDelegate 手法收窄
      const table = (
        level === "beg" ? prisma.videoScoresBegNf : level === "int" ? prisma.videoScoresIntNf : prisma.videoScoresExpNf
      ) as unknown as {
        upsert(args: {
          where: { id: bigint };
          create: Record<string, unknown>;
          update: Record<string, unknown>;
        }): Promise<unknown>;
      };
      await table.upsert({
        where: { id: BigInt(f.id) },
        create: {
          id: BigInt(f.id),
          user: BigInt(user),
          scoreTime: s.time,
          score3bvs: Math.max(s["3bvs"], 0),
          createTime: BigInt(createTime),
        },
        update: { scoreTime: s.time, score3bvs: Math.max(s["3bvs"], 0) },
      });
    }
    f.user = user;
    f.level = level;
    f.status = status;
    f.noRecord = noRecord;
  }
}

async function rebuild(manifestPath: string): Promise<void> {
  const flips: Flip[] = JSON.parse(readFileSync(manifestPath, "utf8"));
  const ids = flips.map((f) => f.id);
  console.log(`翻盘清单 ${ids.length} 条，开始下游重建`);
  for (let i = 0; i < ids.length; i += 500) {
    await invalidateVideoDetailCache(...ids.slice(i, i + 500));
  }
  console.log("详情缓存失效完成");
  const stnb = await rebuildUserStnbBestNf();
  console.log(`STNB NF 榜重建: ${stnb.rows} 行`);
  const bvc = await rebuildUserBvCollection();
  console.log(`BV 收集榜重建: ${bvc.rows} 行`);
  const sbv = await rebuildSiteBvBest();
  console.log(`全站 BV 纪录墙重建: ${sbv.rows} 行`);
}

async function main() {
  if (REBUILD_ARG) {
    await rebuild(REBUILD_ARG.slice(10));
    await prisma.$disconnect();
    return;
  }

  const flips = await scan();
  console.log(`命中待翻盘: ${flips.length} 条`);

  // 与 Winston2 核验清单对账（可选）
  if (EXPECT_ARG) {
    const expect: number[] = JSON.parse(readFileSync(EXPECT_ARG.slice(9), "utf8"));
    const got = new Set(flips.map((f) => f.id));
    const expectSet = new Set(expect);
    const onlyExpect = expect.filter((id) => !got.has(id));
    const onlyGot = [...got].filter((id) => !expectSet.has(id));
    console.log(`对账：清单 ${expect.length} / 命中 ${got.size}；清单有而未命中 ${onlyExpect.length}：${onlyExpect.slice(0, 20).join(",")}`);
    console.log(`命中而有清单外 ${onlyGot.length}：${onlyGot.slice(0, 20).join(",")}`);
  }

  if (!APPLY) {
    console.log("dry-run 结束（加 --apply 实际写库）");
    await prisma.$disconnect();
    return;
  }

  console.log("开始写库…");
  await apply(flips);
  const manifestPath = MANIFEST_ARG ? MANIFEST_ARG.slice(11) : "/tmp/noflag-flip-manifest.json";
  writeFileSync(manifestPath, JSON.stringify(flips));
  console.log(`已写 manifest: ${manifestPath}（${flips.length} 条）`);
  console.log("后续步骤：① repair-user-scores.ts --apply ② video-metrics.ts --dist-only ③ 本脚本 --rebuild <manifest>");
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
