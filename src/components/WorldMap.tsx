"use client";

// 世界榜 · 交互式世界地图（2026-10-15 张老师需求，地区榜 AreaMap 同款交互）
// 放在排行规则下方单列全宽展示（当日两定：右栏双栏版地图被压窄看不清，改终版），
// 按「综合排行指数」给各国填色（开方归一：越高越黄、越低越灰）；悬停国家高亮 +
// 气泡（领军人物 → 最高排名（数字金色）→ TOP100人数 → 排行人数 → 综合排行指数）。
// 指数行 2026-10-15 曾按张老师要求去除（当时觉得对玩家无意义），2026-11-30 张老师
// 要求恢复显示（以万为单位、金色）；最高排名/TOP100人数两行 2026-11-30 当日追加。
// 点击定位已去除——滚动定位在 TOP100 表前不生效。表行悬停反向高亮
// 地图国家（双向联动）。气泡用 wm_tip 修饰类放大字号（单列全宽版式下看小字费劲），
// 地区榜右栏小地图仍用原 am_tip 小字。
// 国界几何是静态数据（src/lib/world-map-geo.ts，由 scripts/build-world-map.py 生成）：
// 无第三方地图服务、无 Key、可离线；中国国界按我国标准口径（含台湾省与南海诸岛九段线），
// chinese-taipei 旗帜选手并入中国统计（lib/worldtop.ts FLAG_ISO）。

import { useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import type { WorldCountryDatum } from "@/lib/worldtop";
import { GEO_COUNTRIES, GEO_MINI, GEO_NINE, MAP_H, MAP_W } from "@/lib/world-map-geo";
import { worldCountryEnNames } from "@/lib/world-map-names";
import { useT, useLocale } from "./LocaleProvider";

// 综合排行指数配色（与地区榜同款）：开方归一后 #4B4A41（灰）→ #FDC61D（站点金）
const C0 = [0x4b, 0x4a, 0x41];
const C1 = [0xfd, 0xc6, 0x1d];

function ramp(t: number): string {
  const k = Math.max(0, Math.min(1, t));
  const c = C0.map((v, i) => Math.round(v + (C1[i] - v) * k));
  return `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

const LEGEND = `linear-gradient(90deg,${Array.from({ length: 7 }, (_, i) => `${ramp(i / 6)} ${Math.round((i / 6) * 100)}%`).join(",")})`;

/** 综合排行指数显示（2026-11-30 张老师定：以万为单位）——≥1 万显示一位小数 + 万，
    不足 1 万的迷你国家回退原值（避免出现「0.0 万」） */
function fmtPower(p: number): { num: string; wan: boolean } {
  if (p >= 10000) return { num: (p / 10000).toFixed(1), wan: true };
  return { num: String(p), wan: false };
}

export function WorldMap({
  data,
  hover,
  onHover,
}: {
  data: WorldCountryDatum[];
  /** 当前高亮的国家 ISO（地图与表格双向联动共用） */
  hover: string | null;
  onHover: (iso: string | null) => void;
}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  // 英文站 i18n（2026-12-10 张老师要求「地图应为 World Map」）：界面文案走词典；
  // 国名取 ICU 生成的英文名（lib/world-map-names.ts，零手抄），缺名回落中文
  const t = useT();
  const locale = useLocale();
  const enNames = locale === "en" ? worldCountryEnNames() : null;
  // 气泡只由地图自身的悬停驱动（表格行悬停只高亮国家，不在鼠标旧位置弹气泡）
  const [tipIso, setTipIso] = useState<string | null>(null);
  const cname = (iso: string, zh: string) => enNames?.[iso] ?? zh;
  /** 带单位的数值后的单位元素：译文中单位为空串（英文站无「位 / 人」这类量词）时整个 em
   *  不渲染——空 em 仍带 `.tp_row em` 的 4px 左边距，会让右对齐的数值列缩进、与上下行不齐。 */
  const unit = (key: string) => {
    const u = t(key);
    return u ? <em className="unit">{u}</em> : null;
  };

  const maxPower = data.reduce((m, d) => Math.max(m, d.power), 0) || 1;
  const byIso = new Map(data.map((d) => [d.iso, d]));
  const hot = tipIso ? byIso.get(tipIso) : undefined;
  const pw = hot ? fmtPower(hot.power) : null;

  /** 地图内悬停：同时驱动高亮（外传）与气泡（内部） */
  const enter = (iso: string | null) => () => {
    onHover(iso);
    setTipIso(iso);
  };

  // 气泡跟随鼠标（直接改样式，避免每帧重渲染整张地图）
  const move = (e: ReactMouseEvent) => {
    const stage = stageRef.current;
    const tip = tipRef.current;
    if (!stage || !tip) return;
    const r = stage.getBoundingClientRect();
    const tw = tip.offsetWidth;
    const th = tip.offsetHeight;
    let x = e.clientX - r.left + 16;
    if (x + tw > r.width - 8) x = e.clientX - r.left - tw - 16;
    const y = Math.max(4, Math.min(e.clientY - r.top - 10, r.height - th - 4));
    tip.style.left = `${x}px`;
    tip.style.top = `${y}px`;
  };

  return (
    <div className="area_map">
      <div className="am_head">
        {/* 世界榜的地图标题（张老师 2026-12-10 定：World Map）。用作用域键而非通用词「地图」——
            地区榜 AreaMap 的地图是「中国地图」，将来翻译时译法不同，不能共用 */}
        <div className="am_title">{t("地图（世界榜地图标题）")}</div>
        <div className="am_legend">
          <span>{t("弱")}</span>
          <span className="lg_bar" style={{ background: LEGEND }}></span>
          <span>{t("强")}</span>
        </div>
      </div>
      <div
        className="am_stage"
        ref={stageRef}
        onMouseMove={move}
        onMouseLeave={() => {
          onHover(null);
          setTipIso(null);
        }}
      >
        <svg viewBox={`0 0 ${MAP_W} ${MAP_H}`} className="am_svg" role="img" aria-label={t("世界排行分布地图")}>
          {/* 空白底：鼠标移到无数据区域时收起气泡 */}
          <rect className="am_bg" x="0" y="0" width={MAP_W} height={MAP_H} onMouseEnter={enter(null)} />
          <g>
            {GEO_COUNTRIES.map((c) => {
              const d = byIso.get(c.k);
              return (
                <path
                  key={c.k}
                  className={`ctr${d ? "" : " nodata"}${hover === c.k ? " hovering" : ""}`}
                  d={c.d}
                  fill={d ? ramp(Math.sqrt(d.power / maxPower)) : undefined}
                  onMouseEnter={enter(d ? c.k : null)}
                  aria-label={d ? t("{name}：第 {rank} 位 · {players} 人", { name: cname(d.iso, d.name), rank: d.rank, players: d.players }) : t("暂无数据")}
                />
              );
            })}
          </g>
          {/* 南海诸岛九段线（我国标准地图口径，常显） */}
          <path className="wnine" d={GEO_NINE} />
          {/* 小国引线圆点（国土过小或 110m 未收录，保证可悬停） */}
          {GEO_MINI.map((m) => {
            const d = byIso.get(m.k);
            return (
              <g
                key={m.k}
                className={`mini${hover === m.k ? " on" : ""}`}
                onMouseEnter={enter(d ? m.k : null)}
              >
                <circle
                  cx={m.x}
                  cy={m.y}
                  r="2.2"
                  fill={d ? ramp(Math.sqrt(d.power / maxPower)) : "#302f28"}
                  stroke="rgba(248,248,242,.55)"
                  strokeWidth=".7"
                />
                <line x1={m.x} y1={m.y} x2={m.lx} y2={m.ly} />
                <text className="mlbl" x={m.lx + (m.side > 0 ? 3 : -3)} y={m.ly + 3} textAnchor={m.side > 0 ? "start" : "end"}>
                  {cname(m.k, m.n)}
                </text>
              </g>
            );
          })}
        </svg>
        <div className={`am_tip wm_tip${hot ? " show" : ""}`} ref={tipRef}>
          {hot && (
            <>
              <div className="tp_head">
                <b>{cname(hot.iso, hot.name)}</b>
                {/* 名次数字金色（.tp_head span em，2026-10-15 起；2026-12-10 张老师再报
                    「No.xxx overall 中的 xxx 应是金色」）。必须拆成「前缀 / <em>数字</em> / 后缀」
                    拼 JSX——整句走词典会输出纯字符串，<em> 没了金色就丢（上一轮 i18n 时犯过）。 */}
                <span>
                  {locale === "en" ? (
                    <>
                      No.&nbsp;<em>{hot.rank}</em>&nbsp;overall
                    </>
                  ) : (
                    <>
                      综合排行第&nbsp;<em>{hot.rank}</em>&nbsp;位
                    </>
                  )}
                </span>
              </div>
              <div className="tp_row">
                <i>{t("领军人物")}</i>
                <b>{hot.bestName}</b>
              </div>
              {/* 最高排名＝领军人物的世界名次：不加粗与下排同字体，数字金色，
                  「位」走 em.unit 与「人」同宽（11px）使数字右缘对齐（2026-11-30 张老师要求） */}
              <div className="tp_row">
                <i>{t("最高排名")}</i>
                {/* 数字金色；「位 / No.」走 em.unit 与下排单位同宽，使数字右缘对齐
                    （2026-11-30 张老师要求，英文站沿用） */}
                <span>
                  {locale === "en" ? (
                    <>
                      <span className="gold">{hot.bestRank}</span>
                      {unit("位（世界地图最高排名单位）")}
                    </>
                  ) : (
                    <>
                      第 <span className="gold">{hot.bestRank}</span>
                      <em className="unit">位</em>
                    </>
                  )}
                </span>
              </div>
              {/* TOP100人数＝该国进入世界前 100 的人数（2026-11-30 张老师要求） */}
              <div className="tp_row">
                <i>{t("TOP100人数")}</i>
                <b>
                  {hot.top100} {unit("人（世界地图人数单位）")}
                </b>
              </div>
              <div className="tp_row">
                <i>{t("排行人数（世界地图气泡）")}</i>
                <b>
                  {hot.players} {unit("人（世界地图人数单位）")}
                </b>
              </div>
              {/* 综合排行指数（2026-11-30 张老师要求恢复显示，以万为单位，金色渲染） */}
              {pw && (
                <div className="tp_row">
                  <i>{t("综合指数")}</i>
                  {/* 指数以「万」为单位（2026-11-30 张老师定）。中文「1.2 万」；英文站 ICU 习惯
                      写成 12,000 的千分位形态，这里把「万」单位换成等值的千分位数值 */}
                  <b className="gold">
                    {pw.wan && locale === "en" ? (Number(pw.num) * 10000).toLocaleString("en-US") : pw.num}
                    {pw.wan && locale !== "en" && (
                      <>
                        {" "}
                        <em className="unit">万</em>
                      </>
                    )}
                  </b>
                </div>
              )}
            </>
          )}
        </div>
      </div>
      <div className="am_hint">
        <span className="am_hint_h">{t("鼠标悬停查看国家详情")}</span>
      </div>
    </div>
  );
}
