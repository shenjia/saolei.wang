// 管理后台 · 比赛管理（2026-11-13 张老师需求）
// 清单置顶（状态 tab 筛选：全部/进行中/未开始/已结束，URL ?st= 承载）+ 发起比赛表单。
// 状态配色（张老师 11-13 定）：进行中绿 / 未开始金 / 已结束灰。
// 前台 /tournaments 读同一份数据；列表排序与前台一致＝进行中 → 未开始 → 已结束。

import Link from "next/link";
import { prisma } from "@/lib/db";
import { tourStatus, parseScoreConfig, getTourFinishersBulk } from "@/lib/tournament";
import { AdminAction } from "@/components/admin/AdminAction";
import { RowEditButton } from "@/components/admin/RowEditButton";
import { AdminCard, AdminPager } from "@/components/admin/Widgets";
import { TournamentForm } from "@/components/admin/TournamentForm";
import { FinisherListPopover } from "@/components/admin/FinisherListPopover";
import { MESSAGE_CONTENT_LIMIT } from "@/lib/message";
import { parseTourClients } from "@/lib/tour-clients";

export const dynamic = "force-dynamic";
export const metadata = { title: "比赛管理 | 管理后台" };

/** 清单分页：每页最多 10 场（2026-11-19 张老师需求） */
const PAGE_SIZE = 10;

type StatusKey = ReturnType<typeof tourStatus>;

/** Unix 秒 → 北京时间 "YYYY-MM-DD HH:mm"（+8h 后按 UTC 取字段，免时区歧义） */
function cstStr(sec: number): string {
  const d = new Date((sec + 8 * 3600) * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

const STATUS_LABEL = { active: "进行中", upcoming: "未开始", ended: "已结束" } as const;
/** 状态配色（2026-11-13 张老师定）：进行中绿 #a6e22e / 未开始金 #fdc61a / 已结束灰 */
const STATUS_COLOR = { active: "#a6e22e", upcoming: "#fdc61a", ended: "#939387" } as const;

const ST_TABS: { key: string; label: string; cls: string }[] = [
  { key: "", label: "全部", cls: "ctab_all" },
  { key: "active", label: "进行中", cls: "ctab_active" },
  { key: "upcoming", label: "未开始", cls: "ctab_upcoming" },
  { key: "ended", label: "已结束", cls: "ctab_ended" },
];

export default async function AdminCompetitionsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  const st = sp.st === "active" || sp.st === "upcoming" || sp.st === "ended" ? sp.st : "";
  const page = Math.max(1, parseInt(sp.page ?? "1", 10) || 1);

  const now = Math.floor(Date.now() / 1000);
  const [all, regCounts, videoCounts, videoHolders] = await Promise.all([
    prisma.tournament.findMany({ orderBy: { startTime: "asc" } }),
    // 报名人数（张老师 2026-11-19 定：与参赛人数分开统计，不冲突；后台恒显示）
    prisma.tournamentEntry.groupBy({ by: ["tournamentId"], _count: { tournamentId: true } }),
    // 参赛录像数（口径与详情页统计一致：tournamentId 挂接 + 未屏蔽 status!=0）
    prisma.video.groupBy({
      by: ["tournamentId"],
      where: { tournamentId: { not: null }, status: { not: 0 } },
      _count: { tournamentId: true },
    }),
    // 参赛人数原料：挂接录像持有者（distinct user，getTourDetailStats 同源）
    prisma.video.findMany({
      where: { tournamentId: { not: null }, status: { not: 0 } },
      select: { tournamentId: true, user: true },
    }),
  ]);
  const regMap = new Map(regCounts.map((c) => [c.tournamentId.toString(), c._count.tournamentId]));
  const videoMap = new Map(
    videoCounts.filter((v) => v.tournamentId !== null).map((v) => [v.tournamentId!.toString(), v._count.tournamentId]),
  );
  // 参赛人数：先按比赛聚合 distinct 持有者（与 getTourDetailStats.entries 同口径）
  const holderMap = new Map<string, Set<string>>();
  for (const v of videoHolders) {
    const key = v.tournamentId!.toString();
    let set = holderMap.get(key);
    if (!set) holderMap.set(key, (set = new Set()));
    set.add(v.user.toString());
  }

  // 发起人姓名一次取齐（发起人为后台填写，量小；查无此人兜底显示 #ID）
  const creatorIds = [...new Set(all.map((r) => r.creatorId.toString()))];
  const creators = await prisma.user.findMany({
    where: { id: { in: creatorIds.map((s) => BigInt(s)) } },
    select: { id: true, chineseName: true },
  });
  const creatorMap = new Map(creators.map((u) => [u.id.toString(), u.chineseName]));

  // 排序与前台一致：进行中 → 未开始 → 已结束；再按 tab 筛选
  const order = { active: 0, upcoming: 1, ended: 2 } as const;
  const sorted = [...all].sort((a, b) => {
    const sa = tourStatus(a.startTime, a.endTime, now);
    const sb = tourStatus(b.startTime, b.endTime, now);
    if (sa !== sb) return order[sa] - order[sb];
    return Number(b.startTime) - Number(a.startTime);
  });
  const rows = st ? sorted.filter((r) => tourStatus(r.startTime, r.endTime, now) === st) : sorted;
  // 分页：筛选后切片，页码越界兜底回最后一页
  const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount);
  const pageRows = rows.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  // 完赛统计（2026-11-22 张老师需求）：当前页批量算（getTourFinishersBulk 与详情页
  // 同口径），完赛名单玩家中文名一次取齐供弹层显示
  const finisherMap = await getTourFinishersBulk(pageRows.map((r) => Number(r.id)));
  const finisherUids = [...new Set([...finisherMap.values()].flat().map((n) => BigInt(n)))];
  const finisherUsers = finisherUids.length
    ? await prisma.user.findMany({
        where: { id: { in: finisherUids } },
        select: { id: true, chineseName: true, englishName: true },
      })
    : [];
  const finisherNameMap = new Map(
    finisherUsers.map((u) => [Number(u.id), u.chineseName || (u.englishName ? `@${u.englishName}` : `UID ${u.id}`)]),
  );

  return (
    <>
      <div className="admin_page_head">
        <h1>比赛管理</h1>
        <span className="sub">
          前台 <a href="/tournaments" target="_blank" rel="noopener noreferrer">saolei.wang/tournaments</a>{" "}
          展示同一份数据 · 共 {rows.length} 场 · 每页 {PAGE_SIZE} 场
        </span>
      </div>

      <AdminCard title="比赛清单" tight>
        {/* 状态筛选 tab（URL ?st= 承载，玩家管理页签同款惯例） */}
        <div className="admin_filterbar">
          {ST_TABS.map(({ key, label, cls }) => (
            <Link
              key={key || "all"}
              href={key ? `/admin/tournaments?st=${key}` : "/admin/tournaments"}
              className={`admin_btn ${cls}${st === key ? " on" : ""}`}
            >
              {label}
            </Link>
          ))}
        </div>
        <div className="admin_scroll">
          <table className="admin_table">
            <thead>
              <tr>
                <th className="c">ID</th>
                <th>比赛全名</th>
                <th>简称</th>
                <th>标识</th>
                <th className="c">公开</th>
                <th>发起人</th>
                <th className="c">报名人数</th>
                <th className="c">参赛人数</th>
                <th className="c">完赛人数</th>
                <th className="c">参赛录像</th>
                <th className="c">总奖金</th>
                <th>开始时间（北京）</th>
                <th>结束时间（北京）</th>
                <th className="ops">操作</th>
              </tr>
            </thead>
            <tbody>
              {pageRows.map((r) => {
                const stKey = tourStatus(r.startTime, r.endTime, now);
                return (
                  <tr key={r.id.toString()}>
                    <td className="c sub">{r.id.toString()}</td>
                    <td>
                      <Link className="link" href={`/admin/tournaments/${r.id}`}>
                        {r.name}
                      </Link>
                      {/* 状态并入全名括号（张老师 11-13：不再单列），文字保留状态配色；点全名进后台详情页（11-13 四期） */}
                      <span style={{ color: STATUS_COLOR[stKey] }}>（{STATUS_LABEL[stKey]}）</span>
                    </td>
                    <td className="sub">{r.shortName}</td>
                    <td className="mono sub">{r.code || "—"}</td>
                    {/* 公开开关（2026-12-25 张老师需求）：不公开=草稿态仅后台可见。
                        配色同状态约定：公开绿 / 不公开灰 */}
                    <td className="c">
                      <span style={{ color: r.isPublic ? "#a6e22e" : "#939387" }}>
                        {r.isPublic ? "公开" : "不公开"}
                      </span>
                    </td>
                    <td className="sub">{creatorMap.get(r.creatorId.toString()) ?? `#${r.creatorId}`}</td>
                    <td className="c">{regMap.get(r.id.toString()) ?? 0}</td>
                    <td className="c">{holderMap.get(r.id.toString())?.size ?? 0}</td>
                    {/* 完赛人数：可点击弹名单（赞助按完赛名单发放，2026-11-22 张老师需求） */}
                    <td className="c">
                      <FinisherListPopover
                        tournamentId={Number(r.id)}
                        tournamentName={r.name}
                        count={(finisherMap.get(Number(r.id)) ?? []).length}
                        names={(finisherMap.get(Number(r.id)) ?? []).map((uid) => finisherNameMap.get(uid) ?? `UID ${uid}`)}
                        contentLimit={MESSAGE_CONTENT_LIMIT}
                      />
                    </td>
                    <td className="c">{videoMap.get(r.id.toString()) ?? 0}</td>
                    <td className="c" style={{ color: "#fdc61a" }}>¥{r.prizeTotal.toLocaleString("en-US")}</td>
                    <td className="mono" style={{ whiteSpace: "nowrap" }}>
                      {cstStr(Number(r.startTime))}
                    </td>
                    <td className="mono" style={{ whiteSpace: "nowrap" }}>
                      {cstStr(Number(r.endTime))}
                    </td>
                    <td className="ops">
                      <RowEditButton
                        event="sl-comp-edit"
                        detail={{
                          id: Number(r.id),
                          name: r.name,
                          shortName: r.shortName,
                          // 英文版四项（2026-12-10）：回填进编辑表单
                          nameEn: r.nameEn,
                          shortNameEn: r.shortNameEn,
                          prizePlanEn: r.prizePlanEn,
                          rulesEn: r.rulesEn,
                          code: r.code ?? "",
                          alias: r.alias ?? "",
                          windowHours: r.windowHours ?? 0,
                          // 公开开关（2026-12-25）：回填进编辑表单
                          isPublic: r.isPublic,
                          rules: r.rules,
                          creatorId: Number(r.creatorId),
                          prizeTotal: r.prizeTotal,
                          prizePlan: r.prizePlan,
                          levels: r.includeLevels.split(","),
                          // 支持客户端（2026-12-11）：回填进编辑表单（空串→[] 未勾选）
                          clients: parseTourClients(r.clients),
                          scoreMode: r.scoreMode,
                          scoreConf: parseScoreConfig(r.scoreMode, r.scoreConfig),
                          scoreMetric: parseScoreConfig(r.scoreMode, r.scoreConfig)?.metric ?? "time",
                          scoreDesc: parseScoreConfig(r.scoreMode, r.scoreConfig)?.desc,
                          startSec: Number(r.startTime),
                          endSec: Number(r.endTime),
                        }}
                      />{" "}
                      {/* 奖金管理（2026-11-30 张老师需求）：只有已结束的比赛才显示入口——
                          奖金按最终名次发，进行中名次还会变 */}
                      {stKey === "ended" && (
                        <>
                          <Link className="admin_btn sm" href={`/admin/tournaments/${r.id}/prize`} prefetch={false}>
                            奖金管理
                          </Link>{" "}
                        </>
                      )}
                      {/* 公开开关快速切换（2026-12-25 张老师需求）：不公开=草稿态仅后台可见，
                          准备好一键公开；公开后也可随时收回。表单内亦有同款勾选 */}
                      <AdminAction
                        op="tournament.setPublic"
                        params={{ id: r.id.toString(), val: !r.isPublic }}
                        label={r.isPublic ? "取消公开" : "公开"}
                        variant={r.isPublic ? "danger" : "primary"}
                        confirm={
                          r.isPublic
                            ? `确认将比赛设为不公开？\n${r.name}（#${r.id}）将从前台全部入口隐藏，仅后台可见`
                            : `确认公开这场比赛？\n${r.name}（#${r.id}）将出现在前台比赛列表等入口`
                        }
                      />{" "}
                      <AdminAction
                        op="tournament.delete"
                        params={{ id: r.id.toString() }}
                        label="删除"
                        variant="danger"
                        confirm={`确认删除这场比赛？\n${r.name}（#${r.id}，报名记录一并删除，不可恢复）`}
                      />
                    </td>
                  </tr>
                );
              })}
              {pageRows.length === 0 && (
                <tr>
                  <td colSpan={14}>
                    <div className="admin_empty">
                      {st ? "该状态下暂无比赛" : "还没有比赛，用下方表单发起第一场"}
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {/* 分页（2026-11-19 张老师需求：每页最多 10 场；复用后台标准 AdminPager，保留 st 筛选参数） */}
        <AdminPager base="/admin/tournaments" params={{ st: st || undefined }} page={safePage} total={rows.length} pageSize={PAGE_SIZE} />
      </AdminCard>

      {/* 表单卡标题在 TournamentForm 内部管理（2026-11-19 张老师定：编辑态自动改
          「编辑比赛信息」并滚动到表单，提交后回滚「发起比赛」） */}
      <AdminCard>
        <div className="admin_note" style={{ marginBottom: 10 }}>
          起止时间按北京时间填写；统一比赛标识默认留空（比赛开始时自动生成，开始后不可更改）。
          比赛结束后可在「操作」列进入「奖金管理」分配与登记发放。
        </div>
        <TournamentForm />
      </AdminCard>
    </>
  );
}
