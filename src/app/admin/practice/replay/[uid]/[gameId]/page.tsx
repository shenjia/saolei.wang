// 后台对局回看页（2026-12-04 张老师定：后台练习数据页按 UID 查询最近对局「可回看」）。
// 复用站内回放引擎 VideoReplayProvider + VideoReplayBoard（控制条/进度/统计面板/
// 小鼠标/败局红雷揭示全部现成）；数据源＝/api/admin/ranked-replay/<uid>/<gameId>
// 现取权威进程快照转 EVF（鉴权 + no-store）。跳转独立页面是张老师定的形态。
//
// ⚠️ 回放组件的版图样式按前台详情页作用域写（#video_view .play_board.zoom_* 银框
// 与倍率），本页用同构外壳 <ul id="video_view"><li className="main"> 包住棋盘，
// 让既有 CSS 原样生效——零新增样式、与详情页观感一致。
//
// 2026-12-07 非排行练习局（张老师定「非排行练习模式也要存录像备查」）：gameId 以
// "p-" 开头＝客户端自报录像（lib/practice-rep 落盘）。页面明确标「练习·客户端自报」
// 并展示服务端重放校验结果；盘面取自落盘 meta 的 EVF 原件（parseEvf 读头）。

import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { BOARD_SIZE, type VideoLevel } from "@/lib/config";
import { fetchAuthoritySnapshot } from "@/lib/admin/ranked-games";
import { readPracticeRepEvf } from "@/lib/practice-rep";
import { parseEvf } from "@/lib/evf";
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

  const user = await prisma.user.findUnique({ where: { id: BigInt(uid) }, select: { chineseName: true, englishName: true } }).catch(() => null);
  /* 统一的展示模型：排行局来自权威快照，练习局来自落盘 EVF（p- 前缀） */
  type View = {
    mode: "ranked" | "practice";
    level: string; nf: boolean; width: number; height: number; mines: number; bbbv: number;
    scoreMs: number; won: boolean; hit: number; finishedAt: number;
    check: import("@/lib/practice-rep").PracticeRepCheck | null;
    /** 整盘串：* 雷 / 数字邻雷数（与 video_info.board 同编码，Board 组件直接可用） */
    board: string;
  };
  let view: View | null = null;
  if (gameId.startsWith("p-")) {
    const rep = readPracticeRepEvf(uid, gameId);
    if (rep) {
      try {
        const v = parseEvf(rep.evf);
        view = {
          mode: "practice", level: rep.meta.level, nf: rep.meta.nf, width: v.width, height: v.height,
          mines: v.mines, bbbv: v.bbbv, scoreMs: rep.meta.scoreMs, won: rep.meta.won, hit: -1,
          finishedAt: rep.meta.finishedAt, check: rep.meta.check, board: v.board,
        };
      } catch { view = null; }
    }
  } else {
    const snap = await fetchAuthoritySnapshot(uid, gameId);
    if (snap) {
      view = {
        mode: "ranked", level: snap.level, nf: snap.nf, width: snap.width, height: snap.height,
        mines: snap.mines, bbbv: snap.bbbv, scoreMs: snap.scoreMs, won: snap.won, hit: snap.hit,
        finishedAt: snap.overAt || snap.startedAt, check: null,
        board: snap.board.map((m) => (m ? "*" : "0")).join(""),
      };
    }
  }
  if (!view) notFound();

  const level = (["beg", "int", "exp"].includes(view.level) ? view.level : "beg") as VideoLevel;
  const dim = BOARD_SIZE[level] ?? BOARD_SIZE.beg;
  const board = view.board;
  const name = user?.chineseName || user?.englishName || `#${uid}`;
  // board_{id} 只是页面内定位棋盘 DOM 的钩子；本页恒只有一个棋盘，直接用 uid（正整数）
  const boardId = uid;

  return (
    <VideoReplayProvider
      boardId={boardId}
      filepath="x.evf"
      srcUrl={`/api/admin/ranked-replay/${uid}/${gameId}`}
      realTimeMs={view.scoreMs}
      level={level}
      noflag={view.nf}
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
        <span>
          模式{" "}
          {view.mode === "ranked" ? (
            <span className="admin_tag info" title="服务端权威对局（权威进程落盘）">排行</span>
          ) : (
            <span className="admin_tag warn" title="录像由玩家浏览器生成上传（客户端自报），仅供参考">练习·客户端自报</span>
          )}
        </span>
        {view.check && (
          <span>
            校验{" "}
            {view.check.ok ? (
              <span className="rp_chk rp_chk_ok" title="服务端重放：胜负、用时、3BV 与事件流自洽">自洽</span>
            ) : (
              <span className="rp_chk rp_chk_bad">不符：{view.check.issues.join("；")}</span>
            )}
          </span>
        )}
        <span>级别 {LEVEL_NAMES[level] ?? level}</span>
        <span>{view.nf ? "NF" : "标雷"}</span>
        <span>{dim.x}×{dim.y} · {view.mines} 雷 · 3BV {view.bbbv}{view.check ? `（完成 ${view.check.solvedBv}）` : ""}</span>
        <span>时间 {fmtTime(view.finishedAt)}</span>
        <span>
          结果{" "}
          <span className={`admin_tag ${view.won ? "ok" : "bad"}`}>{view.won ? "胜局" : "败局"}</span>
        </span>
        {view.mode === "ranked" && !view.won && view.hit >= 0 && <span>踩中格 #{view.hit}</span>}
        <span>用时 {(view.scoreMs / 1000).toFixed(2)} 秒</span>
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
