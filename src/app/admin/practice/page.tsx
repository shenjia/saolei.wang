// 管理后台 · 练习数据详情（2026-10-27 张老师定）
// 从仪表盘「今日练习」KPI 点击进入：30 天趋势（总/初/中/高/自）+ 级别占比饼图
// + 24 小时分布（近 7 天聚合）+ 近 7 天明细列表。
// 配色（张老师定）：总盘亮灰 #b1b1a4、自定义紫 #ae81ff、初中高复用前台
// 绿 #a6e22e / 橙 #f79646 / 金 #fdc61d（同 admin_tag.lv_* 与前台 hover 配色）。

import { AdminCard } from "@/components/admin/Widgets";
import { BarList, ColumnChart, Donut, TrendChart, type Series } from "@/components/admin/Charts";
import { PracticeRegionBoard } from "@/components/admin/PracticeRegionBoard";
import { ServerStatusPanel } from "@/components/admin/ServerStatusPanel";
import { getPracticeDays, getPracticeHourly, getPracticeModes, getPracticeSwitches, getPracticeTrend, getRegionToday, PRACTICE_LEVEL_COLORS, LEVEL_CLEAN_SINCE } from "@/lib/admin/practice";

export const dynamic = "force-dynamic";
export const metadata = { title: "练习数据 | 管理后台" };

export default async function AdminPracticePage() {
  const [trend, hourly, days, modes, switches, regionToday] = await Promise.all([
    getPracticeTrend(30),
    getPracticeHourly(7),
    getPracticeDays(7),
    getPracticeModes(7),
    getPracticeSwitches(7),
    getRegionToday(),
  ]);
  const C = PRACTICE_LEVEL_COLORS;

  const series: Series[] = [
    { key: "total", label: "总盘数", color: C.total, values: trend.total },
    { key: "beg", label: "初级", color: C.beg, values: trend.beg },
    { key: "int", label: "中级", color: C.int, values: trend.int },
    { key: "exp", label: "高级", color: C.exp, values: trend.exp },
    { key: "cus", label: "自定义", color: C.cus, values: trend.cus },
  ];

  const d30Total = trend.total.reduce((a, b) => a + b, 0);
  const weekPlays = days.reduce((a, d) => a + d.plays, 0);
  // 近 7 天级别占比（2026-11-30 张老师定：原近 30 天总量改 7 天，与模式/开关占比
  // 同窗口）；取 trend 数组末 7 项求和。色值与趋势图序列一致；分母=四段之和
  // （已记级别的盘数，10-27 起记日当天 cus 计 0——差额不可分离，其余三列即真值）
  const sum = (arr: number[]) => arr.slice(-7).reduce((a, b) => a + b, 0);
  const lvBeg = sum(trend.beg), lvInt = sum(trend.int), lvExp = sum(trend.exp), lvCus = sum(trend.cus);
  const lvTotal = lvBeg + lvInt + lvExp + lvCus;
  const levelItems = [
    { label: "初级", value: lvBeg, color: C.beg },
    { label: "中级", value: lvInt, color: C.int },
    { label: "高级", value: lvExp, color: C.exp },
    { label: "自定义", value: lvCus, color: C.cus },
  ];

  return (
    <>
      <div className="admin_page_head">
        <h1>练习数据</h1>
        <span className="sub">
          近 30 天 {d30Total.toLocaleString("zh-CN")} 盘 · 近 7 天 {weekPlays.toLocaleString("zh-CN")} 盘
        </span>
      </div>

      {/* 2026-11-01 张老师定稿：大板块＝左列「地图/负载」竖排 + 右列「地区明细」通高；
          大板块右侧竖排「级别占比/模式占比」；下面「练习趋势 + 24 小时分布」一行。
          地图/明细双向联动壳在 PracticeRegionBoard（hover 状态客户端持有） */}
      <div style={{ display: "flex", gap: 14, alignItems: "stretch", flexWrap: "wrap" }}>
        <div style={{ flex: "1 1 840px", minWidth: 0, display: "flex" }}>
          <AdminCard className="h100 pc_big">
            <PracticeRegionBoard rows={regionToday} />
          </AdminCard>
        </div>
        <div className="pc_side" style={{ flex: "0 0 300px", minWidth: 280, display: "flex", flexDirection: "column", gap: 14 }}>
          <AdminCard title="级别占比（近 7 天）" className="h100">
            <Donut items={levelItems} centerLabel={`已记 ${lvTotal.toLocaleString("zh-CN")} 盘`} mergeSmall={false} />
          </AdminCard>
          <AdminCard title="模式占比（近 7 天）" className="h100">
            {modes.items.some((m) => m.value > 0) ? (
              <BarList
                items={modes.items.map((m) => ({
                  label: `${m.label}（${modes.total > 0 ? Math.round((m.value / modes.total) * 100) : 0}%）`,
                  value: m.value,
                }))}
                color="linear-gradient(90deg,#75715e,#a6e22e)"
              />
            ) : (
              <div className="admin_empty">暂无模式数据</div>
            )}
          </AdminCard>
          {/* 开关占比（2026-11-01 张老师定）：设置浮窗各开关打开比例——
              val 列直接显百分比（22:56 定稿：去掉名称后缀的括号百分比，档位配色
              >66% 绿 / >33% 黄 / 其余红）；分母=同期总盘数（老客户端缺省关，
              起记日前旧局稀释占比）；像素风格 2026-11-10 第七列起记；
              BV收集墙 2026-11-16 第八列起记（当天上线）；
              网页全屏 2026-11-24 第九列起记（当天上线）；
              允许旁观 2026-11-30 第十列起记（开关 11-27 上线，当天起记）；
              旁观状态 / 同练状态 2026-11-30 第十一、十二列起记（体验面板显示开关，当天上线） */}
          <AdminCard title="开关占比（近 7 天）" className="h100">
            {switches.total > 0 ? (
              <BarList
                items={switches.items.map((s) => {
                  const pct = Math.round((s.value / switches.total) * 100);
                  return {
                    label: s.label,
                    value: pct,
                    color: pct > 66 ? "#a6e22e" : pct > 33 ? "#fdc61d" : "#f92672",
                  };
                })}
                unit="%"
              />
            ) : (
              <div className="admin_empty">暂无开关数据（自今日起记）</div>
            )}
          </AdminCard>
        </div>
      </div>

      <div className="admin_grid c2">
        <AdminCard title="练习趋势（近 30 天，点击图例可切换级别）">
          <TrendChart dates={trend.dates} series={series} />
        </AdminCard>
        <AdminCard title="24 小时分布（近 7 天聚合）" more="0-23 时按 +08:00，今日起记">
          <ColumnChart items={hourly} color="linear-gradient(180deg,#66d9ef,#2f6f8b)" height={150} />
        </AdminCard>
      </div>

      <AdminCard title="近 7 天明细" more={`人数含游客；${LEVEL_CLEAN_SINCE} 15:11 前级别维度未记（计 0）`}>
        <div className="admin_scroll">
          <table className="admin_table">
            <thead>
              <tr>
                <th>日期</th>
                <th className="num">盘数</th>
                <th className="num">完成</th>
                <th className="num">初</th>
                <th className="num">中</th>
                <th className="num">高</th>
                <th className="num">自</th>
                <th className="num">人数</th>
              </tr>
            </thead>
            <tbody>
              {days.map((d) => (
                <tr key={d.date}>
                  <td className="strong">{d.date}</td>
                  <td className="num">{d.plays.toLocaleString("zh-CN")}</td>
                  <td className="num">{d.wins.toLocaleString("zh-CN")}</td>
                  <td className="num">{d.beg.toLocaleString("zh-CN")}</td>
                  <td className="num">{d.int.toLocaleString("zh-CN")}</td>
                  <td className="num">{d.exp.toLocaleString("zh-CN")}</td>
                  <td className="num">{d.cus.toLocaleString("zh-CN")}</td>
                  <td className="num">{d.players}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </AdminCard>
    </>
  );
}
