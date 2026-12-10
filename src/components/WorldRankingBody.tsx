"use client";

// 世界榜主体（TOP100 表卡 + 规则 + 交互式世界地图，单列堆叠）
// 2026-10-15 张老师需求：世界排行加世界地图——悬停国家显示领军人物（气泡置顶）/
// 排行人数，数据从世界排行全量抓取（一天一次）。
// 版式当日两定：先试地区榜同款双栏（地图右列），张老师反馈「地图太宽放右栏
// 压缩后看不清」，终版改「地图放排行规则下面」——三块按 DOM 顺序平级堆叠
// （表卡 → 规则 → 地图）。#world_top 必须是 #page 直接子元素（globals.css 的
// #page.ranking_old.main > #world_top 窄版字号/列宽样式全是直接子选择器，
// 中间不能有包装层），页宽走 ranking_old 窄版口径（不挂 two_columns）。
// 表格与地图共用 hover 态（双向联动），二者必须留在同一 client 组件里，
// 故由本组件渲染三块；页头与规则是服务端内容，以 props 传入（RSC 序列化，
// 正规用法）。地图数据抓取失败（stats=null）时整块隐藏，页面回落到纯 TOP100 形态。
// 点击定位功能已按张老师要求去除（滚动定位在 TOP100 表前不生效）。

import { useState, type ReactNode } from "react";
import { useT } from "./LocaleProvider";
import { WorldTop100Table } from "./WorldTop100Table";
import { WorldMap } from "./WorldMap";
import { FlopPlayer } from "./FlopPlayer";
import type { WorldCountryDatum, WorldRow } from "@/lib/worldtop";

export function WorldRankingBody({
  rows,
  stats,
  head,
  rules,
}: {
  rows: WorldRow[];
  /** 全量国家聚合（null = 抓取失败，隐藏地图） */
  stats: WorldCountryDatum[] | null;
  /** 页头（.page_head，服务端渲染，插在主卡片顶部） */
  head?: ReactNode;
  /** 规则板块（.box.rank_rules，服务端渲染，规则下方接地图） */
  rules?: ReactNode;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const t = useT();

  return (
    <>
      {/* id 保留：globals.css #world_top 列内距等选择器仍挂此卡片；
          平级结构＝#page 直接子元素，窄版 > 直接子选择器样式全部恢复生效 */}
      {/* 纪录点击播放（原站 avf 经 /api/world/video 代理，站内 flop 播放器渲染）。
          ⚠️ FlopPlayer 必须在 #world_top 卡外：卡带 container-type: inline-size
          （日期按需隐藏），containment 对 position:fixed 的 iframe 同样成立包含块
          ——老 Blink（OPPO 自带浏览器等 Chromium 105~127）下全屏 flop 播放器会被
          劫持到卡内定位（2026-11-07 用户主页称号区同根因案）。挪出后 fixed 恒对
          viewport，全引擎一致。 */}
      {rows.length > 0 && <FlopPlayer />}
      <div id="world_top" className="box ranking_box">
        {head}
        {rows.length > 0 && (
          <WorldTop100Table
            rows={rows}
            hoverIso={stats ? hover : undefined}
            onHoverIso={stats ? setHover : undefined}
          />
        )}
        {rows.length === 0 && (
          <p className="world_fail">{t("暂时无法获取世界排行，请稍后再试。")}</p>
        )}
      </div>
      {rules}
      {stats && stats.length > 0 && <WorldMap data={stats} hover={hover} onHover={setHover} />}
    </>
  );
}
