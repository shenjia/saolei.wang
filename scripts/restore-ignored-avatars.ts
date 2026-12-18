// 恢复被误删的「忽略」记录并补静默通过（2026-12-18 张老师定：忽略=静默通过不发消息）
//
// 背景：avatar.review ignore 的首版误实现为「删除待审记录」并已上线 ~1h，期间被忽略的
// 58 条记录被物理删除。数据从 ROW binlog 的 DELETE 旧值恢复（/tmp/av-ignored-deleted.json，
// 由 parse-av-delete.py 生成），并按静默通过语义补落：
//   · avatar_review 重建：status=20（通过）、reviewer=1（张老师，admin_log actor）、
//     review_time=now、reason=「忽略（静默通过，未通知）」，verdict/source/category/
//     prev_avatar/create_time 用 binlog 旧值原样回填（AI 意见保留供回溯）；
//   · user.avatar：仅当该用户「最新意图」是被恢复的记录时才生效（取该用户被恢复行中
//     create_time 最新的一张；若用户后来还有更新的审核记录，跳过并报告，人工定夺）；
//   · 全程不发站内信、不发「更换头像」动态（静默语义）。
//
// 幂等：已存在同 user+filepath 的通过记录则跳过重建；avatar 已等于目标值则跳过改写。
//
// 用法（生产机 /home/deploy/saolei.wang，需先载入 .env 的 DATABASE_URL）：
//   set -a && source .env && set +a
//   env -u NODE_OPTIONS node --experimental-transform-types \
//     --import ./scripts/sync/ts-extension-loader.mjs scripts/restore-ignored-avatars.ts

import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { prisma } from "../src/lib/db";
import { AVATAR_REVIEW_STATUS } from "../src/lib/avatar";
import { generateAvatarSizes } from "../src/lib/small-avatar-gen";

const JSON_PATH = process.argv[2] || "/tmp/av-ignored-deleted.json";
const ACTOR = 1; // admin_log 里 58 次忽略操作的 actor uid（张老师）
const REASON = "忽略（静默通过，未通知）";

interface DeletedRow {
  id: string;
  user: string;
  filepath: string;
  status: string;
  verdict: string;
  source: string;
  category: string;
  reason: string;
  prev: string;
  reviewer: string;
  review_time: string;
  create_time: string;
}

async function main() {
  const rows: DeletedRow[] = JSON.parse(readFileSync(JSON_PATH, "utf8"));
  console.log(`binlog 恢复行：${rows.length} 条`);

  // 与 admin_log 的忽略操作对账（targetId 集合必须一致）
  const logs = await prisma.adminLog.findMany({
    where: { action: "avatar.review", detail: { startsWith: "已忽略" } },
    select: { targetId: true, user: true },
  });
  const logIds = new Set(logs.map((l) => l.targetId.toString()));
  const binIds = new Set(rows.map((r) => r.id));
  const onlyLog = [...logIds].filter((x) => !binIds.has(x));
  const onlyBin = [...binIds].filter((x) => !logIds.has(x));
  if (onlyLog.length || onlyBin.length) {
    console.error(`⚠️ 对账不一致：仅日志有 ${JSON.stringify(onlyLog)}，仅 binlog 有 ${JSON.stringify(onlyBin)}——先排查再跑`);
    process.exitCode = 1;
    return;
  }
  const actors = new Set(logs.map((l) => l.user.toString()));
  if (actors.size !== 1 || !actors.has(String(ACTOR))) {
    console.error(`⚠️ 忽略操作 actor 异常：${[...actors].join(",")}`);
    process.exitCode = 1;
    return;
  }
  console.log(`与 admin_log 对账一致（${logs.length} 条，actor=${ACTOR}）`);

  // 每个用户的全部审核记录（含待处理的恢复行），判断「最新意图」
  const uids = [...new Set(rows.map((r) => r.user))];
  const existing = await prisma.avatarReview.findMany({
    where: { user: { in: uids.map((n) => BigInt(n)) } },
    select: { user: true, filepath: true, status: true, createTime: true },
  });
  const ignByUser = new Map<string, DeletedRow[]>();
  for (const r of rows) {
    const arr = ignByUser.get(r.user) ?? [];
    arr.push(r);
    ignByUser.set(r.user, arr);
  }

  const nowSec = BigInt(Math.floor(Date.now() / 1000));
  let inserted = 0;
  let skipped = 0;
  let avatarSet = 0;
  let avatarSkipped = 0;
  const finalAvatars: { uid: string; filepath: string }[] = [];

  for (const uid of uids) {
    const ign = ignByUser.get(uid)!;
    const others = existing.filter(
      (e) => e.user.toString() === uid && !ign.some((r) => r.filepath === e.filepath),
    );
    // 该用户全部行里 create_time 最大者：若属于被恢复行 → 头像取它；否则跳过改头像
    const maxIgn = ign.reduce((a, b) => (BigInt(a.create_time) > BigInt(b.create_time) ? a : b));
    const maxOther = others.reduce<{ createTime: bigint } | null>(
      (a, b) => (!a || b.createTime > a.createTime ? b : a),
      null,
    );
    const latestIsIgnored = !maxOther || BigInt(maxIgn.create_time) > maxOther.createTime;

    // 重建记录（幂等：同 user+filepath 已通过则跳过）
    for (const r of ign) {
      const dup = await prisma.avatarReview.findFirst({
        where: {
          user: BigInt(r.user),
          filepath: r.filepath,
          status: AVATAR_REVIEW_STATUS.APPROVED,
        },
        select: { id: true },
      });
      if (dup) {
        skipped++;
        continue;
      }
      if (!existsSync(path.join(process.cwd(), "public", r.filepath))) {
        console.error(`⚠️ 头像文件缺失，记录仍重建：${r.filepath}`);
      }
      await prisma.avatarReview.create({
        data: {
          user: BigInt(r.user),
          filepath: r.filepath,
          status: AVATAR_REVIEW_STATUS.APPROVED,
          verdict: r.verdict || "",
          source: r.source || "",
          category: r.category || "",
          reason: REASON,
          prevAvatar: r.prev || "",
          reviewer: BigInt(ACTOR),
          reviewTime: nowSec,
          createTime: BigInt(r.create_time),
        },
      });
      inserted++;
    }

    if (latestIsIgnored) {
      const cur = await prisma.user.findUnique({
        where: { id: BigInt(uid) },
        select: { avatar: true },
      });
      if (cur?.avatar !== maxIgn.filepath) {
        await prisma.user.update({
          where: { id: BigInt(uid) },
          data: { avatar: maxIgn.filepath, updateTime: nowSec },
        });
        avatarSet++;
      }
      finalAvatars.push({ uid, filepath: maxIgn.filepath });
    } else {
      avatarSkipped++;
      console.log(
        `⚠️ user=${uid} 有更新的审核记录（${maxOther!.createTime} > ${maxIgn.create_time}），头像改写跳过，人工定夺`,
      );
    }
  }

  // 最终生效头像的三档小图兜底（失败不阻塞）
  for (const { filepath } of finalAvatars) {
    try {
      await generateAvatarSizes(path.join(process.cwd(), "public", filepath));
    } catch (e) {
      console.warn(`[restore] 小图生成失败 ${filepath}:`, e instanceof Error ? e.message : e);
    }
  }

  console.log(
    `\n完成：重建已通过记录 ${inserted} 条（幂等跳过 ${skipped}）；` +
      `头像生效 ${avatarSet} 个用户（跳过 ${avatarSkipped} 个，见上方报告）；全程未发通知。`,
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
