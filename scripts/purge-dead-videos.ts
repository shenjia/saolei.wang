// 死录像清理（2026-12-06 张老师指令「把这 19 个录像静默删除」）：
// 11-03~11-09 上传的 19 条排行录像，文件本体已随 2026-11-08 北京权威拆机迁移
// 丢失（库行/metrics/榜单指针全在但磁盘无文件 → 详情页下载/回放 404，Winston2
// 收集器每天 678 轮重试）。权威快照重导已验死（快照库无存）→ 按张老师指令下架。
//
// 口径 = 完全复刻 src/lib/admin/ops.ts "video.delete"（管理端彻底删除）：
//   1. reviewVideo(BANNED) 先屏蔽：回退榜单成绩（video_scores_* 删行 +
//      user_scores 重放 + 名次落盘 + STNB 重算）+ 级联删评论/引用动态 +
//      纪录链重放 + 军衔快照重放；silent=true 不给玩家发屏蔽通知
//      （文件早已丢失，玩家侧无任何可感知变化，静默=不打扰）
//   2. 物理删五表：video / video_info / video_stat / comment / news(reference)
//      （评论通知逐条撤回在事务外，同 ops.ts）
// 守卫（防误删）：
//   · 仅处理脚本内写死的 19 个 ID（不读参数扩清单）
//   · 仅处理 status !== BANNED 的行；已屏蔽的跳过
//   · 删前终验磁盘文件确实不存在（若文件回来了直接跳过并提示——那就该恢复不是删）
//   · --dry 只打印动作不落库（默认 dry；--apply 才真删）
//
// 用法（生产机 /home/deploy/saolei.wang，需先载入 .env）：
//   set -a && source .env && set +a
//   env -u NODE_OPTIONS node --experimental-transform-types \
//     --import ./scripts/sync/ts-extension-loader.mjs scripts/purge-dead-videos.ts [--apply]

import { existsSync } from "fs";
import path from "path";
import { prisma } from "../src/lib/db";
import { reviewVideo } from "../src/lib/review";
import { VIDEO_STATUS, USER_ROLE } from "../src/lib/config";
import { retractVideoCommentNotice } from "../src/lib/message";
import { VIDEOS_ROOT, localVideoPath } from "../src/lib/videofile";

// 2026-12-06 确认清单：文件丢失（11-08 迁移判例）、全 ranked=1、库行+metrics 在
const DEAD_IDS = [
  353362, 353384, 353388, 353389, 353390, 353392, 353397, 353543, 353572,
  353582, 354193, 354459, 354463, 354511, 354529, 354553, 354555, 354567, 354877,
];

const APPLY = process.argv.includes("--apply");
const N = (v: bigint | number | null | undefined) => Number(v ?? 0);

async function purgeOne(id: number): Promise<string> {
  const video = await prisma.video.findUnique({ where: { id: BigInt(id) } });
  if (!video) return `#${id} 不存在，跳过`;
  if (video.status === VIDEO_STATUS.BANNED) return `#${id} 已是屏蔽态，跳过`;

  // 终验：文件真不在盘上（不在 = 本脚本的存在前提；在 = 该恢复不该删）
  const info = await prisma.videoInfo.findUnique({ where: { id: BigInt(id) } });
  const fp = info?.filepath ?? "";
  if (fp && localVideoPath(fp)) return `#${id} 文件已回归磁盘（${fp}）——跳过删除，请人工确认走恢复`;

  if (!APPLY) return `#${id} [dry] 将屏蔽+物理删（${fp || "无filepath"}）`;

  // 1) 屏蔽回退（silent：不发用户通知）——reviewerId=1（张老师），role=管理员
  const r = await reviewVideo(1, USER_ROLE.ADMINISTRATOR, id, VIDEO_STATUS.BANNED, {
    skipWatchCheck: true,
    silent: true,
  });
  if (!r.ok) return `#${id} 屏蔽失败：${r.error}`;

  // 2) 物理删五表（同 ops.ts video.delete）
  const vid = BigInt(id);
  const videoComments = await prisma.comment.findMany({
    where: { video: vid },
    select: { id: true, user: true },
  });
  await prisma.$transaction([
    prisma.video.delete({ where: { id: vid } }),
    prisma.videoInfo.deleteMany({ where: { id: vid } }),
    prisma.videoStat.deleteMany({ where: { id: vid } }),
    prisma.comment.deleteMany({ where: { video: vid } }),
    prisma.news.deleteMany({ where: { reference: vid } }),
  ]);
  for (const c of videoComments) {
    await retractVideoCommentNotice(N(c.user), N(c.id));
  }
  return `#${id} 已彻底删除（含 ${videoComments.length} 条评论的通知撤回）`;
}

async function main() {
  console.log(`死录像清理：${DEAD_IDS.length} 条，模式=${APPLY ? "APPLY 真删" : "DRY 预演"}`);
  let ok = 0, skip = 0, fail = 0;
  for (const id of DEAD_IDS) {
    try {
      const msg = await purgeOne(id);
      console.log("  " + msg);
      if (msg.includes("已彻底删除")) ok++;
      else skip++;
    } catch (e) {
      fail++;
      console.error(`  #${id} 异常：`, e);
    }
  }
  console.log(`收口：删除 ${ok} / 跳过 ${skip} / 失败 ${fail}`);
  if (fail > 0) process.exit(1);
}

main()
  .catch((e) => {
    console.error("清理脚本异常：", e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
