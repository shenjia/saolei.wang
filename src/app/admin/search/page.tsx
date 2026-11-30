// 管理后台 · 搜索数据（2026-12-01 张老师定）：全局搜索（GlobalSearch）落盘数据。
// 从仪表盘「今日搜索」KPI 点击进入：左侧近 30 天数字趋势，右侧「热门搜索关键词
// Top10 / 搜索次数最多用户 Top10」（?range=1|7 筛选，默认今天），下方详细搜索
// 列表从新到旧：搜索时刻 / 关键词 / 搜索用户 / 是否跳转 / 跳转页面。
// 数据源 search_log（settle 防抖落行：连续输入只统计最后一次；target=点击结果
// 实际跳转的站内路径，NULL=未跳转），聚合口径见 lib/admin/searchstats.ts。

import Link from "next/link";
import { AdminCard, AdminPager } from "@/components/admin/Widgets";
import { BarList, TrendChart, type Series } from "@/components/admin/Charts";
import { RelTime } from "@/components/RelTime";
import { formatDate } from "@/lib/format";
import { getSearchOverview, getTopKeywords, getTopSearchUsers, getRecentSearches } from "@/lib/admin/searchstats";

export const dynamic = "force-dynamic";
export const metadata = { title: "搜索数据 | 管理后台" };

type SP = Record<string, string | undefined>;

// Top10 统计范围筛选（2026-12-01 张老师：今天 / 7 天，默认今天；不要 30 天档）
const RANGES = [1, 7] as const;
const RANGE_LABEL: Record<number, string> = { 1: "今天", 7: "近 7 天" };

export default async function AdminSearchPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const page = Math.max(1, parseInt(sp.page ?? "1", 10) || 1);
  const rangeQ = parseInt(sp.range ?? "1", 10);
  const range = (RANGES as readonly number[]).includes(rangeQ) ? rangeQ : 1;
  const [ov, keywords, users, recentPg] = await Promise.all([
    getSearchOverview(),
    getTopKeywords(range),
    getTopSearchUsers(range),
    getRecentSearches(page, 50),
  ]);
  const { rows: recent, total, pageSize } = recentPg;

  const series: Series[] = [
    { key: "searches", label: "搜索次数", color: "#e6db74", values: ov.trend, estimate: ov.todayEst },
  ];

  return (
    <>
      <div className="admin_page_head">
        <h1>搜索数据</h1>
        <span className="sub">
          全局快捷搜索（/ 键）落盘数据 · 近 30 天 {ov.d30.toLocaleString("zh-CN")} 次 · 一次搜索动作记一行（连续输入只统计最后一次） · 趋势缓存 5 分钟
        </span>
        {/* Top10 范围筛选：与 /admin/vs 同款，走 URL 便于分享与回退，两个 Top10 共用一档 */}
        <span style={{ marginLeft: "auto", display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          <span className="sub" style={{ fontSize: 12 }}>Top10 范围</span>
          {RANGES.map((v) => (
            <Link
              key={v}
              href={`/admin/search?range=${v}`}
              className={`admin_btn sm${v === range ? " primary" : ""}`}
            >
              {RANGE_LABEL[v]}
            </Link>
          ))}
        </span>
      </div>

      {/* ---------- 趋势图（左 50%） + 两个 Top10 并排 ---------- */}
      <div style={{ display: "flex", gap: 14, alignItems: "stretch", flexWrap: "wrap" }}>
        <div style={{ flex: "0 0 50%", minWidth: 0 }}>
          <AdminCard
            title="搜索趋势（近 30 天）"
            more="今日点为按上周同时段预估（虚线）"
            className="h100"
          >
            <TrendChart dates={ov.dates} series={series} unit="次" />
          </AdminCard>
        </div>
        <div style={{ flex: "1 1 220px", minWidth: 0 }}>
          <AdminCard title={`热门搜索关键词（${RANGE_LABEL[range]} Top10）`} className="h100">
            {keywords.length === 0 ? (
              <div className="gray">暂无数据（搜索落盘后开始积累）</div>
            ) : (
              <BarList
                items={keywords.map((k) => ({
                  label: k.keyword,
                  value: k.count,
                }))}
                color="linear-gradient(90deg,#8b6b3d,#f0c040)"
              />
            )}
          </AdminCard>
        </div>
        <div style={{ flex: "1 1 220px", minWidth: 0 }}>
          <AdminCard title={`搜索次数最多用户（${RANGE_LABEL[range]} Top10）`} className="h100">
            {users.length === 0 ? (
              <div className="gray">暂无数据</div>
            ) : (
              <BarList
                items={users.map((u) => ({
                  label: u.name,
                  value: u.count,
                  href: `/admin/users/${u.uid}`,
                  hint: `#${u.uid}`,
                }))}
                color="linear-gradient(90deg,#4f8b6b,#66d9ef)"
              />
            )}
          </AdminCard>
        </div>
      </div>

      {/* ---------- 详细搜索列表（从新到旧） ---------- */}
      <AdminCard
        title="搜索记录"
        more={`共 ${total.toLocaleString("zh-CN")} 条 · 每页 ${pageSize} 条 · 从新到旧 · 「跳转页面」＝搜索后实际点开的结果页`}
        tight
      >
        <div className="admin_scroll">
          <table className="admin_table">
            <thead>
              <tr>
                <th>搜索时间</th>
                <th>关键词</th>
                <th className="c">范围</th>
                <th>搜索用户</th>
                <th className="c">是否跳转</th>
                <th>跳转页面</th>
              </tr>
            </thead>
            <tbody>
              {recent.length === 0 && (
                <tr>
                  <td colSpan={6} className="gray">
                    暂无搜索记录（全局搜索后开始落库）
                  </td>
                </tr>
              )}
              {recent.map((r) => (
                <tr key={r.id}>
                  <td className="gray" title={formatDate(r.time, "Y-m-d H:i:s")}>
                    <RelTime time={r.time} />
                  </td>
                  <td className="strong">{r.keyword}</td>
                  <td className="c">
                    {r.scope === "user" ? (
                      <span className="sub">#玩家</span>
                    ) : (
                      <span className="sub">全量</span>
                    )}
                  </td>
                  <td>
                    <Link className="link" href={`/admin/users/${r.uid}`}>
                      {r.uname}
                    </Link>
                    <span className="sub" style={{ marginLeft: 6 }}>
                      #{r.uid}
                    </span>
                  </td>
                  {/* 是否跳转：是=亮绿，否=暗灰（与 /admin/vs「是否本人」同语言） */}
                  <td className="c">
                    {r.target ? (
                      <span className="strong" style={{ color: "#a6e22e" }}>是</span>
                    ) : (
                      <span className="gray">否</span>
                    )}
                  </td>
                  <td>
                    {r.target ? (
                      <Link className="link mono" href={r.target} target="_blank" prefetch={false} title={r.target}>
                        {r.target}
                      </Link>
                    ) : (
                      <span className="gray">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <AdminPager base="/admin/search" params={{ range }} page={page} total={total} pageSize={pageSize} />
      </AdminCard>
    </>
  );
}
