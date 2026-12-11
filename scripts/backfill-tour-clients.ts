// 回填 tournament.clients「支持客户端」（2026-12-11 张老师需求）：
// 按每场比赛挂接录像实际出现的 video_info.software 聚合出客户端集合（只认规范四键
// Saolei.wang / 元扫雷 / Arbiter / Vienna，Clone 等其余软件不纳入），逗号分隔写回
// tournament.clients（键口径与 lib/tour-clients.ts 注册表一致）。幂等：与现值相同的跳过。
//
// 口径：
//   · 录像集合 = video.competition_id 挂接且 status<>0（未屏蔽；与后台参赛录像数同口径）
//   · 挂接录像里没有任何规范软件的比赛保持 ""（前台不显示「支持软件」行），不杜撰
//
// 用法（生产机 /home/deploy/saolei.wang，需先载入 .env 的 DATABASE_URL）：
//   set -a && source .env && set +a
//   env -u NODE_OPTIONS node --experimental-transform-types \
//     --import ./scripts/sync/ts-extension-loader.mjs scripts/backfill-tour-clients.ts [--dry-run]
// --dry-run 只打印映射不写库（上生产前先核对）。

import { prisma } from "../src/lib/db";
import { parseTourClients } from "../src/lib/tour-clients";

const DRY = process.argv.includes("--dry-run");

interface AggRow {
  competition_id: bigint;
  software: string;
  n: bigint;
}

async function main() {
  const rows = await prisma.$queryRaw<AggRow[]>`
    SELECT v.competition_id, vi.software, COUNT(*) AS n
    FROM video v
    JOIN video_info vi ON vi.id = v.id
    WHERE v.competition_id IS NOT NULL AND v.status <> 0
    GROUP BY v.competition_id, vi.software
  `;

  // 按比赛聚合规范软件名集合（只认注册表四键，Clone 等其余软件剔除）
  const byComp = new Map<string, Set<string>>();
  for (const r of rows) {
    const cid = r.competition_id.toString();
    let set = byComp.get(cid);
    if (!set) byComp.set(cid, (set = new Set()));
    set.add(r.software);
  }

  const comps = await prisma.tournament.findMany({
    select: { id: true, name: true, clients: true },
    orderBy: { id: "asc" },
  });

  let changed = 0;
  for (const c of comps) {
    const cid = c.id.toString();
    const sws = byComp.get(cid);
    const next = sws ? parseTourClients([...sws]).join(",") : "";
    const mark = next === c.clients ? "  =" : "→";
    console.log(
      `#${cid} ${mark} [${c.name}] ${c.clients || "(空)"} ${next === c.clients ? "" : "→"} ${next || "(空)"}`
    );
    if (next === c.clients || DRY) continue;
    await prisma.tournament.update({ where: { id: c.id }, data: { clients: next } });
    changed++;
  }
  console.log(`\n共 ${comps.length} 场比赛，更新 ${changed} 场${DRY ? "（dry-run 未写库）" : ""}`);
  await prisma.$disconnect();
}

void main();
