// 后台对局回看页（2026-12-04 张老师定：后台练习数据页按 UID 查询最近对局「可回看」）。
// 复用站内回放引擎 VideoReplayProvider + VideoReplayBoard（控制条/进度/统计面板/
// 小鼠标/败局红雷揭示全部现成）；数据源＝/api/admin/ranked-replay/<uid>/<gameId>
// 现取权威进程快照转 EVF（鉴权 + no-store）。跳转独立页面是张老师定的形态。
//
// ⚠️ 回放组件的版图样式按前台详情页作用域写（#video_view .play_board.zoom_* 银框
// 与倍率），本页用同构外壳 <ul id="video_view"><li className="main"> 包住棋盘，
// 让既有 CSS 原样生效——零新增样式、与详情页观感一致。

import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { BOARD_SIZE, type VideoLevel } from "@/lib/config";
import { fetchAuthoritySnapshot } from "@/lib/admin/ranked-games";
import { VideoReplayProvider, VideoReplayBoard } from "@/components/VideoReplay";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "对局回看 | 管理后台", robots: { index: false, follow: false } };

const LEVEL_NAMES: Record<string, string> = { beg: "初级", int: "中级", exp: "高级" };
const GAME_ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

function fmtTime(ms: number): string {
  if (!ms || !Number.isFinite(ms)) return "—";
  const d = new Date(ms + 8 * 3600 * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

export default async function AdminReplayPage({ params }: { params: Promise<{ uid: string; gameId: string }> }) {
  const { uid: uidRaw, gameId } = await params;
  const uid = Number(uidRaw);
  if (!/^\d{1,12}$/.test(uidRaw) || !Number.isInteger(uid) || uid <= 0 || !GAME_ID_RE.test(gameId) || gameId.length < 8 || gameId.length > 80) notFound();

  const [snap, user] = await Promise.all([
    fetchAuthoritySnapshot(uid, gameId),
    prisma.user.findUnique({ where: { id: BigInt(uid) }, select: { chineseName: true, englishName: true } }).catch(() => null),
  ]);
  if (!snap) notFound();

  const level = (["beg", "int", "exp"].includes(snap.level) ? snap.level : "beg") as VideoLevel;
  const dim = BOARD_SIZE[level] ?? BOARD_SIZE.beg;
  // Board 用 * 表示雷、数字表示邻雷数的整盘串（未揭示封面：全未开）
  const board = snap.board.map((m) => (m ? "*" : "0")).join("");
  const name = user?.chineseName || user?.englishName || `#${uid}`;
  // board_{id} 只是页面内定位棋盘 DOM 的钩子；本页恒只有一个棋盘，直接用 uid（正整数）
  const boardId = uid;

  return (
    <VideoReplayProvider
      boardId={boardId}
      filepath="x.evf"
      srcUrl={`/api/admin/ranked-replay/${uid}/${gameId}`}
      realTimeMs={snap.scoreMs}
      level={level}
      noflag={snap.nf}
      boardStr={board}
    >
      <div className="admin_page_head">
        <h1>对局回看</h1>
        <span className="sub">
          <Link className="link" href={`/admin/practice?uid=${uid}`}>← 返回 UID {uid} 对局列表</Link>
        </span>
      </div>
      <div className="rp_meta">
        <span>
          玩家 <b>{name}</b>（UID {uid}）
        </span>
        <span>级别 {LEVEL_NAMES[level] ?? level}</span>
        <span>{snap.nf ? "NF" : "标雷"}</span>
        <span>{dim.x}×{dim.y} · {snap.mines} 雷 · 3BV {snap.bbbv}</span>
        <span>时间 {fmtTime(snap.overAt || snap.startedAt)}</span>
        <span>
          结果{" "}
          <span className={`admin_tag ${snap.won ? "ok" : "bad"}`}>{snap.won ? "胜局" : "败局"}</span>
        </span>
        {!snap.won && snap.hit >= 0 && <span>踩中格 #{snap.hit}</span>}
        <span>用时 {(snap.scoreMs / 1000).toFixed(2)} 秒</span>
        <span className="rp_gid" title={gameId}>gameId {gameId}</span>
      </div>

      <ul id="video_view" className="rp_host">
        <li className="main">
          <div className="video_cell box">
            <div className="info">
              <VideoReplayBoard id={boardId} level={level} board={board} />
            </div>
            <div className="rp_hint">点击棋盘播放回放 · 控制条在棋盘下方 · 败局终帧揭示全部雷位（红雷＝踩中格）</div>
          </div>
        </li>
      </ul>
    </VideoReplayProvider>
  );
}
