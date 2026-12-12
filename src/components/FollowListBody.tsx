// 关注/粉丝列表行（2026-11-18 需求 4，23:42 五改；2026-11-19 六改+11:53 回退）：
// 表头「姓名、关注时间、操作」三列（军衔列已去——徽章跟随姓名行内呈现）；
// 姓名列=头像+姓名+性别+军衔徽章（头像/姓名/军衔文字同字号）；
// 操作列=关注按钮（逻辑同头像 hover 钮：未关注绿/hover 加亮，已关注亮灰
// hover 变红且文案切「取消关注」）。取消关注后行实时消失（客户端就地移除）。
// 关注时间=「XXX关注」相对时间（hover 气泡绝对时间到秒，1 年以上显式精确到分钟）。
// 标题（共XX人）下标由页面 h1 渲染（FollowListFeed 传 total）。

import Link from "next/link";
import { useState } from "react";
import { useT, usePlayerName } from "./LocaleProvider";
import type { FollowListRow } from "@/lib/follow";
import { DefaultAvatar } from "./DefaultAvatar";
import { AvatarImg } from "./AvatarImg";
import { TitleBadge } from "./TitleBadge";
import { GenderMark } from "./GenderMark";
import { RelTime } from "./RelTime";
import { toast } from "./Toast";
import { TIME_YEAR } from "@/lib/format";
import { smallAvatarUrlFor } from "@/lib/small-avatar";

export function FollowListBody({
  rows,
  viewerId,
  followingIds,
}: {
  rows: FollowListRow[];
  /** 观看者 id（0=未登录）：本人行操作列不渲染按钮 */
  viewerId: number;
  /** 观看者已关注的目标 id 集合（服务端批量查/翻页补查） */
  followingIds: number[];
}) {
  const t = useT();
  const [hidden, setHidden] = useState<Set<number>>(new Set());
  // 取消关注实时消失（23:42 张老师定）：FollowOpBtn 取消成功回调，行就地移除
  const visible = rows.filter((r) => !hidden.has(r.id));
  return (
    <table cellPadding={0} cellSpacing={0} className="table full fol_table">
      <thead>
        <tr>
          <th>{t("姓名")}</th>
          <th>{t("关注时间")}</th>
          <th>{t("操作")}</th>
        </tr>
      </thead>
      <tbody>
        {visible.map((r) => (
          <FollowRow
            key={r.id}
            row={r}
            viewerId={viewerId}
            followingIds={followingIds}
            onRemoved={() => setHidden((prev) => new Set(prev).add(r.id))}
          />
        ))}
        {visible.length === 0 && (
          <tr>
            <td colSpan={3} className="text">
              {t("还没有记录。")}
            </td>
          </tr>
        )}
      </tbody>
    </table>
  );
}

function FollowRow({
  row,
  viewerId,
  followingIds,
  onRemoved,
}: {
  row: FollowListRow;
  viewerId: number;
  followingIds: number[];
  onRemoved: () => void;
}) {
  const t = useT();
  const own = row.id === viewerId;
  // 英文站显示英文名（为空回落中文名）——渲染层挑名，不进查询层
  const name = usePlayerName()(row);
  const avatarUrl = row.avatar === "1" ? `/images/player/${row.id}.jpg` : row.avatar;
  const real = avatarUrl.startsWith("/uploads/avatar/") || avatarUrl.startsWith("http");
  return (
    <tr>
      {/* 姓名列：头像+姓名+性别+军衔徽章（2026-11-19 11:03 张老师定：
          头像/姓名与军衔文字同字号，徽章跟随行内呈现，不设独立列） */}
      <td className="fol_name_cell">
        <span className="fol_wrap fol_inline_wrap">
          <Link
            className="fol_avatar_link"
            href={`/user/${row.id}`}
            target="_blank"
            prefetch={false}
            title={t("进入{name}的地盘", { name })}
          >
            {!avatarUrl || !real ? (
              <DefaultAvatar sex={row.sex} size="small" className="fol_avatar" alt={name} />
            ) : (
              <AvatarImg
                src={smallAvatarUrlFor(avatarUrl, row.id) ?? avatarUrl}
                fallback={avatarUrl}
                className="fol_avatar"
                alt={name}
              />
            )}
          </Link>
          <Link className="avatar_link fol_name" href={`/user/${row.id}`} target="_blank" prefetch={false}>
            {name}
          </Link>
          <GenderMark sex={row.sex} size="small" />
          <TitleBadge title={row.title} classic={row.classic} link />
        </span>
      </td>
      {/* 关注时间：相对时间（hover 气泡绝对时间到秒），1 年以上显式精确到分钟 */}
      <td className="fol_time">
        <RelTime time={row.createTime} max={TIME_YEAR} format="Y-n-j H:i" />
      </td>
      {/* 操作列：关注按钮（逻辑同头像 hover 钮；本人行不渲染） */}
      <td className="fol_op_cell">
        {!own && (
          <FollowOpBtn
            uid={row.id}
            sex={row.sex}
            loggedIn={viewerId > 0}
            following={followingIds.includes(row.id)}
            onRemoved={onRemoved}
          />
        )}
      </td>
    </tr>
  );
}

/** 操作列按钮：AvatarFollowBtn 同款（未关注绿/hover 加亮，已关注亮灰 hover 变红
 * 且文案切「取消关注」——危险动作预览语义保留），取消成功后回调 onRemoved 让行实时消失 */
function FollowOpBtn({
  uid,
  sex,
  loggedIn,
  following,
  onRemoved,
}: {
  uid: number;
  sex: number;
  loggedIn: boolean;
  following: boolean;
  onRemoved: () => void;
}) {
  const [isFol, setIsFol] = useState(following);
  const [busy, setBusy] = useState(false);
  const [hoverBtn, setHoverBtn] = useState(false);
  const t = useT();
  async function act() {
    if (busy) return;
    if (!loggedIn) {
      toast(t("请先登录后再关注"), "info");
      return;
    }
    setBusy(true);
    const next = !isFol;
    try {
      const res = await fetch("/api/follow", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: next ? "follow" : "unfollow", uid }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        toast(data.error ?? t("操作失败，请重试"), "error");
        return;
      }
      if (!next) {
        toast(t("已取消关注"), "success");
        onRemoved();
        return;
      }
      setIsFol(true);
      toast(t("关注成功"), "success");
    } catch {
      toast(t("网络错误，请重试"), "error");
    } finally {
      setBusy(false);
    }
  }
  return (
    <button
      type="button"
      className={`fol_btn fol_op_btn${isFol ? " is_fol" : ""}`}
      disabled={busy}
      onMouseEnter={() => setHoverBtn(true)}
      onMouseLeave={() => setHoverBtn(false)}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        void act();
      }}
    >
      {isFol ? (hoverBtn ? t("取消关注") : t("✓已关注")) : sex ? t("+关注他") : t("+关注她")}
    </button>
  );
}
