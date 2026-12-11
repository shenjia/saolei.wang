// 评级标准页表格 + 指标筛选器（客户端组件，2026-12-11 张老师定）：
// Time / 3BV/s / STNB / IOE 四个 tab，默认 Time，切换后表格只显示所选指标的
// 初级/中级/高级/总计四列。筛选器与标题同行（2026-12-11 二轮反馈：tab 在标题右侧，
// 不在说明文本下面），说明文本紧随其后。所有文案与数据均由服务端页准备好传入，
// 本组件零翻译依赖。
"use client";

import { useState } from "react";
import { gradeColor } from "@/lib/videoscore";
import type { RatingMetric } from "@/lib/radar";

export interface RatingThresholdCell {
  operator: string;
  value: string;
}

export interface RatingMetricColumn {
  key: string;
  /** 已翻译的级别名（初级/中级/高级/总计 ↔ Beg/Int/Exp/Total） */
  name: string;
  cells: RatingThresholdCell[];
}

export interface RatingMetricData {
  key: RatingMetric;
  /** tab 标签（Time / 3BV/s / STNB / IOE，通用名不翻译） */
  label: string;
  /** 该指标 4 列阈值是否齐全（STNB/IOE 新列未重算前为 false → 显示等待提示） */
  ready: boolean;
  columns: RatingMetricColumn[];
}

export interface RatingRangePart {
  prefix: string;
  value: string;
  suffix: string;
}

export default function RatingStandardTable({
  title,
  note,
  grades,
  rangeParts,
  metrics,
  pendingText,
  columnHeaders,
}: {
  /** 已翻译的页面标题（评级标准 ↔ Rating Criteria） */
  title: string;
  /** 已翻译的说明文案 */
  note: string;
  grades: readonly string[];
  rangeParts: RatingRangePart[];
  metrics: RatingMetricData[];
  pendingText: string;
  columnHeaders: { grade: string; range: string };
}) {
  // 默认 Time（2026-12-11 张老师定）
  const [metric, setMetric] = useState<RatingMetric>("time");
  const active = metrics.find((m) => m.key === metric) ?? metrics[0];
  return (
    <>
      <div className="rating_head">
        <h1>{title}</h1>
        <ul className="tabs rating_metric_tabs">
          {metrics.map((m) => (
            <li key={m.key}>
              <em className={m.key === metric ? "active" : undefined} onClick={() => setMetric(m.key)}>
                {m.label}
                {!m.ready ? "*" : ""}
              </em>
            </li>
          ))}
        </ul>
      </div>
      <p className="rating_note">{note}</p>
      {active.ready ? (
        <div className="rating_table_wrap">
          <table className="table rating_table" cellPadding={0} cellSpacing={0}>
            <thead>
              <tr>
                <th className="grade_col">{columnHeaders.grade}</th>
                <th className="range_col">{columnHeaders.range}</th>
                {active.columns.map((column) => (
                  <th key={column.key}>{column.name}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {grades.map((grade, index) => (
                <tr key={grade}>
                  <th className="grade_col" style={{ color: gradeColor(grade) }}>
                    {grade}
                  </th>
                  <td className="range_col">
                    {rangeParts[index].prefix}{" "}
                    <span className="range_number">{rangeParts[index].value}</span>{" "}
                    {rangeParts[index].suffix}
                  </td>
                  {active.columns.map((column) => {
                    const cell = column.cells[index];
                    return (
                      <td key={column.key}>
                        <span className="threshold_operator">{cell.operator}</span>{" "}
                        <span className="threshold_number">{cell.value}</span>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="rating_pending">{pendingText}</p>
      )}
    </>
  );
}
