// 头条筛选 tabs（2026-12-12 张老师需求）：全部/纪录/比赛三档，默认「全部」。
// 9 席池由服务端一次直出（全部=统一动态排序结果），本组件纯客户端显隐过滤——
// 切 tab 零请求零抖动；不落 cookie（张老师定「默认为全部」，无需记忆档）。
// tab 样式与新闻流/录像区同款大号版（.ranking_tabs）；行节点由服务端渲染传入，
// 自带业务 key，切档仅增删数组元素、不重渲染行内容。
"use client";

import { useState } from "react";
import type { ReactNode } from "react";

/** 单行：tab=所属筛选档（news 行→record；③⑤⑥比赛行→comp）；node=服务端渲染好的 <tr> */
export interface HeadlinesTabRow {
  tab: "record" | "comp";
  node: ReactNode;
}

export function HeadlinesTabs({
  rows,
  labels,
  empty,
}: {
  rows: HeadlinesTabRow[];
  /** 三档文案（服务端 t() 译好传入，客户端免翻译依赖） */
  labels: { all: string; record: string; comp: string };
  /** 空态文案（某档无行时兜底，同新闻流「还没有记录。」） */
  empty: string;
}) {
  const [tab, setTab] = useState<"all" | "record" | "comp">("all");
  const visible = tab === "all" ? rows : rows.filter((r) => r.tab === tab);
  const defs = [
    { key: "all" as const, label: labels.all },
    { key: "record" as const, label: labels.record },
    { key: "comp" as const, label: labels.comp },
  ];
  return (
    <>
      <div className="news_tabs ranking_tabs headlines_tabs">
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
      <table cellPadding={0} cellSpacing={0} className="table">
        <tbody>
          {/* node 为服务端渲染好的行元素（自带业务 key），按档过滤直出 */}
          {visible.map((r) => r.node)}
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
