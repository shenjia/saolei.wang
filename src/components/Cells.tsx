// 基础展示组件，移植自 2013 版 PHP 的 views/user/_avatarCell、views/common/title、score_*

import { resolveAvatarUrl } from "@/lib/avatar";
import { smallAvatarUrlFor, avatarUrlFor } from "@/lib/small-avatar";
import { AvatarImg } from "./AvatarImg";
import { DefaultAvatar } from "./DefaultAvatar";

// TitleBadge 已拆分至独立客户端组件（2026-10-17 双体系渲染），此处 re-export 保持 26 处引用不变
export { TitleBadge } from "./TitleBadge";
export { PlayerTip, AvatarCell, BbsAuthorName, RankingName } from "./PlayerNameCells";

// ScoreTime / Score3bvs 已拆分至独立客户端组件（2026-12-16 i18n：hover 气泡 title
// 走词典，英文站不再漏翻），此处 re-export 保持调用点引用不变——同 TitleBadge 先例。
export { ScoreTime, Score3bvs } from "./ScoreCells";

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
