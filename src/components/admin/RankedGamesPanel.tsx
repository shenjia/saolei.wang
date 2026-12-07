// 后台「按 UID 查询最近对局」面板（2026-12-04 张老师定：排行模式练习无论胜负都落盘
// 备查；后台练习数据页支持按 UID 查询最近对局（时间/成绩/级别/3BV 完成进度）并可回看）。
// 数据源（2026-12-07 张老师定「非排行练习模式也要存录像备查；后台标注每次练习是否
// 排行模式」）：两类合并——排行局＝各权威进程落盘快照（服务端权威，胜 30 天/败 7 天）；
// 非排行练习局＝客户端自报 EVF 落盘（lib/practice-rep，7 天，带服务端重放校验结果）。
// **每行标注模式**；练习局明确标「练习·客户端自报」，校验不过标红并列出不符项。
// URL ?uid= 承载查询状态（可分享）。回看＝跳转独立回放页（张老师定）。

import Link from "next/link";
import { AdminCard } from "@/components/admin/Widgets";
import { listAllGames, type AdminGameRow } from "@/lib/admin/ranked-games";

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
  const res = await listAllGames(uid, 50);
  const down = res.nodes.filter((n) => !n.ok);
  return (
    <AdminCard
      title={`UID ${uid} 最近对局`}
      more={
        <>
          排行 {res.rankedCount} 盘（胜 30 天/败 7 天） · 练习 {res.practiceCount} 盘（7 天）
          {down.length > 0 && (
            <span style={{ color: "#f92672", marginLeft: 8 }}>
              ⚠ 不可达节点：{down.map((n) => n.name).join("、")}（该节点上的对局未计入）
            </span>
          )}
        </>
      }
    >
      {res.practiceErrors > 0 && (
        <div className="admin_empty" style={{ color: "#f92672" }}>⚠ 有 {res.practiceErrors} 份练习局记录损坏无法读取</div>
      )}
      {res.items.length === 0 ? (
        <div className="admin_empty">
          该 UID 暂无对局记录。排行败局自 2026-12-04 起落盘（7 天轮转）；非排行练习局录像自
          2026-12-07 起落盘（仅登录用户、7 天轮转）。此前的对局未留存。
        </div>
      ) : (
        <div className="admin_scroll">
          <table className="admin_table">
            <thead>
              <tr>
                <th>时间</th>
                <th>模式</th>
                <th>结果</th>
                <th>级别</th>
                <th className="num">用时</th>
                <th className="num">3BV</th>
                <th className="num">已完成 3BV</th>
                <th className="num">进度</th>
                <th>模式</th>
                <th>校验</th>
                <th>gameId</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {res.items.map((g: AdminGameRow) => {
                const pct = g.solvedBv != null && g.bbbv > 0 ? Math.round((g.solvedBv / g.bbbv) * 100) : null;
                const bad = g.mode === "practice" && g.check && !g.check.ok;
                return (
                  <tr key={g.gameId} className={bad ? "rp_bad" : undefined}>
                    <td>{fmtTime(g.finishedAt)}</td>
                    <td>
                      {g.mode === "ranked" ? (
                        <span className="admin_tag info" title="排行模式：服务端权威对局，录像由权威进程落盘">排行</span>
                      ) : (
                        <span className="admin_tag warn" title="非排行练习模式：录像由玩家浏览器生成上传（客户端自报），服务端只校验事件流与盘面是否自洽">练习·自报</span>
                      )}
                    </td>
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
                      {g.mode === "ranked" ? (
                        <span className="rp_chk rp_chk_ok" title="权威进程数据，无需校验">权威</span>
                      ) : g.check ? (
                        g.check.ok ? (
                          <span className="rp_chk rp_chk_ok" title="服务端重放：胜负、用时、3BV 均与事件流自洽">自洽</span>
                        ) : (
                          <span className="rp_chk rp_chk_bad" title={g.check.issues.join("；")}>不符</span>
                        )
                      ) : (
                        <span className="rp_chk">—</span>
                      )}
                    </td>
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
