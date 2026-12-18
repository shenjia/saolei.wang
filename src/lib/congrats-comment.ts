// SUB 大关祝贺评论（2026-12-09 张老师需求）
//
// 需求原话：「批量一键审核时，让管理员默认对 SUB 整数（动态中会显示 SUBXX 标签）的录像
// 发表评论（恭喜SUBXX）」。口径：
// · 判定源＝**库内已落地的 PERSON_RECORD 动态**（reviewVideo 过审事务里按「严格更优才成点、
//   首点 or=0」发出；乱序审走 syncRecordNewsChain 重放对齐）——这里不重算成绩链，
//   保证「评论哪几盘、评论哪一档」与动态里实际显示的 SUB 标签逐盘一致（同一份 subMilestone）。
// · 评论作者＝执行本次批量通过的管理员（actor.uid），副作用同 addComment：
//   评论计数 +1 / 楼主收站内信 / 「评论了录像」动态；录像主人是管理员本人时**整盘跳过**
//   （连评论行都不建——与 addComment「自评入库但不发动态」不同，系统代发的「自己恭喜自己」没有价值）。
// · 防重：该管理员在该录像下已有同文案评论则不再发（重审翻案 / 脚本重跑不重复刷屏）。
// · 失败隔离：逐盘独立事务 + try/catch，评论失败不影响已提交的审核结果，只计失败数。
// · **仅站长（uid=1）生效（2026-12-10 张老师定）**：批量通过是 manager 级操作，任何管理员都能做；
//   祝贺评论只由 uid=1 的那一批发出，别的管理员批量通过照常审核、但不评论。口径收在
//   SUB_CONGRATS_UID / canPostSubCongrats 一处——服务端（ops.ts）与后台勾选框的显隐都问它。

import { prisma } from "./db";
import { invalidateVideoDetailCache } from "./videocache";
import { COMMENT_STATUS, LEVEL_NAMES, NEWS_TYPE } from "./config";
import { scoreTime, videoCommentNotice } from "./format";
import { publishNews } from "./news";
import { subMilestone } from "./sub-milestone";
import { userTitleSnapshot } from "./queries";

/** 文案前缀（防重识别用）：「恭喜SUB40」 */
const SUB_CONGRATS_PREFIX = "恭喜SUB";

/* 站长 uid：SUB 祝贺评论的唯一发起者（2026-12-10 张老师定）。
   ⚠️ 这是站长的固定账号 id，不是角色——勿改成按 role 判定（超级管理员不止一人时口径会漂）。 */
export const SUB_CONGRATS_UID = 1;

/** 该管理员批量通过时是否发 SUB 祝贺评论（仅站长 uid=1）。服务端与后台 UI 共用这一处口径。 */
export function canPostSubCongrats(uid: number | undefined | null): boolean {
  return uid === SUB_CONGRATS_UID;
}

/** 祝贺文案（与动态标签「SUB {档位}」同口径）：恭喜SUB40 */
export function subCongratsText(gateSec: number): string {
  return `${SUB_CONGRATS_PREFIX}${gateSec}`;
}

/** 单盘发祝贺评论（口径同 queries.addComment，内联实现是因为多了「同录像同作者同文案不重复」
 *  守卫，且作者恒为管理员）。返回 false＝未发（防重命中，或作者即楼主）。 */
async function commentOnce(videoId: number, authorId: number, text: string): Promise<boolean> {
  const nowSec = Math.floor(Date.now() / 1000);
  const now = BigInt(nowSec);
  const sent = await prisma.$transaction(async (tx) => {
    const dup = await tx.comment.findFirst({
      where: { video: BigInt(videoId), user: BigInt(authorId), content: text, status: { not: COMMENT_STATUS.DELETED } },
      select: { id: true },
    });
    if (dup) return false;
    // 作者即楼主 → 整盘跳过（不建评论行）：自己恭喜自己没有意义。注意这与 addComment 的
    // 自评守卫不同——那边是「评论照常入库、只是不发动态/站内信」，本场景是系统代发，
    // 留一条管理员对自己录像的「恭喜」没有价值，直接不发。
    const ownerRow = await tx.video.findUnique({
      where: { id: BigInt(videoId) },
      select: { level: true, user: true },
    });
    if (!ownerRow) throw new Error("录像不存在");
    if (Number(ownerRow.user) === authorId) return false;
    const snap = await userTitleSnapshot(authorId, tx);
    const created = await tx.comment.create({
      data: {
        video: BigInt(videoId),
        user: BigInt(authorId),
        expTime: BigInt(snap.expTime),
        ranked: snap.ranked ? BigInt(1) : BigInt(0),
        content: text,
        status: COMMENT_STATUS.NORMAL,
        createTime: now,
        updateTime: now,
      },
    });
    await tx.videoStat.update({ where: { id: BigInt(videoId) }, data: { comments: { increment: 1 } } });
    const video = ownerRow;
    const owner = Number(video.user);
    const info = await tx.videoInfo.findUnique({
      where: { id: BigInt(videoId) },
      select: { noflag: true, realTime: true },
    });
    const ownerName =
      (await tx.user.findUnique({ where: { id: video.user }, select: { chineseName: true } }))?.chineseName ?? "";
    await tx.message.create({
      data: {
        fromUser: BigInt(authorId),
        toUser: video.user,
        content: videoCommentNotice(
          videoId,
          Number(created.id),
          LEVEL_NAMES[video.level as keyof typeof LEVEL_NAMES] ?? String(video.level ?? ""),
          scoreTime(info?.realTime ?? 0),
          !!info?.noflag
        ),
        isRead: false,
        isSystem: false,
        createTime: now,
        updateTime: now,
      },
    });
    await publishNews({
      tx,
      type: NEWS_TYPE.COMMENT,
      userId: authorId,
      reference: videoId,
      details: {
        kind: "video",
        lv: video.level ?? "",
        tm: info?.realTime ?? 0,
        nf: info?.noflag ? 1 : 0,
        vn: ownerName.slice(0, 20),
        vid: owner,
        cid: Number(created.id),
      },
      createTime: nowSec,
    });
    return true;
  });
  // 详情 Redis 缓存失效（2026-12-18）：评论计数进了详情 payload
  if (sent) void invalidateVideoDetailCache(videoId);
  return sent;
}

export interface CongratsBatchResult {
  /** 实际新发的祝贺评论条数 */
  posted: number;
  /** 命中大关但因防重 / 作者即楼主而跳过的盘数 */
  skipped: number;
  /** 发送失败的盘数（不影响已完成的审核） */
  failed: number;
}

/**
 * 批量通过后的祝贺评论：对这批录像里「高级时间纪录跨过 SUB 整数大关」的盘发评论。
 * 判定只认这批录像自身的 PERSON_RECORD 动态行（reference ∈ 本批）——单条查这批的动态
 * （news 无 reference 索引，按 type 过滤后小结果集），不依赖调用方传入的审核成败名单。
 */
export async function commentSubCongratsBatch(videoIds: number[], authorId: number): Promise<CongratsBatchResult> {
  const res: CongratsBatchResult = { posted: 0, skipped: 0, failed: 0 };
  const uniq = [...new Set(videoIds)];
  if (!uniq.length) return res;
  const rows = await prisma.news.findMany({
    where: {
      type: NEWS_TYPE.PERSON_RECORD,
      reference: { in: uniq.map(BigInt) },
    },
    select: { reference: true, detailsData: true },
  });
  // 目标按 (录像, 档位) 去重——同一盘理论上只会有 1 条高级时间纪录动态（严格更优才成点），
  // 但重放补发 / 历史脏数据下可能并存多条；用 Map<videoId, gate> 会互相覆盖，导致漏发或
  // 跳过计数不准，所以逐条 (videoId, gate) 入集。
  const targets = new Map<string, { videoId: number; gate: number }>();
  for (const r of rows) {
    let det: { lv?: unknown; od?: unknown; or?: unknown; cr?: unknown } = {};
    try {
      det = JSON.parse(r.detailsData) as typeof det;
    } catch {
      continue;
    }
    const gate = subMilestone(
      typeof det.od === "string" ? det.od : undefined,
      typeof det.lv === "string" ? det.lv : undefined,
      Number(det.or) || 0,
      Number(det.cr) || 0
    );
    if (gate !== null) {
      const videoId = Number(r.reference);
      targets.set(`${videoId}:${gate}`, { videoId, gate });
    }
  }
  for (const { videoId, gate } of targets.values()) {
    try {
      if (await commentOnce(videoId, authorId, subCongratsText(gate))) res.posted++;
      else res.skipped++;
    } catch (e) {
      res.failed++;
      console.warn("[congrats] SUB 祝贺评论发送失败", videoId, e);
    }
  }
  return res;
}
