// 首页「稀有地图」板块（2026-12-11 张老师定，dev 先行）：右栏「热门录像」之下，最多 5 条。
// 收集所在级别 3BV 出现概率低于 0.01% 的录像（概率数据与个人主页 BV 收集墙同源，
// lib/bbv-probability.ts）；候选与排序口径见 queries.ts「首页稀有地图板块」段。
// 行结构与热门录像（VideoHot）同款：作者（名称+军衔徽章）/ 级别 / 第三列——
// 第三列把时间成绩换成「3BV 数 + BV」，链接进详情；hover 数字弹出该 3BV 的出现概率
// （气泡朝上，样式见 globals.css #video_rare 段）。
// 标题不设链接（没有专属列表页）；标题尾问号 = 热门录像同款规则气泡（纳入标准 + 排序方式）。
// 无候选时整块不渲染（同 VideoHot）。纯服务端渲染，无客户端 JS。

import Link from "next/link";
import type { VideoListItem } from "@/lib/queries";
import { LEVEL_NAMES, LEVEL_SHORT, type VideoLevel } from "@/lib/config";
import { rareProbability } from "@/lib/bbv-probability";
import { AvatarCell, TitleBadge } from "./Cells";
import { getI18n } from "@/lib/i18n/server";

const LEVEL_CLS: Record<VideoLevel, string> = { beg: "lv_beg", int: "lv_int", exp: "lv_exp" };

export async function VideoRare({ videos }: { videos: VideoListItem[] }) {
  const { t, locale } = await getI18n();
  if (!videos.length) return null;
  return (
    <div id="video_rare" className="box">
      <h2>
        {t("稀有地图")}
        {/* 纳入标准与排序方式问号：与热门录像同图标、同 data-tip 气泡 */}
        <span className="star_help" data-tip={t("选取所在级别 3BV 出现概率低于 0.01% 的录像（概率数据同 BV 收集墙），按“（0.01% ÷ 出现概率）÷ 发布天数^1.2，再乘 STNB 质量系数（√(STNB/100)，限 0.7~1.4）”计算稀有度，取前5部：出现概率越低、上传越新、成绩越好越占优。屏蔽录像不计入。")}>
          <svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <circle cx="10" cy="10" r="8.4" />
            <path d="M7.6 8a2.5 2.5 0 1 1 3.4 2.33c-.7.28-1 .77-1 1.47v.3" strokeLinecap="round" />
            <circle cx="10" cy="14.6" r="0.9" fill="currentColor" stroke="none" />
          </svg>
        </span>
      </h2>
      <table cellPadding={0} cellSpacing={0} className="table full video_hot_table">
        <tbody>
          {videos.map((v) => {
            const lv = v.level as VideoLevel;
            const lvCls = LEVEL_CLS[lv] ?? "";
            // 该 3BV 的出现概率（候选恒来自概率表，不会缺数据）
            const prob = rareProbability(lv, v.board3bv);
            return (
              <tr key={v.id}>
                <td className="user">
                  {v.author ? (
                    <>
                      <AvatarCell
                        id={v.author.id}
                        name={v.author.chineseName}
                        englishName={v.author.englishName}
                        sex={v.author.sex}
                        gender="small"
                        link
                      />
                      <TitleBadge title={v.authorTitle} classic={v.authorClassic} link />
                    </>
                  ) : (
                    <span className="avatar_link">?</span>
                  )}
                </td>
                {/* en 级别名用 Beg/Int/Exp 缩写（同热门录像） */}
                <td className={`level ${lvCls}`}>{locale === "en" ? (LEVEL_SHORT[lv] ?? v.level) : (LEVEL_NAMES[lv] ?? v.level)}</td>
                {/* 第三列：3BV 数（点击进详情，hover 出现概率气泡）。
                    BV 数据不是成绩：静态不按级别区分颜色，统一亮灰数字 + 暗灰 BV；
                    行 hover 时数字按级别变色（同热门录像颜色切换规则，2026-12-11 张老师定） */}
                <td className={`score ${lvCls}`}>
                  <Link
                    href={`/video/${v.id}`}
                    target="_blank"
                    prefetch={false}
                    data-tip={`${t("出现概率：")}${prob ?? "0"}%`}
                  >
                    {v.board3bv}
                    <span className="bv_unit">BV</span>
                  </Link>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
