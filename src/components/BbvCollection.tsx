// 个人主页侧栏「收集墙」版块（2026-10-13 张老师方案，设计稿 design/3bv-collection.html v3；
// 2026-10-27 改「收集墙」：3BV / PB 两个筛选器 + 两种配色，选择记在 localStorage；
// 2026-11-30 张老师定：标题改「BV收集」（02:40 首定「BV收集墙」，10:14 去掉「墙」字）、
// 筛选器下线——全 PB 已在「纪录」板块体现，
// 收集墙只保留级别三色一档；旧链接 ?bbv=pb / ?bbv=3bv 参数被忽略，落地同为级别三色）。
// 每个级别一行：级别名 + 已收集/总数 + 3px 进度条（同筛选器高亮线粗细）+ 方格墙。
// 方格区间 = level_3bv_range 表的站内统计区间（2026-10-14 张老师：下限按现行排行规则
// 钳到 LEVEL_MIN_3BV——初 2 / 中 30 / 高 100，低于下限的 3BV 不再统计完成度），每整数一格。
// 2026-10-22 张老师：区间上限抬到理论最大值（初级 54），50/52/53 三个数学不可达值
// **彻底不渲染**（不留占位缺口，格子墙连续收缩为 50 格，54 为末格、外观与其他格一致）；
// 总数与进度条按「可达值个数」计（与 BV 榜分母同源）。
//
// 两种配色（2026-10-27 张老师定，同一批格子靠 `#user_3bv[data-mode]` 切 CSS，不重渲染）：
//   · 「3BV」模式（默认）：**级别三色**——初绿 #a6e22e / 中橙 #fd971f / 高黄 #e6db74；
//   · 「PB」模式：按该 3BV **最好成绩录像的时间评级**分五档——SS 及以上（不含 SS-）
//     标题金 / SSS~S 元帅金 / A~B 玫红 / C~E 紫 / F·? 灰（格子带 g_* 类，
//     CSS 只在 data-mode="pb" 下生效）。
// 选择曾存 localStorage（键 bbv_mode，全站共用一份）。2026-11-30 筛选器下线后：
// **不再读写 localStorage、不再有切换入口、不再看 URL**；BbvModeSync、防闪内联脚本、
// data-mode 属性与 initialMode 一并删除，配色恒为级别三色。
//
// 悬停出 CSS 气泡：3BV 值 + 出现概率（第一行右侧，2026-11-02 张老师提供 3BV概率.xlsx，
// 数据与格式化见 lib/bbv-probability.ts）+ 最好成绩与评级（2026-10-27 加）+ 该 3BV 录像数与
// 点击提示（2026-10-20 张老师要求）；未收集的格子显示「暂无录像」。
// 已收集方格点击跳该 3BV 定向录像列表 /video?author=..&level=..&3bv=..&order=time
// （2026-10-20 张老师需求：筛该玩家该级别该 3BV 全部录像，默认按成绩升序）。
// 2026-11-19 补 prefetch={false}（e77f131 判例同款，BUG 修复）：收集墙几十个格子
// 全是同一 pathname /video 的不同 searchParams，生产模式 Link 自动预取会把每个定向
// 视图的 RSC payload 全量拉进客户端 Router Cache；点导航「录像」时 Next 16 客户端
// 先用缓存段渲染，页签标题被污染成「XXX的初级录像（3BV=N）| 扫雷网」（服务端本次
// 响应实际是干净的 /video，已用无头浏览器抓包实证）。dev 模式预取是 no-op 故只在线上
// 必现。同时省 nginx/ESA 配额——预取的几十个定向视图几乎不会被点开。
// 纯服务端渲染：无客户端 JS、无 hydration、无 API 路由。

import Link from "next/link";
import { LEVEL_NAMES, LEVEL_SHORT, VIDEO_LEVELS, UNREACHABLE_3BV, type VideoLevel } from "@/lib/config";
import { gradeColor } from "@/lib/videoscore";
import { scoreTime } from "@/lib/format";
import type { BbvCell } from "@/lib/queries";
import { bbvProbabilityPercent } from "@/lib/bbv-probability";
import { getI18n } from "@/lib/i18n/server";

/**
 * 评级 → 方格底色的五档归类（2026-11-16 张老师定：SS 及以上（不含 SS-）用标题金，
 * 与 S 段元帅金区分；2026-10-27 起 SSS-S 原本同为金色）。
 * 与雷达 GRADE_COLORS 同源取色（gradeColor），只是把相近档并成五档，10px 小格上才分得清：
 *   标题金 #FDC61A（SS/SSS，不含 SS-）/ 元帅金 #E6DB74（SSS~S，含 SS-）/
 *   玫红 #FF0080 / 紫 #BB47EC / 灰 #8A8878。尾缀 +/- 不影响档位判断（仅 SS- 单独踢回元帅金）。
 * 2026-11-30 起 CSS 已无配色分支（PB 配色随筛选器下线），这些类仅作语义标记随格子输出，
 * 供样式钩子/调试定位用，不影响 10px 小格着色。
 */
function gradeTone(grade: string): string {
  const g = grade.replace(/[+-]$/, "");
  if ((g === "SS" || g === "SSS") && grade !== "SS-") return "g_title";
  if (g === "SSS" || g === "SS" || g === "S") return "g_gold";
  if (g === "A" || g === "B") return "g_rose";
  if (g === "C" || g === "D" || g === "E") return "g_violet";
  return "g_gray"; // F / ?
}

export async function BbvCollection({
  userId,
  ranges,
  collected,
}: {
  /** 玩家 id（已收集方格的定向列表链接 /video?author= 用） */
  userId: number;
  ranges: Partial<Record<VideoLevel, { min: number; max: number }>>;
  /** level -> (3BV -> 该 3BV 的录像数 + 最好成绩录像与评级)（口径见 getUser3bvCollection） */
  collected: Record<VideoLevel, Map<number, BbvCell>>;
}) {
  // 侧栏服务端组件：标题/气泡文案走 i18n（2026-12-09 en 扫尾）
  const { t, locale } = await getI18n();
  return (
    <div className="box" id="user_3bv">
      <h2 className="bbv_title">{t("BV收集")}</h2>
      {VIDEO_LEVELS.map((level) => {
        const range = ranges[level];
        if (!range) return null;
        // 区间内可达值序列（2026-10-22）：跳过数学不可达值（初级 50/52/53），
        // 方格墙留空槽、分母/进度条均按此序列计
        const dead = new Set(UNREACHABLE_3BV[level] ?? []);
        const values: number[] = [];
        for (let b = range.min; b <= range.max; b++) if (!dead.has(b)) values.push(b);
        const total = values.length;
        if (total <= 0) return null;
        const map = collected[level];
        const n = values.reduce((acc, b) => acc + (map.has(b) ? 1 : 0), 0);
        const pct = (n / total) * 100;
        return (
          <div className={`bbv_level ${level}`} key={level}>
            <div className="bbv_head">
              {/* 级别名随语言（2026-12-10 张老师报「BV收集的级别应用简称 Beg/Int/Exp」）：
                  en 用 LEVEL_SHORT 简称（与记录行名 / Feed tab / 军衔徽章区同口径），
                  zh 仍走 LEVEL_NAMES（初级 / 中级 / 高级）。孤立标签，不进整句。 */}
              <span className="bbv_name">
                {locale === "en" ? LEVEL_SHORT[level] : t(LEVEL_NAMES[level])}
              </span>
              <span className="bbv_stat">
                <em>{n}</em>/{total}
              </span>
            </div>
            <div className="bbv_bar">
              <div className="bbv_fill" style={{ width: `${pct}%` }} />
            </div>
            <div className="bbv_grid">
              {values.map((b) => {
                // 已收集 = 该 3BV 有录像（cell），未收集 = undefined
                const cell = map.get(b);
                // 该 3BV 出现概率（2026-11-02 张老师：第一行右侧；源表无数据则不显示）
                const prob = bbvProbabilityPercent(level, b);
                const tip = (
                  <i className="tip">
                    <b>
                      3BV = {b}
                      {prob != null && <span className="prob">　{t("出现概率：")}{prob}%</span>}
                    </b>
                    {cell ? (
                      <>
                        {/* 2026-10-27 张老师要求：3BV 行下加「最好成绩 + 评级」 */}
                        <span>
                          {t("最好成绩：")}<em>{scoreTime(cell.bestTime)}</em>{locale === "en" ? "s" : " 秒"}{locale === "en" ? " " : "　"}{t("评级：")}
                          <b className="gr" style={{ color: gradeColor(cell.grade) }}>
                            {cell.grade}
                          </b>
                        </span>
                        <span>
                          {locale === "en" ? <>Click to view <em>{cell.n}</em> videos</> : <>共 <em>{cell.n}</em> 个录像，点击查看</>}
                        </span>
                      </>
                    ) : (
                      <span>{t("暂无录像")}</span>
                    )}
                  </i>
                );
                return cell ? (
                  <Link
                    key={b}
                    className={`sq on ${gradeTone(cell.grade)}`}
                    href={`/video?author=${userId}&level=${level}&3bv=${b}&order=time`}
                    prefetch={false}
                  >
                    {tip}
                  </Link>
                ) : (
                  <span key={b} className="sq">
                    {tip}
                  </span>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
