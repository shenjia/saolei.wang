"use client";

// 开关占比两 tab（2026-12-02 张老师定）：原单列 13 行太高，拆「体验 / 操作」两个
// 筛选 tab——分组与前台练习页设置浮窗「体验设置 / 操作设置」完全一致，默认体验。
// 服务端页把已按组分好的数据传进来，本组件只管 tab 切换与渲染（档位配色沿用原口径
// >66% 绿 / >33% 黄 / 其余红；分母=同期总盘数，开关可叠加、之和可 >100%）。

import { useState } from "react";
import { BarList } from "./Charts";

export interface SwitchItem {
  label: string;
  value: number;
}

export function SwitchShareTabs({
  exp,
  ops,
  total,
}: {
  /** 体验组（与前台设置浮窗「体验设置」tab 同组同序） */
  exp: SwitchItem[];
  /** 操作组（与前台设置浮窗「操作设置」tab 同组同序） */
  ops: SwitchItem[];
  /** 同期总盘数（占比分母） */
  total: number;
}) {
  const [tab, setTab] = useState<"exp" | "ops">("exp");
  const items = (tab === "exp" ? exp : ops).map((s) => {
    const pct = total > 0 ? Math.round((s.value / total) * 100) : 0;
    return {
      label: s.label,
      value: pct,
      color: pct > 66 ? "#a6e22e" : pct > 33 ? "#fdc61d" : "#f92672",
    };
  });
  return (
    <>
      {/* tab 条：样式沿用后台 admin_btn（同 UserGroupTabs 口径），默认体验 */}
      <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
        {(
          [
            { key: "exp", label: "体验" },
            { key: "ops", label: "操作" },
          ] as const
        ).map(({ key, label }) => (
          <button
            key={key}
            type="button"
            className={`admin_btn${tab === key ? " primary" : ""}`}
            aria-selected={tab === key}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </div>
      {total > 0 ? (
        <BarList items={items} unit="%" />
      ) : (
        <div className="admin_empty">暂无开关数据（自今日起记）</div>
      )}
    </>
  );
}
