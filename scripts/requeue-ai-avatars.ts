// 存量 AI 自动放行头像回队重审（2026-12-18 张老师定：所有 AI 放行的头像都要过人审）
//
// 背景：上传口曾对 AI verdict=pass 的头像直接写 user.avatar 生效（reviewer=0）。
// 误放行判例：手持手机的照片被当真人照直放（赵元祥 #35193）。上传口已改为一律
// 落待审（commit 51435343），本脚本负责把**存量**这类记录打回待审队列：
//   · avatar_review：status 20→10（PENDING），reviewTime 清 0；verdict/source/reason
//     原样保留——后台待审队列照常显示「AI 放行」参考意见，人工据此定夺；
//   · user.avatar：仅当当前值仍等于该记录 filepath（即这张图正在生效）时回滚到
//     prevAvatar；用户后来已换过头像则不动（同后台撤销驳回的 isLive 判据）。
//
// 处理顺序按 id 倒序（新→旧）：若 prevAvatar 本身也是更早一条 AI 放行记录的头像，
// 后续轮次会继续命中并继续回滚，最终停在第一个非 AI 放行的头像上。
//
// 幂等：跑过的行 status 已是 10，重复执行查不到、零改写。
//
// 用法（生产机 /home/deploy/saolei.wang，需先载入 .env 的 DATABASE_URL）：
//   set -a && source .env && set +a
//   env -u NODE_OPTIONS node --experimental-transform-types \
//     --import ./scripts/sync/ts-extension-loader.mjs scripts/requeue-ai-avatars.ts        # dry-run
//   ... 同上 ... scripts/requeue-ai-avatars.ts --apply                                     # 实际写库

import { prisma } from "../src/lib/db";
import { AVATAR_REVIEW_STATUS } from "../src/lib/avatar";

const APPLY = process.argv.includes("--apply");

async function main() {
  const rows = await prisma.avatarReview.findMany({
    where: { status: AVATAR_REVIEW_STATUS.APPROVED, reviewer: 0 },
    orderBy: { id: "desc" },
  });
  console.log(
    `AI 自动放行存量（status=20 + reviewer=0）共 ${rows.length} 条` +
      (APPLY ? "，--apply 实际写库" : "（dry-run，不写库）"),
  );
  if (!rows.length) return;

  // 用户当前头像批量取一次（行数有限，几小时内不会太多）
  const uidSet = [...new Set(rows.map((r) => r.user.toString()))];
  const users = await prisma.user.findMany({
    where: { id: { in: uidSet.map((n) => BigInt(n)) } },
    select: { id: true, avatar: true },
  });
  const avatarOf = new Map(users.map((u) => [u.id.toString(), u.avatar]));

  let reverted = 0; // 正在生效 → 回滚
  let kept = 0; // 用户后来换过 → 只改记录状态
  const bySource: Record<string, number> = {};

  for (const r of rows) {
    const cur = avatarOf.get(r.user.toString()) ?? "";
    const isLive = cur === r.filepath;
    bySource[r.source] = (bySource[r.source] ?? 0) + 1;
    if (APPLY) {
      await prisma.avatarReview.update({
        where: { id: r.id },
        data: { status: AVATAR_REVIEW_STATUS.PENDING, reviewTime: 0 },
      });
      if (isLive) {
        await prisma.user.update({
          where: { id: r.user },
          data: { avatar: r.prevAvatar },
        });
        avatarOf.set(r.user.toString(), r.prevAvatar); // 链式回滚：后续轮次以回滚后的值为准
      }
    }
    if (isLive) reverted++;
    else kept++;
    console.log(
      `  #${r.id} user=${r.user} source=${r.source} verdict=${r.verdict} ` +
        `filepath=${r.filepath} ${isLive ? `生效中→回滚到 ${r.prevAvatar || "(默认图)"}` : "非生效（用户已换过）→仅改状态"}`,
    );
  }

  console.log(
    `\n按 source 统计: ${JSON.stringify(bySource)}；` +
      `生效中需回滚 ${reverted} 条，非生效仅改状态 ${kept} 条` +
      (APPLY ? "。已完成" : "。dry-run 结束，加 --apply 实际执行"),
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
