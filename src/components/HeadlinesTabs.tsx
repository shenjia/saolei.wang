// 头条筛选 tabs（2026-12-12 张老师需求）：全部/晋升/比赛三档，默认「全部」。
// 三轮（同日张老师定）：「纪录」档更名「晋升」且只显示带 SUB 大关标签的头条；英文版「晋升」译 SUB。
// 五轮（同日张老师定）：晋升档改查询层独立列表——SUB 候选按同一动态算法重排前 9、独立编号
// （queries.ts subRows），非全部档 9 席的子集过滤；本组件仍只管三档显隐。
// 二轮（同日张老师指正）：①tabs 与标题同行（复用全站 .news_head，同首页新闻板块形态，
// 底线随 tabs 内容宽、不再撑满整行）；②比赛档内容=服务端独立列表（③⑤⑥按动态时刻
// 倒序前 9，见 queries.ts getHomeHeadlines.compRows），不再是对 9 席池的显隐过滤——
// 比赛行按动态衰减必然掉出统一前 9，共享池下比赛档恒空。全部/晋升仍出自统一池。
// 切 tab 零请求零抖动；不落 cookie（张老师定「默认为全部」，无需记忆档）。
// 行节点由服务端渲染传入，自带业务 key；各档行号由服务端按档独立编好。
"use client";

import { useState } from "react";
import type { ReactNode } from "react";

export function HeadlinesTabs({
  title,
  all,
  record,
  comp,
  labels,
  empty,
}: {
  /** 服务端渲染好的标题节点（h2 + 规则气泡），放进 .news_head 与 tabs 同排 */
  title: ReactNode;
  /** 三档行节点（服务端按档渲染好）：全部=统一动态排序 9 席；晋升=SUB 候选同算法独立重排前 9；比赛=独立列表 */
  all: ReactNode[];
  record: ReactNode[];
  comp: ReactNode[];
  /** 三档文案（服务端 t() 译好传入，客户端免翻译依赖） */
  labels: { all: string; record: string; comp: string };
  /** 空态文案（某档无行时兜底，同新闻流「还没有记录。」） */
  empty: string;
}) {
  const [tab, setTab] = useState<"all" | "record" | "comp">("all");
  const visible = tab === "all" ? all : tab === "record" ? record : comp;
  const defs = [
    { key: "all" as const, label: labels.all },
    { key: "record" as const, label: labels.record },
    { key: "comp" as const, label: labels.comp },
  ];
  return (
    <>
      <div className="news_head">
        {title}
        <div className="news_tabs ranking_tabs">
          {defs.map((d) =>
            tab === d.key ? (
              <span key={d.key} className="current">
                {d.label}
              </span>
            ) : (
              <a
                key={d.key}
                href="#"
                onClick={(e) => {
                  e.preventDefault();
                  setTab(d.key);
                }}
              >
                {d.label}
              </a>
            )
          )}
        </div>
      </div>
      <table cellPadding={0} cellSpacing={0} className="table">
        <tbody>
          {visible}
          {visible.length === 0 && (
            <tr>
              <td className="text">{empty}</td>
              <td></td>
            </tr>
          )}
        </tbody>
      </table>
    </>
  );
}
