// 基础展示组件，移植自 2013 版 PHP 的 views/user/_avatarCell、views/common/title、score_*

import Link from "next/link";
import { INVALID_3BVS_TIP } from "@/lib/config";
import { resolveAvatarUrl } from "@/lib/avatar";
import { smallAvatarUrlFor, avatarUrlFor } from "@/lib/small-avatar";
import { score3bvs, scoreTime, TIME_NEVER } from "@/lib/format";
import { RelTime } from "./RelTime";
import { AvatarImg } from "./AvatarImg";
import { DefaultAvatar } from "./DefaultAvatar";

// TitleBadge 已拆分至独立客户端组件（2026-10-17 双体系渲染），此处 re-export 保持 26 处引用不变
export { TitleBadge } from "./TitleBadge";
export { PlayerTip, AvatarCell, BbsAuthorName, RankingName } from "./PlayerNameCells";

// PlayerTip / AvatarCell / BbsAuthorName / RankingName 已拆分至客户端组件 PlayerNameCells
// （2026-12-09 i18n：英文站玩家名默认显示英文名，需读语言上下文），此处 re-export 保持
// 31 处调用点引用不变——同 TitleBadge 先例。

/** 玩家头像缩略图（2026-11-19 管理后台玩家列表用）：与前台同口径三类真头像
 *  （新版上传 /uploads、OAuth 外链 http、旧站照片墙 avatar==="1"），有头像按展示档
 *  加载 WebP 小图（缺失 onError 回退原图）；无头像渲染军衔制性别军装默认图
 *  （后台管理员观看者默认军衔制，DefaultAvatar 客户端组件自行处理体系切换）。
 *  size 对应 DefaultAvatar 展示档：列表行用 small（20px）。 */
export function PlayerAvatar({
  id,
  avatar,
  sex,
  size = "small",
  className = "",
}: {
  id: number;
  /** user.avatar 原始值 */
  avatar?: string;
  sex: number;
  size?: "small" | "mid";
  className?: string;
}) {
  const val = avatar ?? "";
  const real = val.startsWith("/uploads/avatar/") || val.startsWith("http") || val === "1";
  if (!real) return <DefaultAvatar sex={sex} size={size} className={className} />;
  const url = resolveAvatarUrl(val, val === "1" ? `/images/player/${id}.jpg` : "");
  const sized = size === "small" ? smallAvatarUrlFor(val, id) : avatarUrlFor(val, id, "mid");
  return <AvatarImg src={sized ?? url} fallback={url} className={className} width={20} height={20} />;
}

/** 时间成绩（移植 common/score_time） */
export function ScoreTime({
  score,
  videoId,
  date,
  noflag = false,
  className = "",
  unit = true,
}: {
  score: number | null;
  videoId?: number | null;
  date?: number | null;
  noflag?: boolean;
  className?: string;
  /** 「秒」单位（2026-12-09 张老师定：英文版隐藏） */
  unit?: boolean;
}) {
  return (
    <span className={`score_time ${className}`}>
      {score && score > 0 ? (
        <>
          {videoId ? (
            <Link href={`/video/${videoId}`} target="_blank" prefetch={false}>
              <em>{scoreTime(score)}</em>
            </Link>
          ) : (
            <em>{scoreTime(score)}</em>
          )}
          {unit && "秒"}
        </>
      ) : (
        // 2026-10-22 张老师要求：「?」用 em 包住，与成绩数字同位同字体（位置天然对齐），仅灰色
        <em className="null" title="在此级别没有被承认成绩的录像，因此没有纪录">
          ?
        </em>
      )}
      {noflag && <ins title="仅用左键点击完成游戏，全程不用右键标雷">NF</ins>}
      {/* 2026-10-13 张老师要求：日期包 .score_date，用户主页窄屏（≤768）整体隐藏 */}
      {date ? <span className="score_date">(<RelTime time={date} max={TIME_NEVER} />)</span> : null}
    </span>
  );
}

/** 3BV/s 成绩（移植 common/score_3bvs） */
export function Score3bvs({
  score,
  videoId,
  date,
  className = "",
  allowZero = false,
}: {
  score: number | null;
  videoId?: number | null;
  date?: number | null;
  className?: string;
  /** 初级有成绩但 3BV 未达限界时，0 是有效零纪录；其他无成绩场景仍显示「?」 */
  allowZero?: boolean;
}) {
  return (
    <span className={`score_3bvs ${className}`}>
      3BV/s
      {score !== null && (score > 0 || (allowZero && score === 0)) ? (
        videoId ? (
          <Link href={`/video/${videoId}`} target="_blank" prefetch={false}>
            <em>{score3bvs(score)}</em>
          </Link>
        ) : (
          <em>{score3bvs(score)}</em>
        )
      ) : score && score < 0 ? (
        // 无效成绩 hover 弹自定义气泡（2026-10-13 张老师要求，同录像详情页）
        <del data-tip={INVALID_3BVS_TIP} aria-label={INVALID_3BVS_TIP}>
          {score3bvs(-score)}
        </del>
      ) : (
        // 2026-10-22 张老师要求：「?」用 em 包住，与成绩数字同位同字体（位置天然对齐），仅灰色
        <em className="null" title="在此级别没有被承认成绩的录像，因此没有纪录">
          ?
        </em>
      )}
      {date ? <span className="score_date">(<RelTime time={date} max={TIME_NEVER} />)</span> : null}
    </span>
  );
}
