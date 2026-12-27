// 管理后台 · 比赛详情（2026-11-13 四期 张老师需求）
// 清单点比赛全名进入：上半比赛基本信息，下半录像列表 + 玩家列表（各自分页）。
// 录像列：ID/玩家/级别/time/3BV/s/3BV/审核状态/播放/上传时间/操作（移出比赛）。
// 玩家列：ID/人名/军衔/录像数/当前成绩——成绩按比赛配置的计算方式算（越小越好），
//         玩家=有录像挂在本比赛的人（含屏蔽录像的拥有者，成绩只认有效录像）。
// 移出比赛复用 video.tournament op（tournamentId=0 解除挂接）。

import Link from "next/link";
import type { ReactNode } from "react";
import { prisma } from "@/lib/db";
import {
  tourStatus,
  computePlayerScores,
  compareTourScores,
  scoreAppearTimes,
  parseScoreConfig,
  parsePrizePlan,
  scoreModeDesc,
} from "@/lib/tournament";
import { fmtTourScoreMode, type DigitCountItemKey, type TourMetricKey } from "@/lib/tour-metric";
import { dualTitles } from "@/lib/title-system";
import { LEVELS, LEVEL_NAMES, type Level } from "@/lib/config";
import { scoreTime } from "@/lib/format";
import { AdminAction } from "@/components/admin/AdminAction";
import { AdminCard, AdminPager, LevelTag, StatusTag } from "@/components/admin/Widgets";
import { TourAddVideosDialog } from "@/components/admin/TourAddVideosDialog";
import { AvatarCell, TitleBadge } from "@/components/Cells";
import { TOUR_CLIENT_META, parseTourClients } from "@/lib/tour-clients";

export const dynamic = "force-dynamic";
export const metadata = { title: "比赛详情 | 管理后台" };

type StatusKey = ReturnType<typeof tourStatus>;

/** Unix 秒 → 北京时间 "YYYY-MM-DD HH:mm"（同清单页） */
function cstStr(sec: number): string {
  const d = new Date((sec + 8 * 3600) * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

const STATUS_LABEL = { active: "进行中", upcoming: "未开始", ended: "已结束" } as const;
const STATUS_COLOR = { active: "#a6e22e", upcoming: "#fdc61a", ended: "#939387" } as const;

const PAGE_SIZE = 20;

/** 方向提示短语（成绩口径脚注） */
function metricDirNote(metric: TourMetricKey, desc: boolean): string {
  return desc ? "该数据项越大越好" : "该数据项越小越好";
}

export default async function AdminCompetitionDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { id: idStr } = await params;
  const sp = await searchParams;
  const id = Number(idStr);
  if (!Number.isInteger(id) || id <= 0) {
    return (
      <div className="admin_page_head">
        <h1>比赛详情</h1>
        <p className="admin_note">无效的比赛 ID</p>
      </div>
    );
  }

  const comp = await prisma.tournament.findUnique({ where: { id: BigInt(id) } });
  if (!comp) {
    return (
      <div className="admin_page_head">
        <h1>比赛详情</h1>
        <p className="admin_note">
          比赛 #{id} 不存在 · <Link className="link" href="/admin/tournaments">返回清单</Link>
        </p>
      </div>
    );
  }

  const now = Math.floor(Date.now() / 1000);
  const stKey = tourStatus(comp.startTime, comp.endTime, now);

  // 本比赛全部挂接录像（含屏蔽，后台看全貌）+ 成绩字段分表取（Video/VideoInfo 无 relation）
  const [allVideos, entryCount] = await Promise.all([
    prisma.video.findMany({
      where: { tournamentId: BigInt(id) },
      select: { id: true, user: true, level: true, status: true, createTime: true },
      orderBy: [{ createTime: "desc" }, { id: "desc" }],
    }),
    prisma.tournamentEntry.count({ where: { tournamentId: BigInt(id) } }),
  ]);
  // 计分数据项取值（2026-11-21 多数据项）：metric 解析 + 按项取数（3bvs/ioe/thrp/cp 走 video_metrics）
  const tourConf = parseScoreConfig(comp.scoreMode, comp.scoreConfig);
  const isDigit = comp.scoreMode === "digit_count" && !!tourConf;
  const digitItems = tourConf?.digitItems ?? [];
  const infos = await prisma.videoInfo.findMany({
    where: { id: { in: allVideos.map((v) => v.id) } },
    // board（2026-12-18）：digit_count 选中「地图数字」统计项时参与算分
    select: { id: true, realTime: true, board3bv: true, noRecord: true, ...(isDigit && digitItems.includes("map") ? { board: true } : {}) },
  });
  const infoMap = new Map(infos.map((i) => [i.id, i]));
  const metric: TourMetricKey = tourConf?.metric ?? "time";
  const desc = tourConf?.desc ?? false;
  const digitNeedsMetrics = digitItems.some((k) => k === "3bvs" || k === "ioe" || k === "stnb");
  const needsMetrics = isDigit ? digitNeedsMetrics : metric !== "time" && metric !== "3bv";
  const metricsRows = needsMetrics
    ? await prisma.videoMetrics.findMany({
        where: { id: { in: allVideos.map((v) => v.id) } },
        select: { id: true, bvs: true, ioe: true, thrp: true, cp: true, stnb: true },
      })
    : [];
  const metricsMap = new Map(metricsRows.map((m) => [m.id, m]));
  /** digit_count 单盘 vals/board 组装（与 lib/tournament.digitAttach 同口径） */
  const digitValsOf = (vid: bigint): { vals: Partial<Record<DigitCountItemKey, number>>; board: string } => {
    const info = infoMap.get(vid);
    const m = metricsMap.get(vid);
    const vals: Partial<Record<DigitCountItemKey, number>> = {};
    if (info) {
      if (info.realTime > 0) vals.time = info.realTime;
      if (info.board3bv > 0) vals["3bv"] = info.board3bv;
    }
    if (m) {
      if (m.bvs > 0) vals["3bvs"] = m.bvs;
      if (m.ioe > 0) vals.ioe = m.ioe;
      if (m.stnb > 0) vals.stnb = m.stnb;
    }
    return { vals, board: info && "board" in info && info.board ? info.board : "" };
  };
  const metricValueOf = (vid: bigint): number => {
    if (isDigit) return 0; // digit_count：算分走 vals/board，单盘 score 域值不参与
    if (metric === "time") {
      const info = infoMap.get(vid);
      return info && !info.noRecord ? info.realTime : 0;
    }
    if (metric === "3bv") {
      const info = infoMap.get(vid);
      return info && !info.noRecord ? info.board3bv * 1000 : 0;
    }
    const m = metricsMap.get(vid);
    if (!m) return 0;
    const raw = metric === "3bvs" ? m.bvs : metric === "ioe" ? m.ioe : metric === "thrp" ? m.thrp : m.cp;
    return raw > 0 ? raw * 1000 : 0;
  };

  // 玩家集合 = 有录像挂在本比赛的 distinct user（报名未传录像的不在此列）
  const uids = [...new Set(allVideos.map((v) => v.user))];
  const users = uids.length
    ? await prisma.user.findMany({
        where: { id: { in: uids } },
        select: { id: true, chineseName: true, englishName: true, sex: true, status: true },
      })
    : [];
  const userMap = new Map(users.map((u) => [Number(u.id), u]));
  // 军衔（与前台玩家卡片同口径：user_scores.exp_time 现评，阈值单次取）
  const scores = uids.length
    ? await prisma.userScores.findMany({
        where: { id: { in: uids } },
        select: { id: true, expTime: true },
      })
    : [];
  const expMap = new Map(scores.map((s) => [Number(s.id), s.expTime ?? 0]));
  const rankedMap = new Map(users.map((u) => [Number(u.id), u.status === 0]));
  const titlePairs = await dualTitles(
    uids.map((u) => ({
      userId: Number(u),
      expTime: expMap.get(Number(u)) ?? 0,
      ranked: rankedMap.get(Number(u)) ?? false,
      sex: userMap.get(Number(u))?.sex ?? 1,
    }))
  );
  const titleMap = new Map(uids.map((u, i) => [Number(u), titlePairs[i]]));

  // 玩家成绩：只认未屏蔽录像（computePlayerScores 内部再滤 value/no_record）。
  // 成绩口径（2026-11-21 niu1 与前台同源）：集体赛不限上传时刻（挂接即有效），
  // 窗口赛按个人会话窗过滤；计分层按比赛收录级别闸门（未收录级别不参与、不补保底）
  const sessRows = comp.windowHours
    ? await prisma.tournamentWindowSession.findMany({
        where: { tournamentId: BigInt(id) },
        select: { userId: true, startTime: true, endTime: true },
      })
    : [];
  const sessBy = new Map(sessRows.map((s) => [Number(s.userId), s]));
  const compVids = allVideos
    .filter((v) => {
      if (v.status === 0) return false;
      if (!comp.windowHours) return true;
      const s = sessBy.get(Number(v.user));
      const t = Number(v.createTime);
      return !!s && t >= Number(s.startTime) && t <= Number(s.endTime);
    })
    .map((v) => ({
      user: v.user,
      level: v.level,
      value: metricValueOf(v.id),
      noRecord: infoMap.get(v.id)?.noRecord ?? false,
      timeMs: infoMap.get(v.id)?.realTime ?? 0, // 关门成绩闸用（2026-12-27 补漏：此前漏传导致后台计分不过关门闸）
      t: Number(v.createTime), // 同分决胜用：总分出现时刻（2026-11-27 张老师定）
      // digit_count：挂各项原始值与雷图串（2026-12-18）
      ...(isDigit ? digitValsOf(v.id) : {}),
    }));
  const includeLv = comp.includeLevels.split(",").map((s) => s.trim()).filter(Boolean);
  const scoreMap = computePlayerScores(comp.scoreMode, comp.scoreConfig, compVids, includeLv);
  // 总分出现时刻（同分决胜：总分相同按出现先后排，先出现者排前）
  const timeMap = scoreAppearTimes(comp.scoreMode, comp.scoreConfig, compVids, includeLv);

  // 玩家列表：有成绩在前（按比赛方向排序），无成绩按 UID 排后；内存切页（比赛规模小）
  const playerRows = [...uids.map(Number)]
    .map((uid) => ({
      uid,
      name: userMap.get(uid)?.chineseName ?? `#${uid}`,
      englishName: userMap.get(uid)?.englishName ?? "",
      sex: userMap.get(uid)?.sex ?? 1,
      title: titleMap.get(uid)?.m ?? "",
      classic: titleMap.get(uid)?.c ?? null,
      videoCount: allVideos.filter((v) => Number(v.user) === uid).length,
      score: scoreMap.get(uid)?.score ?? null,
      ps: scoreMap.get(uid) ?? null,
    }))
    .sort((a, b) => {
      // 同分决胜与前台排行榜同口径：总分相同按总分出现先后排（先出现者排前，
      // 2026-11-27 张老师定）
      if (a.ps && b.ps) return compareTourScores(a.ps, b.ps, desc, timeMap.get(a.uid), timeMap.get(b.uid));
      if (a.score != null) return -1;
      if (b.score != null) return 1;
      return a.uid - b.uid;
    });

  // 分页（录像/玩家各自页码，URL pv/pp 承载）
  const videoTotal = allVideos.length;
  const videoPages = Math.max(1, Math.ceil(videoTotal / PAGE_SIZE));
  const pv = Math.min(Math.max(Number(sp.pv) || 1, 1), videoPages);
  const videoRows = allVideos.slice((pv - 1) * PAGE_SIZE, pv * PAGE_SIZE);

  const playerTotal = playerRows.length;
  const playerPages = Math.max(1, Math.ceil(playerTotal / PAGE_SIZE));
  const pp = Math.min(Math.max(Number(sp.pp) || 1, 1), playerPages);
  const playerPageRows = playerRows.slice((pp - 1) * PAGE_SIZE, pp * PAGE_SIZE);

  const levelSet = new Set(
    comp.includeLevels
      .split(",")
      .map((s) => s.trim())
      .filter((s): s is Level => (LEVELS as readonly string[]).includes(s)),
  );
  const levels = levelSet.size ? LEVELS.filter((l) => levelSet.has(l)) : [...LEVELS];

  const info = (label: string, node: ReactNode) => (
    <tr key={label}>
      <th style={{ width: 120, textAlign: "right", whiteSpace: "nowrap" }}>{label}</th>
      <td>{node}</td>
    </tr>
  );

  return (
    <>
      <div className="admin_page_head">
        <h1>
          <Link className="link" href="/admin/tournaments">比赛管理</Link>
          {" / "}
          {comp.name}
        </h1>
        <span className="sub">
          #{comp.id} ·{" "}
          <a href={`/tournaments/${comp.id}`} target="_blank" rel="noopener noreferrer">
            前台详情页
          </a>
        </span>
      </div>

      <AdminCard title="基本信息" tight>
        <table className="admin_table">
          <tbody>
            {info(
              "比赛名称",
              <>
                {comp.name}
                <span style={{ color: STATUS_COLOR[stKey] }}>（{STATUS_LABEL[stKey]}）</span>
              </>,
            )}
            {info("简称", comp.shortName)}
            {/* 英文版四项（2026-12-10）：已填才显示，未填不占行 */}
            {comp.nameEn && info("英文全名", comp.nameEn)}
            {comp.shortNameEn && info("英文缩写", comp.shortNameEn)}
            {info("比赛代号", <span className="mono">{comp.alias || "—"}</span>)}
            {info("比赛标识", <span className="mono">{comp.code || "—"}</span>)}
            {
              info(
                "计时模式",
                (comp.windowHours ?? 0) > 0
                  ? `个人计时（任选 ${comp.windowHours} 小时窗口）`
                  : "统一计时（全员同期开闭）"
              )
            }
            {info("起止时间", `${cstStr(Number(comp.startTime))} ~ ${cstStr(Number(comp.endTime))}（北京）`)}
            {info("比赛级别", levels.map((l) => LEVEL_NAMES[l]).join("、"))}
            {/* 支持客户端（2026-12-11 张老师需求）：后台勾选/回填的展示行；未设置显示 — */}
            {
              info(
                "支持软件",
                (() => {
                  const cl = parseTourClients(comp.clients);
                  if (!cl.length) return "—";
                  return cl.map((k) => TOUR_CLIENT_META[k].nameZh).join("、");
                })()
              )
            }
            {info("成绩计算方式", scoreModeDesc(comp.scoreMode, comp.scoreConfig))}

            {info("总奖金", <span style={{ color: "#fdc61a" }}>¥{comp.prizeTotal.toLocaleString("en-US")}</span>)}
            {info(
              "分配方案",
              parsePrizePlan(comp.prizePlan).length ? (
                <span style={{ whiteSpace: "pre-line" }}>{parsePrizePlan(comp.prizePlan).join("\n")}</span>
              ) : (
                "—"
              ),
            )}
            {comp.prizePlanEn &&
              info(
                "分配方案（英文）",
                <span style={{ whiteSpace: "pre-line" }}>{parsePrizePlan(comp.prizePlanEn).join("\n")}</span>,
              )}
            {info("比赛规则", <span style={{ whiteSpace: "pre-line" }}>{comp.rules}</span>)}
            {comp.rulesEn && info("比赛规则（英文）", <span style={{ whiteSpace: "pre-line" }}>{comp.rulesEn}</span>)}
            {info(
              "统计",
              <>
                录像 {videoTotal} 条 · 有成绩玩家 {scoreMap.size} 人 · 报名 {entryCount} 人
              </>,
            )}
          </tbody>
        </table>
      </AdminCard>

      <AdminCard
        title="录像列表"
        tight
        more={<TourAddVideosDialog tournamentId={id} name={comp.name} />}
      >
        <div className="admin_scroll">
          <table className="admin_table">
            <thead>
              <tr>
                <th className="c">ID</th>
                <th>玩家</th>
                <th className="c">级别</th>
                <th className="num">time</th>
                <th className="num">3BV/s</th>
                <th className="num">3BV</th>
                <th className="c">审核状态</th>
                <th className="c">播放</th>
                <th>上传时间</th>
                <th className="ops">操作</th>
              </tr>
            </thead>
            <tbody>
              {videoRows.map((v) => {
                const inf = infoMap.get(v.id);
                const rt = inf?.realTime ?? 0;
                const b3 = inf?.board3bv ?? 0;
                const b3vs = rt > 0 && !inf?.noRecord ? Math.round((b3 * 1e6) / rt) : 0;
                return (
                  <tr key={v.id.toString()} className={v.status === 0 ? "off" : undefined}>
                    <td className="c sub">{v.id.toString()}</td>
                    <td className="player">
                      <AvatarCell
                        id={Number(v.user)}
                        name={userMap.get(Number(v.user))?.chineseName ?? `#${v.user}`}
                        englishName={userMap.get(Number(v.user))?.englishName ?? ""}
                        sex={userMap.get(Number(v.user))?.sex ?? 1}
                        gender="small"
                      />
                    </td>
                    <td className="c">
                      <LevelTag level={v.level} />
                    </td>
                    <td className="num strong">{rt > 0 && !inf?.noRecord ? scoreTime(rt) : "—"}</td>
                    <td className="num">{b3vs > 0 ? (b3vs / 1000).toFixed(3) : "—"}</td>
                    <td className="num">{inf?.noRecord ? "—" : b3 || "—"}</td>
                    <td className="c">
                      <StatusTag status={v.status} />
                    </td>
                    <td className="c">
                      <Link
                        className="link"
                        href={`/video/${v.id}`}
                        target="_blank"
                        prefetch={false}
                        title="新标签页打开前台录像详情页"
                      >
                        播放
                      </Link>
                    </td>
                    <td className="mono" style={{ whiteSpace: "nowrap" }}>
                      {cstStr(Number(v.createTime))}
                    </td>
                    <td className="ops">
                      <AdminAction
                        op="video.tournament"
                        params={{ id: v.id.toString(), tournamentId: 0 }}
                        label="移出比赛"
                        confirm={`确认将录像 #${v.id} 移出本场比赛？`}
                      />
                    </td>
                  </tr>
                );
              })}
              {videoRows.length === 0 && (
                <tr>
                  <td colSpan={10}>
                    <div className="admin_empty">本比赛还没有收录录像（点右上「批量收录录像」或录像管理「挂接比赛」均可）</div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {videoTotal > 0 && (
          <AdminPager base={`/admin/tournaments/${id}`} params={sp} page={pv} total={videoTotal} pageSize={PAGE_SIZE} />
        )}
      </AdminCard>

      <AdminCard title="玩家列表" tight>
        <div className="admin_scroll">
          <table className="admin_table">
            <thead>
              <tr>
                <th className="c">ID</th>
                <th>人名</th>
                <th>军衔</th>
                <th className="c">录像数</th>
                <th className="num">当前成绩</th>
                <th style={{ width: 110, textAlign: "center" }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {playerPageRows.map((p) => (
                <tr key={p.uid}>
                  <td className="c sub">{p.uid}</td>
                  <td className="player">
                    <AvatarCell id={p.uid} name={p.name} englishName={p.englishName} sex={p.sex} gender="small" />
                  </td>
                  <td>
                    <TitleBadge title={p.title} classic={p.classic} />
                  </td>
                  <td className="c">{p.videoCount}</td>
                  <td className="num strong">
                    {p.score != null ? (
                      fmtTourScoreMode(comp.scoreMode, metric, p.score)
                    ) : (
                      <span style={{ color: "#939387" }}>—</span>
                    )}
                  </td>
                  <td style={{ textAlign: "center" }}>
                    {/* 重置数据（2026-12-25 张老师需求）：比赛结束前可用——断开该玩家
                        全部挂接录像+清空参赛态（报名/开赛窗口/成绩），可重新参赛 */}
                    {stKey !== "ended" ? (
                      <AdminAction
                        op="tournament.resetPlayer"
                        params={{ id: comp.id.toString(), uid: p.uid.toString() }}
                        label="重置数据"
                        confirm={`确认重置玩家「${p.name}」本场比赛的数据？将断开其全部挂接录像（${p.videoCount} 条）、清空报名与开赛状态，此后可重新参赛。`}
                      />
                    ) : (
                      <span className="sub">已结束</span>
                    )}
                  </td>
                </tr>
              ))}
              {playerPageRows.length === 0 && (
                <tr>
                  <td colSpan={6}>
                    <div className="admin_empty">还没有玩家录像</div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {playerTotal > 0 && (
          <AdminPager base={`/admin/tournaments/${id}`} params={sp} page={pp} total={playerTotal} pageSize={PAGE_SIZE} />
        )}
        {comp.scoreMode && (
          <div className="admin_note" style={{ marginTop: 8 }}>
            成绩口径：{scoreModeDesc(comp.scoreMode, comp.scoreConfig)}——只认未屏蔽、非运气盘录像，
            {isDigit ? "数字出现次数恒越大越好。" : `${metricDirNote(metric, desc)}。`}
          </div>
        )}
      </AdminCard>
    </>
  );
}
