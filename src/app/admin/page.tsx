// 管理后台 · 仪表盘（2026-09-24；2026-10-16 加流量统计区块；2026-10-21 加称号体系偏好 + 占比图全面换环形 Donut；
// 2026-10-23 张老师定：KPI 首行收敛为 6 卡——流量同比只留百分比、练习两行（人参与/近7天盘数）、
// 注册两行（今日/近7天）、活跃只留今日、「上传录像」只留今日、论坛主题卡下线；
// 2026-11-01 张老师定：首行加第 7 卡「API 调用」；PV/UV 剔除爬虫（零行为访客，口径见 traffic.ts 头注）；
// 2026-11-04 概览 KPI + 30 天趋势挂 5 分钟缓存（getOverview/getTrend 冷跑数秒是进页慢的根因）；
// 2026-11-06 张老师定：待审类「审核即消费」数字不进缓存，getPendingOverview 实时取；
// 2026-11-30 张老师定：「活跃玩家」与「注册玩家」交换位置（活跃在前）；「今日练习」后加
// 「今日旁观」卡「X局 / Y人观看」——X=看完局数、Y=去重观众，数据源 watch_daily；
// foot 同比下方追加「总计N分钟 / 平均N分钟」两行时长口径（user_live_watch_minute 分钟桶，
// 2026-11-30 张老师定：16:39 曾改主值为时长，16:45 回退——主值仍局数，时长只在 foot 显示，不用小时）；
// 2026-12-01 张老师定：「今日胜负」右侧加「今日搜索」卡「X次 / Y人搜索」——search_log 口径，
// 点击进 /admin/search 搜索数据页；同日定：数据分析页「性别分布」迁入（称号体系偏好右侧）、
// 「录像级别分布」「标雷/NF 比例」迁入与「录像软件分布」同行；流量统计改三卡并排，
// 「高流失页」自页底迁至「访问页 Top」下方、左侧新增「高粘性页」（近 7 天平均停留 Top10）；
// 2026-12-10 张老师定：开源网历史存量同步基本完成，「开源扫雷网录像同步」详细监控卡
// （OpenmsSyncCard + 10s 轮询）整体下线，收敛为普通 KPI 卡「同步开源网录像」紧随
// 「上传录像」右侧——大字=累计已导入，小字=今日导入+下载队列，带 30 天趋势线
// 一屏掌握：规模指标（KPI）→ 30 天趋势 → 流量统计 → 待办与分布 → 最新动态。

import Link from "next/link";
import { PlayerTip } from "@/components/Cells";
import { TREND_METRICS } from "@/lib/admin/stats";
import { getTrafficOverview, getApiUsage, DEVICE_NAMES, REFERRER_NAMES, type ExitPage } from "@/lib/admin/traffic";
import { practiceCusClean } from "@/lib/admin/practice";
import { getDashboardDistributionsSoftwares, getCachedAnomalies, getCachedOverview, getCachedTrend30, getCachedIpGroupSummary, getStatsDistributions } from "@/lib/admin/cache";
import { getPendingOverview } from "@/lib/admin/stats";
import { getVsDuelsOverview } from "@/lib/admin/vsstats";
import { getSearchOverview } from "@/lib/admin/searchstats";
import { getWatchedOverview } from "@/lib/admin/watchstats";
import { getOpenmsSyncKpi } from "@/lib/admin/openms-sync";
import { getLatestUsers, getLatestVideosBrief } from "@/lib/admin/data";
import { TrendChart, BarList, Donut, type Series } from "@/components/admin/Charts";
import { AdminCard, Kpi, LevelTag, StatusTag } from "@/components/admin/Widgets";
import { TitleBadge } from "@/components/Cells";
import { formatDate, scoreTime } from "@/lib/format";
import { RelTime } from "@/components/RelTime";

export const dynamic = "force-dynamic";
export const metadata = { title: "仪表盘 | 管理后台" };

export default async function AdminDashboard() {
  // 分两波取数：重的全表聚合走缓存且在内部串行，轻的实时查询并行
  // （2026-10-21 称号/地区分布卡下线，dashboard-distributions 只剩软件分布 + 称号偏好）
  // 2026-11-04 张老师要求：仪表盘进页要几秒 → 概览 KPI + 30 天趋势也挂 5 分钟缓存，
  // 与分布/流量/API/异常一致；轻量「最新注册/最新上传」仍实时
  // 2026-11-06 张老师定：待审类「审核即消费」的数字（录像/评论/论坛/头像待审 + 最老积压）
  // 不进缓存，getPendingOverview 实时取后与缓存核心合并——审完回页数字立即消
  const [core, trend, dist, traffic, api, pending, vsDuels, openmsKpi, watched, searchOv] = await Promise.all([
    getCachedOverview(),
    getCachedTrend30(),
    getDashboardDistributionsSoftwares(),
    getTrafficOverview(),
    getApiUsage(),
    getPendingOverview(),
    // VS 对决 KPI（2026-11-11 张老师定）：vs_duel 权威表口径，见 lib/admin/vsstats.ts
    getVsDuelsOverview(),
    // 同步 KPI（2026-12-10 张老师定：历史存量同步基本完成，详细监控卡下线，
    // 收敛为普通 KPI 卡「同步开源网录像」，台账聚合挂 5 分钟缓存，见 lib/admin/openms-sync.ts）
    getOpenmsSyncKpi(),
    // 旁观 KPI（2026-11-30 张老师定「今日旁观」）：watch_daily 日汇总口径，见 lib/admin/watchstats.ts
    getWatchedOverview(),
    // 搜索 KPI（2026-12-01 张老师定「今日搜索」）：search_log 口径，见 lib/admin/searchstats.ts
    getSearchOverview(),
  ]);
  const ov = { ...core, ...pending };
  const [anomalies, latestUsers, latestVideos, ipSummary, statsDist] = await Promise.all([
    getCachedAnomalies(),
    getLatestUsers(8),
    getLatestVideosBrief(8),
    getCachedIpGroupSummary(),
    // 性别/录像级别/标雷NF 分布（2026-12-01 张老师定：自数据分析页迁入仪表盘；缓存聚合）
    getStatsDistributions(),
  ]);
  const { softwares, titlePrefs } = dist;

  const series: Series[] = [
    // 流量两序列排最前（2026-10-16 张老师定：与业务趋势合并为一张图，默认只亮 UV/PV/新玩家/新录像）
    // 2026-11-02 加末点预估：今日未满一天按上周同时段占比外推全天，免得趋势图天天假跌
    { key: "uv", label: "UV", color: "#ae81ff", values: traffic.trend.uv, estimate: traffic.todayEst.uv },
    { key: "pv", label: "PV", color: "#f8f8f2", values: traffic.trend.pv, estimate: traffic.todayEst.pv },
    ...TREND_METRICS.map((m) => ({
      key: m.key,
      label: m.label,
      color: m.color,
      values: trend.series[m.key],
      estimate: trend.estimates[m.key],
    })),
  ];
  // 默认只激活 UV / PV / 新增玩家 / 上传录像，其余序列图例可手动点亮
  const defaultHidden = ["reviewed", "banned", "news", "comments", "bbs", "clicks"];

  const { oldestPendingDays: pendingDays } = ov;

  // 流量对比 foot：只显示同比（涨绿跌红 .down）；基数为上周同一日同时段（今日 00:00~现在 vs 上周同一日 00:00~上周此刻）
  const cmpFoot = (today: number, lastWeek: number) => {
    if (!lastWeek) return `暂无同比`;
    const pct = Math.round(((today - lastWeek) / lastWeek) * 1000) / 10;
    const sign = pct >= 0 ? "+" : "";
    return (
      <>
        同比{" "}
        <b className={pct < 0 ? "down" : undefined}>
          {sign}
          {pct}%
        </b>
      </>
    );
  };

  // 停留毫秒 → 人类可读（12s / 3m05s）
  const fmtDur = (ms: number | null) => {
    if (ms === null) return "—";
    const s = Math.round(ms / 1000);
    if (s < 60) return `${s}s`;
    return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`;
  };

  // 流失诊断 → 标签配色
  const DIAGNOSIS_TAG: Record<string, string> = {
    bounce: "bad",
    shallow: "warn",
    read_leave: "info",
    normal: "plain",
    collecting: "plain",
  };
  const ExitRow = ({ e }: { e: ExitPage }) => (
    <tr>
      <td className="mono" title={e.path}>
        {e.path}
      </td>
      <td className="num">{e.pv.toLocaleString("zh-CN")}</td>
      <td className="num strong">{(e.exitRate * 100).toFixed(0)}%</td>
      <td className="num">{fmtDur(e.medianMs)}</td>
      <td className="num">{e.medianScrollPct === null ? "—" : `${e.medianScrollPct}%`}</td>
      <td>
        <span className={`admin_tag ${DIAGNOSIS_TAG[e.diagnosis.type]}`} title={e.diagnosis.hint}>
          {e.diagnosis.label}
        </span>
      </td>
    </tr>
  );

  const todos: { label: string; value: number; href: string; hint?: string }[] = [
    { label: "待审核录像", value: ov.videoPending, href: "/admin/review", hint: pendingDays > 0 ? `最老 ${pendingDays} 天` : undefined },
    { label: "录像缺解析信息", value: anomalies.orphanVideos, href: "/admin/videos?q=", hint: "上传中断" },
    { label: "重复 hash 录像组", value: anomalies.duplicateHashGroups, href: "/admin/videos?dup=1", hint: "疑似重复上传" },
    { label: "有录像无成绩玩家", value: anomalies.scoreMissingUsers, href: "/admin/users", hint: "成绩异常" },
    // 2026-11-11 张老师定：同 IP 账号组列入待办（人工参考，不自动处置）；计数取最近登录 IP 维度 ≥2 组
    // 2026-11-13 并入玩家管理第四 tab
    { label: "同 IP 账号组", value: ipSummary.groups2, href: "/admin/users?group=ip", hint: "疑似小号·人工参考" },
  ];

  return (
    <>
      <div className="admin_page_head">
        <h1>仪表盘</h1>
        <span className="sub">
          数据截至 {formatDate(ov.now, "Y-m-d H:i")} · KPI 与趋势缓存 5 分钟 · 待审数字实时
        </span>
      </div>

      {/* ---------- 规模指标（2026-10-16 张老师定：第一行全带走势线；2026-11-01 加第 7 卡 API 调用；
          2026-11-11 张老师定：「开源扫雷网表态」卡下线（已正式绑定开始同步），
          「今日练习」后加「今日对决」卡（原「今日胜负」，14:16 张老师改名）——VS 板块对决统计；
          同日定：待人工审核卡并入本行、排在「API 调用」之前，独立第二行取消） ---------- */}
      <div className="admin_kpis">
        <Kpi
          label="今日 PV"
          value={traffic.today.pv}
          tone="cyan"
          trend={traffic.trend.pv}
          trendEstimate={traffic.todayEst.pv}
          foot={cmpFoot(traffic.today.pv, traffic.lastWeek.pv)}
        />
        <Kpi
          label="今日 UV"
          value={traffic.today.uv}
          tone="purple"
          trend={traffic.trend.uv}
          trendEstimate={traffic.todayEst.uv}
          foot={cmpFoot(traffic.today.uv, traffic.lastWeek.uv)}
        />
        <Kpi
          label="今日练习"
          href="/admin/practice"
          value={
            <>
              {traffic.practice.today.toLocaleString("zh-CN")}
              <small> 局 / {traffic.practice.todayUsers} 人参与</small>
            </>
          }
          tone="cyan"
          trend={traffic.practice.trend}
          trendEstimate={traffic.practice.todayEst}
          foot={
            <>
              {cmpFoot(traffic.practice.today, traffic.practice.lastWeek)}
              <br />
              {/* 2026-10-27 张老师定：foot 同比 / 初+中 / 高+自；
                  2026-10-28 改：去掉「自x%」，初/中/高 各占一行。
                  16:50 定：级别三列起记后即显真占比（分母=初中高自之和，
                  不掺生效前未记盘）；仅起记当日（10-27）「自定义」差额不可
                  分离计 0，次日全维度自然对齐。 */}
              {(() => {
                const { beg, int, exp } = traffic.practice.todayLevels;
                const cus = practiceCusClean() ? Math.max(0, traffic.practice.today - beg - int - exp) : 0;
                const total = beg + int + exp + cus;
                const pct = (n: number) => (total <= 0 ? 0 : Math.round((n / total) * 100));
                return (
                  <>
                    初级 {pct(beg)}%
                    <br />
                    中级 {pct(int)}%
                    <br />
                    高级 {pct(exp)}%
                  </>
                );
              })()}
            </>
          }
        />
        {/* 今日旁观（2026-11-30 张老师定）：排在「今日练习」之后。X=当日全站看完局数
            （旁观页引擎 onEnd 落行，起播/切局不计），Y=当日去重观众数（按观众去重，
            与练习卡「N 人参与」同构）；同比/走势与练习卡同构（日汇总线性折算）。
            2026-11-30 16:45 张老师定：主值回退局数，时长挪 foot——同比下方两行
            「总计N分钟 / 平均N分钟」（分钟桶口径，总计÷分钟桶去重观众=平均，不显示小时） */}
        <Kpi
          label="今日旁观"
          value={
            <>
              {watched.today.toLocaleString("zh-CN")}
              <small> 局 / {watched.todayUsers} 人观看</small>
            </>
          }
          tone="green"
          trend={watched.trend}
          trendEstimate={watched.todayEst}
          foot={
            <>
              {cmpFoot(watched.today, watched.lastWeek)}
              <br />
              总计 {watched.todayMinutes.toLocaleString("zh-CN")} 分钟
              <br />
              平均{" "}
              {watched.todayMinUsers > 0
                ? Math.round(watched.todayMinutes / watched.todayMinUsers)
                : 0}{" "}
              分钟
            </>
          }
        />
        {/* 今日对决（2026-11-11 张老师定，14:16 改名）：VS 板块对决统计——一次 /vs/:id 页有效
            访问 = 一次对决（vs_duel 表，10 分钟窗口去重）；发起人数=去重发起者；
            点击进 /admin/vs 对决统计页 */}
        <Kpi
          label="今日胜负"
          href="/admin/vs"
          value={
            <>
              {vsDuels.today.toLocaleString("zh-CN")}
              <small> 次 / {vsDuels.todayLaunchers} 人发起</small>
            </>
          }
          tone="purple"
          trend={vsDuels.trend}
          trendEstimate={vsDuels.todayEst}
          foot={cmpFoot(vsDuels.today, vsDuels.lastWeek)}
        />
        {/* 今日搜索（2026-12-01 张老师定）：全局搜索落盘口径——一次搜索动作 =
            search_log 一行（settle 防抖收敛，连续输入只统计最后一次）；
            使用人数 = 去重搜索者；点击进 /admin/search 搜索数据页 */}
        <Kpi
          label="今日搜索"
          href="/admin/search"
          value={
            <>
              {searchOv.today.toLocaleString("zh-CN")}
              <small> 次 / {searchOv.todayUsers} 人搜索</small>
            </>
          }
          tone="yellow"
          trend={searchOv.trend}
          trendEstimate={searchOv.todayEst}
          foot={cmpFoot(searchOv.today, searchOv.lastWeek)}
        />
        <Kpi
          label="活跃玩家"
          value={traffic.active.d7}
          unit="人"
          tone="orange"
          trend={traffic.active.trend}
          foot={
            <>
              今日 <b>{traffic.active.today}</b>
            </>
          }
        />
        <Kpi
          label="注册玩家"
          value={ov.userTotal}
          tone="green"
          trend={trend.series.users}
          trendEstimate={trend.estimates.users}
          href="/admin/users"
          foot={
            <>
              今日 <b>+{ov.userToday}</b>
              <br />
              近 7 天 +{ov.userWeek}
            </>
          }
        />
        <Kpi
          label="上传录像"
          value={ov.videoTotal}
          tone="yellow"
          trend={trend.series.videos}
          trendEstimate={trend.estimates.videos}
          href="/admin/videos"
          foot={
            <>
              今日 <b>+{ov.videoToday}</b>
            </>
          }
        />
        {/* 同步开源网录像（2026-12-10 张老师定）：历史存量同步基本完成，原详细监控卡
            （OpenmsSyncCard + 10s 轮询）下线，收敛为本普通 KPI 卡，紧随「上传录像」右侧——
            大字=累计已导入（台账 state=1）；小字=今日导入 + 待下载队列；
            趋势=state=1 按 update_time 分日（+08:00，末位=今日至今），5 分钟缓存 */}
        <Kpi
          label="同步开源网录像"
          value={openmsKpi.imported}
          tone="green"
          trend={openmsKpi.trend}
          foot={
            <>
              今日 <b>+{openmsKpi.importedToday}</b>
              <br />
              下载队列 <b>{openmsKpi.pending.toLocaleString("zh-CN")}</b> 盘
            </>
          }
        />
        {/* 待人工审核（2026-10-16 张老师定：只放需人工处理的队列，0 则不显示；
            2026-11-11 张老师定：并入首行、排在「API 调用」之前） */}
        {[
          {
            label: "录像待审",
            value: ov.videoPending,
            href: "/admin/review",
            foot: ov.videoPending ? (pendingDays ? `最老积压 ${pendingDays} 天` : "均已下载") : "",
          },
          { label: "评论待审", value: ov.commentPending, href: "/admin/comments?status=5", foot: "AI 复核存疑" },
          // 2026-10-27：论坛待审=主题+回复合计（同侧栏 badge 口径）；页面顶部即待审混合队列，无需 ?status=5
          { label: "论坛待审", value: ov.bbsPending, href: "/admin/bbs", foot: "AI 复核存疑" },
          { label: "头像待审", value: ov.avatarPending, href: "/admin/avatars", foot: "AI 判 review" },
        ]
          .filter((p) => p.value > 0)
          .map((p) => (
            <Kpi key={p.label} label={p.label} value={p.value} tone="red" href={p.href} foot={p.foot || "待处理"} />
          ))}
        {/* API 调用（2026-11-01 张老师定）：合作方 API 分时用量，与 PV/UV 口径互不相干
            （埋点端拒收 /api/ 路径，API 从不进 page_view）；走势 30 天，foot 同比 + 在用 key 数 */}
        <Kpi
          label="API 调用"
          href="/admin/apikeys"
          value={api.today}
          tone="grey"
          trend={api.trend}
          trendEstimate={api.todayEst}
          foot={
            <>
              {cmpFoot(api.today, api.lastWeek)}
              <br />
              {api.todayKeys} 个 key 在用
            </>
          }
        />
      </div>

      {/* ---------- 待办 + 趋势并排（2026-10-21 张老师定：待办在左） ---------- */}
      <div className="admin_grid todo_trend">
        <AdminCard title="待办事项">
          <div className="admin_todo">
            {todos.map((t) => (
              <Link key={t.label} href={t.href}>
                <span>{t.label}</span>
                {t.hint && <span className="admin_hint">{t.hint}</span>}
                <span className={`badge${t.value === 0 ? " zero" : ""}`}>{t.value.toLocaleString("zh-CN")}</span>
              </Link>
            ))}
          </div>
          <div className="admin_hint" style={{ marginTop: 10 }}>
            提示：待审录像必须「先下载观看再审核」（防盲审），系统会拒绝未下载的审核请求；免核定录像通过除外（批量/单个均免看）。
          </div>
        </AdminCard>

        {/* 趋势（2026-10-16 合并业务趋势与 PV/UV 访问趋势，x 轴同为 +08:00 切天） */}
        <AdminCard
          title="近 30 天趋势"
          more={
            <>
              <span className="sub">
                PV/UV 为 page_view 埋点 · 已剔除管理员与爬虫（零行为访客）· 今日点为按上周同时段预估（虚线）
              </span>
              <Link href="/admin/stats">深入分析 →</Link>
            </>
          }
        >
          <TrendChart dates={trend.dates} series={series} unit="" defaultHidden={defaultHidden} />
        </AdminCard>
      </div>

      {/* ---------- 流量统计（2026-10-16）：来源 / 落地页 / 访问页（2026-12-01 张老师定：
              改三卡并排一行）；下一行「高粘性页 | 高流失页」并行（高流失页自页底迁入，
              位置=访问页 Top 下方；高粘性页=近 7 天平均停留最长页面 Top10） ---------- */}
      <div className="admin_grid pies3">
        <AdminCard title="入口来源" more="近 30 天 · 会话入口的 referrer">
          <BarList
            items={traffic.referrers.map((r) => ({
              label: REFERRER_NAMES[r.source] ?? r.source,
              value: r.visits,
            }))}
            color="linear-gradient(90deg,#1f6f8b,#66d9ef)"
          />
        </AdminCard>

        <AdminCard title="落地页 Top" more="近 7 天 · 会话首个页面（动态 ID 已归类）">
          <BarList
            items={traffic.entryPages.d7.map((e) => ({
              label: e.path,
              value: e.entries,
            }))}
            color="linear-gradient(90deg,#6b4f8b,#ae81ff)"
          />
        </AdminCard>

        {/* 访问页 Top（2026-11-11 张老师定）：近 7 天全站页面 PV，去参数裸 URI 聚合 */}
        <AdminCard title="访问页 Top" more="近 7 天 · 全站页面 PV（去参数裸 URI，动态 ID 已归类）">
          <BarList
            items={traffic.topPages.map((p) => ({
              label: p.path,
              value: p.pv,
            }))}
            color="linear-gradient(90deg,#8b6b3d,#f0c040)"
          />
        </AdminCard>
      </div>

      {/* ---------- 高粘性页 | 高流失页（2026-12-01 张老师定并行；高流失页自页底迁入） ---------- */}
      <div className="admin_grid c2">
        {/* 高粘性页（2026-12-01 张老师定）：近 7 天用户平均停留时长最多的页面 Top10——
            分母=有 dwell 回写的 PV，covered<5 小样本不入榜（防个别长挂机霸榜） */}
        <AdminCard title="高粘性页" more="近 7 天 · 用户平均停留最长页面（Top 10）" tight>
          <div className="admin_scroll">
            <table className="admin_table">
              <thead>
                <tr>
                  <th>页面</th>
                  <th className="num">平均停留</th>
                  <th className="num">PV</th>
                </tr>
              </thead>
              <tbody>
                {traffic.sticky.length === 0 && (
                  <tr>
                    <td colSpan={3} className="gray">
                      暂无数据（停留埋点积累后出榜）
                    </td>
                  </tr>
                )}
                {traffic.sticky.map((s) => (
                  <tr key={s.path}>
                    <td className="mono" title={s.path}>
                      {s.path}
                    </td>
                    <td className="num strong">{fmtDur(s.avgMs)}</td>
                    <td className="num">{s.pv.toLocaleString("zh-CN")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </AdminCard>

        {/* 高流失页（2026-10-16，2026-12-01 迁入本行）：会话末页诊断 */}
        <AdminCard
          title="高流失页"
          more="近 7 天 · 会话末页占比（录像详情页看完即走属正常，未计入；PV ≥ 5 才入榜）"
          tight
        >
          <div className="admin_scroll">
            <table className="admin_table">
              <thead>
                <tr>
                  <th>页面</th>
                  <th className="num">PV</th>
                  <th className="num">退出占比</th>
                  <th className="num">中位停留</th>
                  <th className="num">中位滚动</th>
                  <th>诊断</th>
                </tr>
              </thead>
              <tbody>
                {traffic.exits.d7.length === 0 && (
                  <tr>
                    <td colSpan={6} className="gray">
                      暂无数据（埋点上线后随访问量积累）
                    </td>
                  </tr>
                )}
                {traffic.exits.d7.map((e) => (
                  <ExitRow key={e.path} e={e} />
                ))}
              </tbody>
            </table>
          </div>
        </AdminCard>
      </div>

      {/* ---------- 三个分布环形图并一行（2026-10-21 张老师定：设备/称号/软件；
              2026-12-01 张老师定：数据分析页「性别分布」迁入替换「录像软件分布」位
              （性别放称号体系偏好右侧），软件分布下沉到下一行与级别/NF 同排） ---------- */}
      <div className="admin_grid pies3">
        <AdminCard title="设备分布" more="近 30 天 · 按 UA 粗分类">
          <Donut
            items={traffic.devices.map((d) => ({
              label: DEVICE_NAMES[d.uaClass] ?? d.uaClass,
              value: d.pv,
            }))}
            centerLabel="访问 PV"
          />
        </AdminCard>

        <AdminCard title="称号体系偏好" more="近 30 天登录玩家 · 10 分钟缓存 · 点击图例查看玩家列表">
          <Donut
            items={titlePrefs.map((t) => ({
              ...t,
              href: t.label === "旧版人神界称号" ? "/admin/users?title=c&order=sum" : "/admin/users?title=m&order=sum",
            }))}
            centerLabel="近30天登录"
            mergeSmall={false}
          />
          <div className="admin_hint" style={{ marginTop: 10 }}>
            口径：只统计近 30 天登录过（user.last_login_time）且资料保存过的账号（user_info 有行才建偏好）。
            未设置偏好按军衔制渲染，因此「旧版」占比 = 主动切换旧版称号的玩家比例。
          </div>
        </AdminCard>

        {/* 性别分布（2026-12-01 张老师定：自数据分析页迁入，称号体系偏好右侧） */}
        <AdminCard title="性别分布">
          <Donut items={statsDist.sex} centerLabel="玩家人数" />
        </AdminCard>
      </div>

      {/* 录像级别 / 标雷NF / 录像软件 同一行（2026-12-01 张老师定：级别与 NF 自数据分析页迁入） */}
      <div className="admin_grid pies3">
        <AdminCard title="录像级别分布">
          <Donut items={statsDist.levels} centerLabel="录像总数" />
        </AdminCard>
        <AdminCard title="标雷 / 无标（NF）比例">
          <Donut items={statsDist.nf} centerLabel="录像总数" />
        </AdminCard>
        <AdminCard title="录像软件分布" more="近 7 天 · 按录像解析">
          <Donut
            items={softwares.map((s) => ({ ...s, label: s.label || "未记录" }))}
            centerLabel="最近1000盘"
          />
        </AdminCard>
      </div>

      {/* ---------- 最新注册 / 最新上传 ---------- */}
      {/* 2026-10-28 张老师要求：最新上传录像玩家列名字后加军衔（同左表称号口径） */}
      <div className="admin_grid c2">
        <AdminCard title="最新注册玩家" tight more={<Link href="/admin/users?order=reg">全部 →</Link>}>
          <div className="admin_scroll">
            <table className="admin_table">
              <thead>
                <tr>
                  <th>玩家</th>
                  <th>称号</th>
                  <th className="num">总计</th>
                  <th>注册</th>
                </tr>
              </thead>
              <tbody>
                {latestUsers.map((u) => (
                  <tr key={u.id}>
                    <td>
                      <Link className="link" href={`/admin/users/${u.id}`}>
                        {u.chineseName}
                        <span className="pt_bubble">
                          <PlayerTip id={u.id} name={u.chineseName} englishName={u.englishName} />
                        </span>
                      </Link>
                      <span className="sub"> #{u.id}</span>
                      {u.status !== 0 && (
                        <span
                          className="admin_tag bad"
                          title={u.banUntil > 0 ? `至 ${formatDate(u.banUntil, "Y-m-d H:i")} 自动解禁` : "永久封禁"}
                        >
                          已封禁
                        </span>
                      )}
                    </td>
                    <td>
                      <TitleBadge title={u.title} />
                    </td>
                    <td className="num">{u.sumTime ? scoreTime(u.sumTime) : "—"}</td>
                    <td>
                      <span className="sub">{u.createTime ? <RelTime time={u.createTime} max={0} format="Y-m-d" /> : "—"}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </AdminCard>

        <AdminCard title="最新上传录像" tight more={<Link href="/admin/videos">全部 →</Link>}>
          <div className="admin_scroll">
            <table className="admin_table">
              <thead>
                <tr>
                  <th className="c">ID</th>
                  <th>玩家</th>
                  <th className="c">级别</th>
                  <th className="num">成绩</th>
                  <th className="c">状态</th>
                  <th>时间</th>
                </tr>
              </thead>
              <tbody>
                {latestVideos.map((v) => (
                  <tr key={v.id}>
                    <td className="c">
                      <Link className="link" href={`/video/${v.id}`} target="_blank" prefetch={false}>
                        {v.id}
                      </Link>
                    </td>
                    <td>
                      <Link className="link" href={`/admin/users/${v.user}`}>
                        {v.authorName}
                        <span className="pt_bubble">
                          <PlayerTip id={v.user} name={v.authorName} englishName={v.author?.englishName} />
                        </span>
                      </Link>{" "}
                      <TitleBadge title={v.authorTitle} />
                    </td>
                    <td className="c">
                      <LevelTag level={v.level} />
                    </td>
                    <td className="num strong">{v.realTime ? scoreTime(v.realTime) : "—"}</td>
                    <td className="c">
                      <StatusTag status={v.status} />
                    </td>
                    <td>
                      <span className="sub">{v.createTime ? <RelTime time={v.createTime} /> : "—"}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </AdminCard>
      </div>

      {/* 高流失页已迁至「访问页 Top」下方与「高粘性页」并行（2026-12-01 张老师定） */}
    </>
  );
}
