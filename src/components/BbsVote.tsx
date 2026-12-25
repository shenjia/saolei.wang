// 论坛主题/评论「赞/踩」小链接（2026-12-25 张老师定）：
// 样式与每日一星感言赞踩完全同款（.star_vote 全局样式已从 #daily_star 作用域泛化）；
// 差异三点——踩数公开可见（感言踩数仅管理员可见）；可改票（二轮张老师定：
// 同方向再点=取消、反方向=改投，区别于感言一票定死）；作者本人禁投自己的内容（三轮）。
// 仅登录用户可投（未登录点按弹全局登录浮窗，不走请求）；
// 服务端 bbs_vote 明细按人一行（唯一键），SSR 带 myVote 跨设备一致；
// 赞落库后给内容作者发系统通知，取消赞/改踩由服务端联动撤回（voteBbs 内处理）。
// hover 名单气泡（三轮张老师定）：悬停赞/踩图标延迟弹出投票名单（视觉同玩家名 pt_bubble，
// 朝上带三角）；踩名单仅管理员可见（服务端 down 空数组收口，前端按 viewerIsAdmin 决定是否弹）。

"use client";

import { useRef, useState } from "react";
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

type VoterEntry = { name: string; t: number };

export function BbsVote({
  kind,
  targetId,
  up,
  down,
  myVote,
  loggedIn,
  authorUid,
  viewerUid,
  viewerIsAdmin,
}: {
  kind: "post" | "reply";
  targetId: number;
  up: number;
  down: number;
  myVote: "up" | "down" | null;
  loggedIn: boolean;
  /** 内容作者 uid：作者本人禁投自己的内容（服务端同闸） */
  authorUid: number;
  /** 当前查看者 uid：null=未登录 */
  viewerUid: number | null;
  /** 查看者是否管理员：踩名单气泡仅管理员 */
  viewerIsAdmin: boolean;
}) {
  const t = useT();
  const [counts, setCounts] = useState({ up, down });
  const [voted, setVoted] = useState<"up" | "down" | null>(myVote);
  const [busy, setBusy] = useState(false);
  // 名单气泡：dir=当前展示的方向；null=关闭。enter 时 250ms 延迟防滑过误弹
  const [bubble, setBubble] = useState<"up" | "down" | null>(null);
  const [voters, setVoters] = useState<{ up: VoterEntry[]; down: VoterEntry[] } | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isSelf = viewerUid !== null && viewerUid === authorUid;

  async function vote(dir: "up" | "down") {
    if (busy || isSelf) return;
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

  // ---- 名单气泡（踩名单仅管理员；名单内容随投票操作失效——关闭时清缓存下次重拉） ----
  function openBubble(dir: "up" | "down") {
    // 匿名/作者本人/非管理员看踩：不弹名单（悬停只有 title）
    if (!loggedIn || isSelf) return;
    if (dir === "down" && !viewerIsAdmin) return;
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    hoverTimer.current = setTimeout(async () => {
      setBubble(dir);
      try {
        const res = await fetch("/api/bbs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "voters", kind, id: targetId }),
        });
        if (!res.ok) return;
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          up?: VoterEntry[];
          down?: VoterEntry[];
        };
        if (data.ok) setVoters({ up: data.up ?? [], down: data.down ?? [] });
      } catch {
        // 拉取失败：气泡显示空态
      }
    }, 250);
  }
  function closeBubble() {
    if (hoverTimer.current) {
      clearTimeout(hoverTimer.current);
      hoverTimer.current = null;
    }
    setBubble(null);
    setVoters(null);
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
    if (isSelf) return t("不能对自己的内容投票"); // 作者本人禁投
    if (voted === dir) return t("取消投票"); // 再点同方向=取消
    return dir === "up" ? t("赞") : t("踩"); // 未投 / 改投另一侧
  };

  const list = (dir: "up" | "down") => {
    const entries = voters?.[dir] ?? [];
    if (!entries.length) return <span className="vote_bubble_empty">{t(dir === "up" ? "暂无点赞" : "暂无点踩")}</span>;
    return (
      <span className="vote_bubble_list">
        {entries.map((e, i) => (
          <span className="vote_bubble_row" key={i}>
            {e.name}
          </span>
        ))}
      </span>
    );
  };

  return (
    <span className="star_vote" onMouseLeave={closeBubble}>
      <a
        href="#"
        className={cls("up")}
        onClick={(e) => {
          e.preventDefault();
          vote("up");
        }}
        onMouseEnter={() => openBubble("up")}
        aria-disabled={busy || isSelf}
        title={tip("up")}
      >
        <ThumbIcon filled={iVotedUp || upSolid} /> {counts.up}
        {bubble === "up" && <span className="vote_bubble">{list("up")}</span>}
      </a>
      <a
        href="#"
        className={cls("down")}
        onClick={(e) => {
          e.preventDefault();
          vote("down");
        }}
        onMouseEnter={() => openBubble("down")}
        aria-disabled={busy || isSelf}
        title={tip("down")}
      >
        <ThumbIcon down filled={iVotedDown} />
        {` ${counts.down}`}
        {bubble === "down" && <span className="vote_bubble">{list("down")}</span>}
      </a>
    </span>
  );
}
