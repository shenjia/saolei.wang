// 后台「按 UID 查询最近对局」面板（2026-12-04 张老师定：排行模式练习无论胜负都落盘
// 备查；后台练习数据页支持按 UID 查询最近对局（时间/成绩/级别/3BV 完成进度）并可回看）。
// 数据源＝各权威进程落盘快照（胜局 30 天 / 败局 7 天轮转），经 lib/admin/ranked-games
// 聚合。URL ?uid= 承载查询状态（可分享）。回看＝跳转独立回放页（张老师定）。

import Link from "next/link";
import { AdminCard } from "@/components/admin/Widgets";
import { listRankedGames, type RankedGameItem } from "@/lib/admin/ranked-games";

const LEVEL_NAMES: Record<string, string> = { beg: "初级", int: "中级", exp: "高级" };

function fmtTime(ms: number): string {
  if (!ms || !Number.isFinite(ms)) return "—";
  // +08:00 固定格式（与后台其它时刻展示同口径）
  const d = new Date(ms + 8 * 3600 * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

function fmtScore(ms: number): string {
  return (ms / 1000).toFixed(2);
}

export async function RankedGamesPanel({ uid }: { uid: number }) {
  const res = await listRankedGames(uid, 50);
  const down = res.nodes.filter((n) => !n.ok);
  return (
    <AdminCard
      title={`UID ${uid} 最近对局（排行模式，含胜败）`}
      more={
        <>
          共 {res.total} 盘 · 败局保留 7 天 / 胜局 30 天
          {down.length > 0 && (
            <span style={{ color: "#f92672", marginLeft: 8 }}>
              ⚠ 不可达节点：{down.map((n) => n.name).join("、")}（该节点上的对局未计入）
            </span>
          )}
        </>
      }
    >
      {res.items.length === 0 ? (
        <div className="admin_empty">
          该 UID 暂无排行局记录（败局自 2026-12-04 起落盘、保留 7 天；此前败局未留存。
          另请注意：非排行的在线练习局不经权威进程，不在此列）
        </div>
      ) : (
        <div className="admin_scroll">
          <table className="admin_table">
            <thead>
              <tr>
                <th>时间</th>
                <th>结果</th>
                <th>级别</th>
                <th className="num">用时</th>
                <th className="num">3BV</th>
                <th className="num">已完成 3BV</th>
                <th className="num">进度</th>
                <th>模式</th>
                <th>gameId</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {res.items.map((g: RankedGameItem) => {
                const pct = g.solvedBv != null && g.bbbv > 0 ? Math.round((g.solvedBv / g.bbbv) * 100) : null;
                return (
                  <tr key={g.gameId}>
                    <td>{fmtTime(g.finishedAt)}</td>
                    <td>
                      <span className={`admin_tag ${g.won ? "ok" : "bad"}`}>{g.won ? "胜" : "败"}</span>
                    </td>
                    <td>
                      <span className={`admin_tag ${g.level === "beg" ? "lv_beg" : g.level === "int" ? "lv_int" : "lv_exp"}`}>
                        {LEVEL_NAMES[g.level] ?? g.level}
                      </span>
                    </td>
                    <td className="num">{fmtScore(g.scoreMs)}秒</td>
                    <td className="num">{g.bbbv}</td>
                    <td className="num">{g.solvedBv ?? "—"}</td>
                    <td className="num">{pct != null ? `${pct}%` : "—"}</td>
                    <td>{g.nf ? "NF" : "标雷"}</td>
                    <td>
                      <span className="rp_gid" title={g.gameId}>{g.gameId}</span>
                    </td>
                    <td>
                      <Link className="admin_btn" href={`/admin/practice/replay/${uid}/${g.gameId}`} target="_blank" rel="noopener">
                        回看
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </AdminCard>
  );
}
