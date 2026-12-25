// 论坛主题/评论「赞/踩」小链接（2026-12-25 张老师定）：
// 样式与每日一星感言赞踩完全同款（.star_vote 全局样式已从 #daily_star 作用域泛化）；
// 差异两点——踩数公开可见（感言踩数仅管理员可见）；可改票（2026-12-25 二轮张老师定：
// 同方向再点=取消、反方向=改投，区别于感言一票定死）。
// 仅登录用户可投（未登录点按弹全局登录浮窗，不走请求）；
// 服务端 bbs_vote 明细按人一行（唯一键），SSR 带 myVote 跨设备一致；
// 赞落库后给内容作者发系统通知，取消赞/改踩由服务端联动撤回（voteBbs 内处理）。

"use client";

import { useState } from "react";
import { toast } from "./Toast";
import { useT } from "./LocaleProvider";

function ThumbIcon({ down, filled }: { down?: boolean; filled?: boolean }) {
  // 手势图标（down 翻转成「踩」）；filled 切换实心/空心（与感言赞踩同款）
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ verticalAlign: "-2px", ...(down ? { transform: "rotate(180deg)" } : {}) }}
    >
      <path d="M7 10v12" />
      <path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z" />
    </svg>
  );
}

export function BbsVote({
  kind,
  targetId,
  up,
  down,
  myVote,
  loggedIn,
}: {
  kind: "post" | "reply";
  targetId: number;
  up: number;
  down: number;
  myVote: "up" | "down" | null;
  loggedIn: boolean;
}) {
  const t = useT();
  const [counts, setCounts] = useState({ up, down });
  const [voted, setVoted] = useState<"up" | "down" | null>(myVote);
  const [busy, setBusy] = useState(false);

  async function vote(dir: "up" | "down") {
    if (busy) return;
    // 未登录：弹全局登录浮窗（LoginModal 监听 app:login）
    if (!loggedIn) {
      window.dispatchEvent(new CustomEvent("app:login"));
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/bbs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "vote", kind, id: targetId, dir }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        up?: number;
        down?: number;
        myVote?: "up" | "down" | null;
      };
      if (!res.ok) {
        toast(data.error ?? t("投票失败"), "error", 2500);
        return;
      }
      if (typeof data.up === "number" && typeof data.down === "number") {
        setCounts({ up: data.up, down: data.down });
      }
      setVoted(data.myVote ?? null);
    } finally {
      setBusy(false);
    }
  }

  const done = voted !== null;
  // 图标实心（口径同感言赞踩 2026-11-30 二轮）：赞 > 0 即实心（亮灰 .lead）；
  // 踩只有自己投过才实心，不因踩数多少而实心
  const upSolid = counts.up > 0;
  const iVotedUp = done && voted === "up";
  const iVotedDown = done && voted === "down";

  const cls = (dir: "up" | "down") => {
    const mine = dir === "up" ? iVotedUp : iVotedDown;
    if (mine) return `star_vote_link ${dir} mine-${dir}`; // 我投的：绿（赞）/红（踩）
    if (done) return `star_vote_link ${dir} dim`; // 已投后另一侧置灰
    // 默认：赞有数即实心+亮灰（.lead）；踩恒空心深灰
    return `star_vote_link ${dir}${dir === "up" && upSolid ? " lead" : ""}`;
  };

  const tip = (dir: "up" | "down") => {
    if (!loggedIn) return t("登录后投票");
    if (voted === dir) return t("取消投票"); // 再点同方向=取消
    return dir === "up" ? t("赞") : t("踩"); // 未投 / 改投另一侧
  };

  return (
    <span className="star_vote">
      <a
        href="#"
        className={cls("up")}
        onClick={(e) => {
          e.preventDefault();
          vote("up");
        }}
        aria-disabled={busy}
        title={tip("up")}
      >
        <ThumbIcon filled={iVotedUp || upSolid} /> {counts.up}
      </a>
      <a
        href="#"
        className={cls("down")}
        onClick={(e) => {
          e.preventDefault();
          vote("down");
        }}
        aria-disabled={busy}
        title={tip("down")}
      >
        <ThumbIcon down filled={iVotedDown} />
        {` ${counts.down}`}
      </a>
    </span>
  );
}
