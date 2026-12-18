// 管理后台 · 奖金管理页（2026-11-30 张老师需求）
// 入口：比赛清单「操作」列 → 已结束比赛「奖金管理」。
// 页面：已完赛选手按名次排序；奖金列＝名次奖励 / 完赛奖励（默认两列）+ 自定义列；
//       末尾「总计」+ 每人「已发放/未发放」胶囊开关；顶部「一键填写」「添加列」。
// 数据：服务端 RSC 直出全量（百人级一张表，不分页——管理员要一眼看全核钱）；
//       客户端组件持本地副本，单元格失焦才保存、开关点击即存（见 PrizeTable）。

import Link from "next/link";
import { prisma } from "@/lib/db";
import { tourStatus, parsePrizePlan, parseScoreConfig } from "@/lib/tournament";
import { loadPrizeSnapshot, columnTotals, paidTotalOf } from "@/lib/tournament-prize";
import { MESSAGE_CONTENT_LIMIT } from "@/lib/message";
import { AdminCard } from "@/components/admin/Widgets";
import { PrizeTable, type PrizeUser } from "@/components/admin/PrizeTable";

export const dynamic = "force-dynamic";
export const metadata = { title: "奖金管理 | 管理后台" };

/** Unix 秒 → 北京时间 "YYYY-MM-DD HH:mm"（同清单页） */
function cstStr(sec: number): string {
  const d = new Date((sec + 8 * 3600) * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

const gold = { color: "#fdc61a" } as const;
const dim = { color: "#75715e" } as const;

/** 比赛是否已结束（渲染期取当前时刻的判定放在非组件函数里，页面本身 force-dynamic） */
function isEnded(startTime: bigint, endTime: bigint): boolean {
  return tourStatus(startTime, endTime, Math.floor(Date.now() / 1000)) === "ended";
}

export default async function AdminTournamentPrizePage({ params }: { params: Promise<{ id: string }> }) {
  const { id: idStr } = await params;
  const id = Number(idStr);
  if (!Number.isInteger(id) || id <= 0) {
    return (
      <div className="admin_page_head">
        <h1>奖金管理</h1>
        <p className="admin_note">无效的比赛 ID</p>
      </div>
    );
  }
  const comp = await prisma.tournament.findUnique({ where: { id: BigInt(id) } });
  if (!comp) {
    return (
      <div className="admin_page_head">
        <h1>奖金管理</h1>
        <p className="admin_note">
          比赛 #{id} 不存在 · <Link className="link" href="/admin/tournaments">返回清单</Link>
        </p>
      </div>
    );
  }
  const ended = isEnded(comp.startTime, comp.endTime);
  const { snap, dirty, aiNote, updateTime } = await loadPrizeSnapshot(id);
  // 成绩列的格式化数据项（与排行榜详情页同口径：score_config.metric，非法回退 time）
  const tourMetric = parseScoreConfig(comp.scoreMode, comp.scoreConfig)?.metric ?? "time";

  // 名字/头像一次取齐
  const uids = snap.rows.map((r) => r.uid);
  const users = uids.length
    ? await prisma.user.findMany({
        where: { id: { in: uids.map((n) => BigInt(n)) } },
        select: { id: true, chineseName: true, englishName: true, sex: true },
      })
    : [];
  const userMap = new Map(users.map((u) => [Number(u.id), u]));
  const userList: PrizeUser[] = snap.rows.map((r) => {
    const u = userMap.get(r.uid);
    return {
      uid: r.uid,
      name: u?.chineseName || (u?.englishName ? `@${u.englishName}` : `UID ${r.uid}`),
      englishName: u?.englishName ?? "",
      sex: u?.sex ?? 1,
    };
  });

  const totals = columnTotals(snap);
  const grand = Object.values(totals).reduce((s, v) => s + v, 0);
  const paid = paidTotalOf(snap);
  const paidCount = snap.rows.filter((r) => r.paid).length;
  const prizeLines = parsePrizePlan(comp.prizePlan);

  return (
    <>
      <div className="admin_page_head">
        <h1>
          <Link className="link" href="/admin/tournaments">比赛管理</Link>
          {" / "}
          <Link className="link" href={`/admin/tournaments/${id}`}>{comp.name}</Link>
          {" / "}
          奖金管理
        </h1>
        <span className="sub">
          #{comp.id} · 总奖金 <b style={gold}>¥{comp.prizeTotal.toLocaleString("en-US")}</b> · 完赛 {snap.rows.length} 人
          {dirty ? " · 名单已按最新完赛结果同步" : ""}
        </span>
      </div>

      {!ended && (
        <div className="admin_note" style={{ marginBottom: 10 }}>
          ⚠️ 本场比赛尚未结束，名次仍会变化，奖金分配以结束后的最终名次为准。
        </div>
      )}

      <AdminCard
        title="奖金分配"
        tight
        more={
          <span style={{ fontSize: 12, color: "#939387" }}>
            已填合计 <b style={gold}>¥{grand.toLocaleString("en-US", { minimumFractionDigits: 2 })}</b>
            {" · "}已发放 <b style={{ color: "#a6e22e" }}>{paidCount}</b> 人 ¥{paid.toLocaleString("en-US", { minimumFractionDigits: 2 })}
            {comp.prizeTotal > 0 && grand > comp.prizeTotal ? (
              <>
                {" · "}
                <span style={{ color: "#f92672" }}>超出总奖金 ¥{(grand - comp.prizeTotal).toFixed(2)}</span>
              </>
            ) : null}
          </span>
        }
      >
        {snap.rows.length === 0 ? (
          <div className="admin_empty">本场比赛还没有完赛选手（需先配置成绩计算方式并挂接录像）</div>
        ) : (
          <PrizeTable
            tournamentId={id}
            prizeTotal={comp.prizeTotal}
            hasPlan={!!comp.prizePlan.trim()}
            metric={tourMetric}
            scoreMode={comp.scoreMode}
            initialColumns={snap.columns}
            initialRows={snap.rows}
            users={userList}
            contentLimit={MESSAGE_CONTENT_LIMIT}
          />
        )}
      </AdminCard>

      {/* 分配方案原文 + AI 解读留档 */}
      <AdminCard title="分配方案与 AI 解读" tight>
        <div style={{ display: "flex", gap: 16, flexWrap: "wrap", alignItems: "flex-start" }}>
          <div style={{ flex: "1 1 260px", minWidth: 0 }}>
            <div className="admin_hint" style={{ marginBottom: 6 }}>比赛信息里的「分配方案」原文（「一键填写」据此解读）</div>
            <div style={{ whiteSpace: "pre-line", color: "#d5d5c8", fontSize: 13, lineHeight: 1.7 }}>
              {prizeLines.length ? prizeLines.join("\n") : <span style={dim}>—（未填写，请先在比赛信息里填写分配方案）</span>}
            </div>
          </div>
          <div style={{ flex: "2 1 360px", minWidth: 0 }}>
            <div className="admin_hint" style={{ marginBottom: 6 }}>
              AI 解读留档{aiNote && updateTime ? `（${cstStr(updateTime)}）` : ""}
            </div>
            {aiNote ? (
              <div style={{ color: "#d5d5c8", fontSize: 13, lineHeight: 1.7, whiteSpace: "pre-wrap" }}>{aiNote}</div>
            ) : (
              <div style={{ ...dim, fontSize: 13 }}>—（尚未一键填写）</div>
            )}
          </div>
        </div>
      </AdminCard>
    </>
  );
}
