// 存量回填比赛归属（2026-12-18 张老师定）：归属单一事实源=video.competition_id
// （tournament_id），落库时一次性判定；历史存量按同一判据补齐/清洗。
//
// 两步（幂等，可重复跑）：
//   ① 已挂接的**自动判定**行（comp_manual=0）重判：上传时刻不在比赛起止窗内的清字段；
//      手动挂接行（comp_manual=1）优先级最高，永不摘改（2026-12-18 张老师定）；
//   ② race 非空且未挂接的录像：race 标识 + 上传时刻窗口 + clients 客户端闸反查命中
//      （findTourByCodeInWindow 同判据）→ 补挂 tournament_id（自动判定，comp_manual=0）。
//
// 用法（生产机 /home/deploy/saolei.wang，需先载入 .env 的 DATABASE_URL）：
//   set -a && source .env && set +a
//   env -u NODE_OPTIONS node --experimental-transform-types \
//     --import ./scripts/sync/ts-extension-loader.mjs scripts/backfill-race-tour.ts
// 本地试跑同上（库为准，与文件无关）。

import { prisma } from "../src/lib/db";
import { findTourByCodeInWindow, rescanTourRaceLinks } from "../src/lib/tournament";

async function main() {
  const t0 = Date.now();

  // ① 已挂接行窗口清洗：按比赛分组逐场重扫（复用 ops 编辑钩子同一实现）
  const tours: { id: bigint }[] = (await prisma.$queryRawUnsafe(
    `SELECT id FROM saolei.tournament ORDER BY id ASC`
  )) as { id: bigint }[];
  let clearedOrMoved = 0;
  for (const t of tours) {
    try {
      // 标识码候选=本赛当前码（存量清洗不涉及改码）
      clearedOrMoved += await rescanTourRaceLinks(Number(t.id), [await tourCodeOf(Number(t.id))]);
    } catch (e) {
      console.error(`比赛 #${t.id} 重扫失败:`, e);
    }
  }

  // ② race 命中未挂接盘补挂：直接逐行 findTourByCodeInWindow
  const rows: { id: bigint; race: string; createTime: bigint; software: string | null }[] =
    (await prisma.$queryRawUnsafe(
      `SELECT v.id, i.race, v.create_time AS createTime, i.software
         FROM saolei.video v JOIN saolei.video_info i ON i.id = v.id
        WHERE i.race IS NOT NULL AND i.race != '' AND v.competition_id IS NULL
        ORDER BY v.id ASC`
    )) as { id: bigint; race: string; createTime: bigint; software: string | null }[];
  let linked = 0, failed = 0;
  for (const r of rows) {
    try {
      const hit = await findTourByCodeInWindow(r.race, Number(r.createTime), r.software);
      if (hit) {
        await prisma.video.update({ where: { id: r.id }, data: { tournamentId: hit.id, compManual: false } });
        linked++;
      }
    } catch (e) {
      failed++;
      console.error(`#${r.id} 回填失败:`, e);
    }
  }

  console.log(
    `完成：①窗口清洗改写 ${clearedOrMoved} 条（${tours.length} 场）；②race 补挂 ${linked} / 候选 ${rows.length}，失败 ${failed}，耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s`
  );
  await prisma.$disconnect();
}

async function tourCodeOf(id: number): Promise<string> {
  const row = await prisma.tournament.findUnique({ where: { id: BigInt(id) }, select: { code: true } });
  return row?.code ?? "";
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
