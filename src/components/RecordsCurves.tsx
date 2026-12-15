"use client";

// 纪录页左侧「纪录」大板块（2026-10-28 三轮，张老师口径）：
// · 板块 = 标准卡片（.box）+ page_head（h1「纪录」左 + 级别筛选器右，复刻排行页页头）；
//   筛选器 = 总计/初级/中级/高级（.ranking_tabs 复用；总计为 sum_time 三级齐全口径，
//   无历史事件流只出当前纪录单点卡片）。
// · 每级别三图（时间 / 3BV/s / STNB）纪录演变；级别专属色：
//   总计金 #fdc61a / 初级绿 #a6e22e / 中级橙 #f79646 / 高级金 #fdc61a。
// · 卡片小标题「XX纪录：xx.xx 人名 性别 军衔徽章+军衔名 创造于日期（距今 N 天）」
//   ——纪录值在人名之前；人名+性别+军衔严格复刻首页尺寸（14px 标准字号，无 small 变体）。
// · 每点 hover 浮层：日期（距今天数）/ 纪录值 / 创造者（人名+性别+军衔强制同行）/ 保持时长。
// · 图表横向自适应（三轮张老师要求）：全宽铺开优先，点密时压缩每点横向格宽
//   （下限 6px），只有 >600 点的极端情况才转横向滚动——中级/高级不再出滚动条。
// · 移动端触摸（八轮 2026-10-28 张老师反馈）：①气泡垂直位置随触点翻转
//   （上半区沉底/下半区贴顶），手指不再挡气泡；②触摸选中在松手后保持
//   （pointerleave 只对鼠标清 hover），滚动或切级别才清除——修「点了没气泡」。
// · 九轮（2026-10-28）：移动端标题与筛选器同行（CSS 侧）；窄容器图表加高 220。
// · 十轮（同日，张老师定）：标题行改首页新闻板块同款 .news_head——保证标题与
//   筛选器同行的权威实现（组件级 flex wrap，不受 page_head 移动端堆叠规则影响），
//   桌面/移动断点补丁随之全退，间距用 news_head 自带 19.5px 首页节奏。
// · 「距今 N 天」按浏览器本地时间实时算——SSR 与客户端可能跨天差 1，
//   该 span 挂 suppressHydrationWarning（绝对日期不受影响）。
// · 十三轮（2026-11-06）：修手机端「点击位置和高亮位置不一样」——根因是
//   WebKit（zoom 标准化前）gBCR 不含 zoom 而 clientX 是视觉坐标，混算错位；
//   改为每点铺透明命中竖条，命中交给浏览器 hit-test，组件内零坐标换算。
// · 十四轮（2026-11-06 张老师需求）：鼠标点击已 hover 的点→打开该纪录对应录像
//   /video/<v>；十五轮（2026-11-07 张老师反馈）：PC 端改为**新标签页**打开
//   （window.open），与全站录像链接口径一致；触摸端保持「选中+气泡保持」语义不跳转
//   （手指场景误触代价高）；总计等无录像点（v=0）不跳。按下与松开须落在同一点，
//   拖拽扫过不触发。有录像可跳时 hover 点显示 pointer 手势光标。
// · 十六轮（2026-11-07 张老师定）：手机端没有 hover 层——触摸端第一次点按仅选中
//   （移动高亮+出气泡），**再点同一个数据点**才新标签打开该点录像页。「同一个点」
//   按数据点判定而非屏幕像素（手指精度低）；判定用「本次按下前选中的点」
//   （downPrevRef，否则首 tap 即跳）；滚动清选中后首次 tap 恒只选中。

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { AvatarCell } from "./Cells";
import { TitleBadge } from "./TitleBadge";
import type { TitlePair } from "@/lib/title-system";
import { useT as useTR, useLocale } from "./LocaleProvider";
import { translateNumbered } from "@/lib/i18n/core";
import { UNREACHABLE_3BV, type VideoLevel } from "@/lib/config";
import { gradeColor } from "@/lib/videoscore";
import { scoreTime } from "@/lib/format";
import { bbvProbabilityPercent } from "@/lib/bbv-probability";

export interface CurvePoint {
  /** 录像 id（点击跳 /video/<v>；总计无对应录像=0 不渲染链接） */
  v: number;
  /** 创造者 uid（跳 /user/<u>） */
  u: number;
  n: string;
  /** 创造者英文名（hover 气泡「姓名（英文名）#ID」用，2026-10-29） */
  en?: string;
  /** 创造者性别（0=女 1=男，首页 AvatarCell 同口径） */
  s: number;
  /** 上传时刻 Unix 秒（纪录创造时间） */
  x: number;
  /** 纪录值原值：time=毫秒；3bvs=×1000；stnb=原值 */
  y: number;
  /** 双体系称号对（服务端批量换算好） */
  t: TitlePair;
}

export interface CurveChart {
  metric: "time" | "3bvs" | "stnb";
  metricName: string;
  points: CurvePoint[];
}

/** 级别 key（四轮：总计/初级/中级/高级四档筛选） */
type LevelKey = "total" | "beg" | "int" | "exp";

/** 级别专属色（2026-10-28 张老师定：绿橙金；总计=金）。
 *  导出给用户主页「纪录」板块（UserRecordsSection）复用同套配色 */
export const LEVEL_COLORS: Record<LevelKey, string> = {
  total: "#fdc61a",
  beg: "#a6e22e",
  int: "#f79646",
  exp: "#fdc61a",
};

const PAD_T = 14;
const PAD_B = 22;
const PAD_X = 8;
/** 图高：桌面 150 / 窄容器（移动端单列）220——见 ChartCard 内 H 的计算（九轮） */
/** 滚动兜底阈值（三轮：≤600 点一律压缩进容器宽不出滚动条；>600 点极罕见才滚） */
const SCROLL_THRESHOLD = 600;

/** 纪录值显示：与全站口径一致（time 3 位小数秒精确显示（2026-11-05 口径）/ 3bvs 3 位小数 / stnb 1 位小数=STNB 榜同款） */
function fmtVal(metric: CurveChart["metric"], v: number): string {
  if (metric === "time") return (v / 1000).toFixed(3);
  if (metric === "3bvs") return (v / 1000).toFixed(3);
  return v.toFixed(1);
}

/** 轴/浮层通用格式（Y 轴刻度 2 位足够读） */
function fmtAxis(metric: CurveChart["metric"], v: number): string {
  if (metric === "3bvs") return (v / 1000).toFixed(2);
  if (metric === "stnb") return v.toFixed(1);
  return (v / 1000).toFixed(2);
}

/** 坐标系变换（2026-11-06 张老师定，当日二次修订）：time 用倒数坐标系（1/毫秒——时间越小变换值越大，
 *  趋势自然向上爬）；stnb 用 10/17 次方坐标系（v^(10/17)≈v^0.588——高分差异压缩、低分差异放大，
 *  曲线前中期爬坡更陡）；3bvs 线性。统一口径：变换值越大 = 成绩越好 = 越靠图顶 */
function transformY(metric: CurveChart["metric"], v: number): number {
  if (metric === "time") return 1 / v;
  if (metric === "stnb") return Math.pow(v, 10 / 17);
  return v;
}

/** 变换值 → 原值（网格线标签反解用） */
function invertY(metric: CurveChart["metric"], t: number): number {
  if (metric === "time") return 1 / t;
  if (metric === "stnb") return Math.pow(t, 17 / 10);
  return t;
}

/** +08:00 日期（与全站切天口径一致） */
function fmtDate(ts: number): string {
  return new Date((ts + 28800) * 1000).toISOString().slice(0, 10);
}

function daysAgo(ts: number): number {
  return Math.max(0, Math.floor((Date.now() / 1000 - ts) / 86400));
}

/** 保持时长：下一点 - 本点；末点=至今。
 *  单位自适应（2026-11-30 张老师定）：不足 1 小时显示分钟、不足 1 天显示小时、
 *  不足 30 天显示天、不足 365 天显示个月、其余显示年——用户主页与 /records 纪录页共用。
 *  二轮（同日张老师纠偏「怎么会有 24 小时这种尺度」）：档位按**四舍五入后的显示值**判，
 *  显示值一旦碰到上一档（60 分钟 / 24 小时 / 30 天 / 12 个月）就进位到上一档，
 *  绝不出现「60 分钟」「24 小时」「30 天」「12.0 个月」这类跨档文案。 */
function holdText(fromTs: number, toTs: number): string {
  const s = toTs - fromTs;
  const trim = (v: number) => v.toFixed(1).replace(/\.0$/, "");
  if (s < 3600) {
    const m = Math.max(1, Math.round(s / 60));
    return m >= 60 ? "1 小时" : `${m} 分钟`;
  }
  if (s < 86400) {
    const h = Math.round(s / 3600 * 10) / 10;
    return h >= 24 ? "1 天" : `${trim(h)} 小时`;
  }
  const d = s / 86400;
  if (d >= 365) {
    const y = Math.round(d / 365 * 10) / 10;
    return `${trim(y)} 年`;
  }
  if (d >= 30) {
    const mo = Math.round(d / 30 * 10) / 10;
    return mo >= 12 ? "1 年" : `${trim(mo)} 个月`;
  }
  const dd = Math.round(d);
  return dd >= 30 ? "1 个月" : `${dd} 天`;
}

/** 单图卡（纪录页 MetricSection 与用户主页「纪录」板块共用；2026-11-06 导出） */
export function ChartCard({
  chart,
  levelName,
  color,
}: {
  chart: CurveChart;
  levelName: string;
  color: string;
}) {
    const tr = useTR();
  const locale = useLocale();
  const wrapRef = useRef<HTMLDivElement>(null);
  const downIdxRef = useRef<number | null>(null);
  // ≤600 点的布局宽直接用 CSS 撑满容器（见 svg style），boxW 只用来钉 viewBox/maxWidth；
  // 初始 0（SSR/首帧）→ ||600 兜底。首帧 SVG 宽度恒贴合容器，不依赖 measure，
  // 消除「SSR 固定 600 > 容器实际 ~556-570 → 首帧溢出闪横滚条 → ResizeObserver
  // 校准后消失」的闪现窗口（张老师 2026-11-10 报：个人主页/纪录页刷新闪现横线滚动条）
  const [boxW, setBoxW] = useState(0);
  // 九轮（2026-10-28 张老师要求）：移动端单列模式图表加高——判据用视口媒体查询，
  // 不用容器宽：全站移动端有 #page zoom 缩放体系（页面按 ~600px 布局再整体缩小），
  // 容器宽恒在 ~518 上下浮动，用它会漏判/误判；≤768 与单列化断点同口径
  const [narrow, setNarrow] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  const [tipLeft, setTipLeft] = useState(0);
  // 八轮（2026-10-28 张老师反馈移动端）：气泡垂直位置随触点翻转——手指按在图表
  // 上半区时气泡沉底、下半区时贴顶，避免触点（手指）正好压住气泡
  const [tipBelow, setTipBelow] = useState(false);
  // hover 的同步副本（ref）：判「二次点按」读的是 pointerdown 前的选中态，
  // state 异步刷新不可靠，一律走 ref
  const hoverRef = useRef<number | null>(null);
  // 十六轮（2026-11-07 张老师定移动端跳转交互）：手机端没有 hover 层——
  // 第一次点按仅选中数据点（移动高亮+出气泡），再点同一个点才跳转该点录像页。
  // 「同一个点」按数据点判定（不按屏幕像素——手指精度低按不住同一像素）。
  // downPrevRef=本次按下前选中的点（pointerdown 时从 hoverRef 快照），
  // pointerup 触摸分支判 downPrev===按下命中点 → 二次点按成立
  const downPrevRef = useRef<number | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const update = () => setBoxW(el.clientWidth || 600);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    const mq = window.matchMedia("(max-width: 768px)");
    const mqUpdate = () => setNarrow(mq.matches);
    mqUpdate();
    mq.addEventListener("change", mqUpdate);
    return () => {
      ro.disconnect();
      mq.removeEventListener("change", mqUpdate);
    };
  }, []);

  const pts = chart.points;
  const n = pts.length;

  // 九轮（2026-10-28 张老师要求）：移动端单列模式图表加高（150→220），
  // 手指有更多可操作纵向空间；缩放体系下 220 布局 px 在 0.65~0.76 档
  // 实际 ≈ 145~165 物理 px（旧 150 → ~100），增益明显。SSR/首帧走桌面高，挂载后校准
  const H = narrow ? 220 : 150;

  if (n < 2) {
    // 单点（总计当前纪录）：完整标题行 + 居中说明（无演变曲线）
    const only = pts[0];
    return (
      <div className="rec_card">
        <div className="rec_head">
          <span className="rec_name">
            {tr("{level}{metric}：", { level: levelName, metric: chart.metricName })}
          </span>
          {only ? (
            <>
              {only.v > 0 ? (
                <Link className="rec_val" href={`/video/${only.v}`} target="_blank" prefetch={false} title={tr("点击查看该录像（新标签页）")}>
                  {fmtVal(chart.metric, only.y)}
                </Link>
              ) : (
                <span className="rec_val">{fmtVal(chart.metric, only.y)}</span>
              )}
              <span className="rec_meta">　</span>
              <AvatarCell id={only.u} name={only.n} englishName={only.en} sex={only.s} link className="rec_user" gender="small" />
              <TitleBadge title={only.t.m} classic={only.t.c} link />
              <span className="rec_meta">
                　{tr("创造于")} {fmtDate(only.x)}{tr("（距今")}{" "}
                <span suppressHydrationWarning>{daysAgo(only.x)}</span> {tr("天）")}
              </span>
            </>
          ) : (
            <span className="rec_meta">{tr("暂无数据")}</span>
          )}
        </div>
        <div className="rec_chart_empty">{tr("暂无演变数据（当前纪录快照）")}</div>
      </div>
    );
  }

  // 横向自适应（2026-11-06 张老师纠偏：图表必须全限制在板块以内）：
  // ≤600 点一律压缩进容器宽（不再有 6px/点下限——原下限会令 W=n×6>容器宽，
  // 用户主页点密的 3BV/s/STNB 曲线实测出横向滚动条）；仅 >600 点极端情况
  // 保留横向滚动兜底
  // ≤600 点：viewBox 用容器宽，首帧未量到（boxW=0）时 600 兜底——元素宽已由 CSS
  // width:100% 贴合容器，viewBox 600 vs 容器 ~560 只会让首帧内容等比微缩 ~7%
  // （一帧后 ResizeObserver 校准，肉眼不可见），**不再溢出容器出滚动条**；
  // >600 点：W 固定 n×26，横向滚动从首帧就存在（稳定状态，非闪现）
  const W = n > SCROLL_THRESHOLD ? n * 26 : (boxW || 600);
  const scrollMode = n > SCROLL_THRESHOLD;
  // 纵轴坐标系（2026-11-06 张老师定，当日二次修订）：time 倒数 / stnb 10/17 次方 / 3bvs 线性——
  // 统一「变换值越大越靠顶」，顶部恒为最好成绩
  const ts = pts.map((p) => transformY(chart.metric, p.y));
  const tmin = Math.min(...ts);
  const tmax = Math.max(...ts);
  const tspan = tmax - tmin || 1;
  const y = (v: number) => {
    const t = transformY(chart.metric, v);
    return PAD_T + (1 - (t - tmin) / tspan) * (H - PAD_T - PAD_B);
  };
  const x = (i: number) => PAD_X + (W - PAD_X * 2) * (i / (n - 1));
  /** 命中竖条宽（十三轮）= 相邻点中心距；+1px 重叠消相邻条间缝隙 */
  const colw = (W - PAD_X * 2) / (n - 1) + 1;
  const line = pts.map((p, i) => `${i ? "L" : "M"}${x(i)},${y(p.y)}`).join(" ");

  const labelStep = Math.max(1, Math.ceil(n / 8));
  const last = pts[n - 1];

  // 十三轮（2026-11-06 张老师反馈：手机端点击位置和高亮位置不一样）：触点→数据点
  // 不再用 clientX/rect 换算——移动端 #page zoom 下 WebKit（zoom 标准化前）的
  // getBoundingClientRect 完全不含 zoom（flop 事故 7ea1014 实证语义），而 clientX
  // 是视觉坐标（含 zoom），两套参考系混算在 zoom<1 时换算值系统性偏小、越靠右
  // 偏得越多，高亮竖线/圆点因此偏离触点。改为每个数据点铺一条透明命中竖条
  // （fill=transparent 可命中、全高无缝覆盖），命中判定交给浏览器 hit-test
  //（天然含 zoom），直接从 target 读 data-idx——组件内不再有任何事件坐标换算。
  // 浮层在滚动容器内定位：可视 x = 图形 x - scrollLeft；近右缘翻向左侧
  const idxFromEvent = (e: React.PointerEvent<SVGSVGElement>): number => {
    const hit = (e.target as Element | null)?.closest?.("[data-idx]") as SVGElement | null;
    if (!hit) return -1;
    const i = Number(hit.getAttribute("data-idx"));
    return i >= 0 && i < n ? i : -1;
  };
  const pick = (e: React.PointerEvent<SVGSVGElement>) => {
    const i = idxFromEvent(e);
    if (i < 0) return;
    const el = wrapRef.current;
    if (!el) return;
    const vw = el.clientWidth;
    const visX = x(i) - el.scrollLeft;
    // 浮层宽度 auto（min 200 / max 260），右缘防裁按 262 估算
    let tl = visX + 12;
    if (tl + 262 > vw) tl = visX - 262 - 12;
    setTipLeft(Math.min(Math.max(4, tl), Math.max(4, vw - 266)));
    // 气泡垂直翻转按「选中点」位置：点在上半区→气泡沉底、下半区→贴顶
    // （原按触点 clientY 判断，同样依赖视觉坐标换算，一并改掉——且手指
    // 挡不住气泡的诉求本质是避开高亮点，按选中点翻更贴切）
    setTipBelow(y(pts[i].y) < H / 2);
    hoverRef.current = i;
    setHover(i);
  };

  const hp = hover !== null ? pts[hover] : null;

  return (
    <div className="rec_card">
      <div className="rec_head">
        <span className="rec_name">
          {tr("{level}{metric}：", { level: levelName, metric: chart.metricName })}
        </span>
        <Link className="rec_val" href={`/video/${last.v}`} target="_blank" prefetch={false} title={tr("点击查看该录像（新标签页）")}>
          {fmtVal(chart.metric, last.y)}
        </Link>
        <span className="rec_meta">　</span>
        {/* 人名+军衔完全复刻首页（AvatarCell 名字链接+性别图标 + TitleBadge 徽章；14px 标准尺寸） */}
        <AvatarCell id={last.u} name={last.n} englishName={last.en} sex={last.s} link className="rec_user" gender="small" />
        <TitleBadge title={last.t.m} classic={last.t.c} link />
        <span className="rec_meta">
          　{tr("创造于")} {fmtDate(last.x)}{tr("（距今")} <span suppressHydrationWarning>{daysAgo(last.x)}</span> {tr("天）")}
        </span>
      </div>
      <div
        className="rec_chart"
        ref={wrapRef}
        onScroll={() => {
          hoverRef.current = null;
          downPrevRef.current = null;
          setHover(null);
        }}
      >
        <svg
          width={W}
          height={H}
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={tr("{level}{metric}纪录演变", { level: levelName, metric: chart.metricName })}
          style={{
            touchAction: "pan-y",
            // 刷新闪横滚条修复（张老师 2026-11-10 报）：非滚动模式（≤600 点）SVG 宽度
            // 直接 100% 跟随容器、maxWidth 钉住坐标系宽——首帧到校准全程贴合容器，
            // 不再有「固定 600 > 容器 ~560 → 出滚动条 → 校准后消失」的闪现窗口；
            // 滚动模式（>600 点）保持 width=W 像素值不变
            ...(scrollMode ? {} : { width: "100%", maxWidth: W }),
            // 十四轮：hover 点有对应录像时显示可点击手势（光标语义跟随选中点，非全局可点）
            cursor: hp && hp.v > 0 ? "pointer" : "default",
          }}
          onPointerMove={pick}
          onPointerDown={(e) => {
            // 记录按下命中的点：十四轮要求「按下与松开同一点」才算点击，拖拽扫过不误开录像；
            // 同时快照「按下前选中的点」供十六轮触摸二次点按判定
            downIdxRef.current = idxFromEvent(e);
            downPrevRef.current = hoverRef.current;
            pick(e);
          }}
          onPointerUp={(e) => {
            const di = downIdxRef.current;
            downIdxRef.current = null;
            // 十四/十五轮（张老师需求）：鼠标点击当前 hover 点→**新标签页**打开对应录像
            // （与全站录像链接 target=_blank 口径一致）；
            // 十六轮（2026-11-07 张老师定）：触摸端二次点按同一数据点→同样新标签打开——
            // 手机端没有 hover 层，第一次点按仅选中（移动高亮+出气泡），再点同一个点
            // 才跳转；判定用「按下前选中的点」（downPrevRef）而非「本次选中」，否则
            // 第一次 tap 就会跳。滚动会先清选中（onScroll），滚动后的首次 tap 恒只选中；
            // v=0（总计快照点等）无录像不跳
            if (e.pointerType !== "mouse") {
              if (e.pointerType === "touch" && di !== null && downPrevRef.current === di) {
                const tp = pts[di];
                if (tp.v > 0) window.open(`/video/${tp.v}`, "_blank", "noopener");
              }
              return;
            }
            const i = idxFromEvent(e);
            if (di === null || di !== i || i < 0) return;
            const p = pts[i];
            if (p.v > 0) window.open(`/video/${p.v}`, "_blank", "noopener");
          }}
          // 触摸松手时浏览器会补发 pointerleave（触摸指针随 up 隐式释放），
          // 直接清掉会让「点一下」的气泡闪现即逝、看起来像根本没出现——
          // 触摸交互的选中保持到滚动/切换级别才清；鼠标 hover 仍随移出消失
          onPointerLeave={(e) => {
            if (e.pointerType !== "touch") {
              hoverRef.current = null;
              setHover(null);
            }
          }}
        >
          {[0, 0.25, 0.5, 0.75, 1].map((r) => {
            const gy = PAD_T + r * (H - PAD_T - PAD_B);
            // 网格线标签取「该位置对应的值」：屏幕 y 线性映射变换值，反解回原值标注
            const gv = invertY(chart.metric, tmax - r * tspan);
            return (
              <g key={r}>
                <line
                  x1={PAD_X}
                  x2={W - PAD_X}
                  y1={gy}
                  y2={gy}
                  stroke="#49483e"
                  strokeOpacity={r === 1 ? 0.9 : 0.5}
                  strokeDasharray={r === 1 ? "0" : "3 4"}
                />
                <text x={W - PAD_X} y={gy - 3} fontSize="9" fill="#75715e" textAnchor="end">
                  {fmtAxis(chart.metric, gv)}
                </text>
              </g>
            );
          })}
          <path
            d={`${line} L${x(n - 1)},${H - PAD_B} L${x(0)},${H - PAD_B} Z`}
            fill={color}
            fillOpacity="0.13"
          />
          <path d={line} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" />
          {hp && (
            <g pointerEvents="none">
              <line
                x1={x(hover!)}
                x2={x(hover!)}
                y1={PAD_T - 6}
                y2={H - PAD_B}
                stroke="#eeeeee"
                strokeOpacity="0.35"
              />
              <circle
                cx={x(hover!)}
                cy={y(hp.y)}
                r="3.5"
                fill={color}
                stroke="#272822"
                strokeWidth="1.5"
              />
            </g>
          )}
          {pts.map((p, i) => {
            const isLast = i === n - 1;
            if (!isLast && !(i % labelStep === 0 && i !== n - 2)) return null;
            // 十一轮（2026-11-05 张老师反馈）：最右侧只放最新纪录日期——末标签右对齐
            // 锚在右缘（"26-11-05" 约 50px 宽），倒数第二个刻度标签居中锚若伸进它的
            // 区间就叠字（时间/STNB 图实测复现）；按像素距离让位，一律给末标签腾空
            if (!isLast && x(i) + 26 > W - PAD_X - 56) return null;
            return (
              <text
                key={i}
                x={x(i)}
                y={H - 7}
                fontSize="10"
                fill="#75715e"
                textAnchor={isLast ? "end" : i === 0 ? "start" : "middle"}
              >
                {fmtDate(p.x).slice(2)}
              </text>
            );
          })}
          {/* 命中竖条层（十三轮）：必须最后渲染（最顶层）才能截住所有 pointer 事件；
              fill=transparent 在默认 pointer-events:visiblePainted 下可命中。
              事件 target 恒为竖条，pick 从 data-idx 读点索引 */}
          {pts.map((_, i) => (
            <rect
              key={`hit${i}`}
              data-idx={i}
              x={x(i) - colw / 2}
              y={0}
              width={colw}
              height={H}
              fill="transparent"
            />
          ))}
        </svg>
        {hp && (
          <div
            className="rec_tip"
            style={{
              left: tipLeft,
              top: tipBelow ? "auto" : 6,
              bottom: tipBelow ? 6 : undefined,
            }}
          >
            <div className="d">
              {fmtDate(hp.x)}{tr("（距今")} <span suppressHydrationWarning>{daysAgo(hp.x)}</span> {tr("天）")}
            </div>
            <div className="row">
              <span>{tr("纪录值")}</span>
              <b>{fmtVal(chart.metric, hp.y)}</b>
            </div>
            <div className="row">
              <span>{tr("创造者")}</span>
              {/* 强制同行：人名+性别+军衔不换行（三轮张老师要求） */}
              <span className="who">
                <AvatarCell id={hp.u} name={hp.n} englishName={hp.en} sex={hp.s} link gender="small" />
                <TitleBadge title={hp.t.m} classic={hp.t.c} />
              </span>
            </div>
            <div className="row">
              <span>{tr("保持时长")}</span>
              <b className="hold">
                {hover === n - 1 ? tr("至今") : translateNumbered(locale, holdText(hp.x, pts[hover! + 1].x))}
              </b>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** 「纪录」大板块：news_head（h1 + 级别筛选器）+ 当前级别三图（复刻首页新闻板块标题行） */
/** 左栏三板块数据：一个指标板块 = 一个图卡 × 四级别筛选 */
export interface MetricSectionData {
  metric: "time" | "3bvs" | "stnb";
  metricName: string;
  /** 四级别各自的点集（levelName 用于筛选器标签） */
  levels: { level: "total" | "beg" | "int" | "exp"; levelName: string; points: CurvePoint[] }[];
}

const LEVEL_ORDER: MetricSectionData["levels"][number]["level"][] = ["total", "beg", "int", "exp"];

/** 单板块：h2 标题 + 级别筛选器 + 当前级别的图表卡（2026-10-28 四轮张老师定：
 *  左栏拆三板块「Time纪录/3BV/s纪录/STNB纪录」，各自带「总计/初级/中级/高级」筛选。
 *  十轮（同日）：标题行改首页新闻板块同款 .news_head——张老师明确要求参考首页新闻
 *  版式且保证标题与筛选器同行。.news_head 是全站组件级 flex wrap 样式，不受
 *  ≤768 通用 .page_head column 堆叠规则影响，两端天然同行（放不下才 wrap 兜底）；
 *  之前为 page_head 打的桌面/移动两个断点补丁全部退掉 */
function MetricSection({
  section,
  siteWalls,
  ranges,
}: {
  section: MetricSectionData;
  /** 全站 BV 纪录墙整包（级别 → 格子数组；lib/site-bv-best.ts 落盘表读出，
   *  格子内三指标各自带最优——本板块按自身 metric 取值） */
  siteWalls?: Partial<Record<WallLevel, SiteBvCellDTO[]>>;
  /** 级别 3BV 区间（level_3bv_range，与个人主页收集墙同源；缺行时墙退回已达成并集） */
  ranges?: Partial<Record<VideoLevel, { min: number; max: number }>>;
}) {
  const tr = useTR();
  const [level, setLevel] = useState<MetricSectionData["levels"][number]["level"]>("total");
  const byLevel = new Map(section.levels.map((l) => [l.level, l]));
  const cur = byLevel.get(level) ?? section.levels.find((l) => l.points.length > 0) ?? section.levels[0];

  return (
    <div className="box records_box">
      <div className="news_head">
        <h1 className={"records_sec_title" + (section.metric === "time" ? " gold" : "")}>{section.metricName}</h1>
        <div className="news_tabs ranking_tabs" aria-label={tr("{metric}级别筛选", { metric: section.metricName })}>
          {LEVEL_ORDER.map((lv) => {
            const l = byLevel.get(lv);
            if (!l) return null;
            return lv === level ? (
              <span key={lv} className="current">
                {l.levelName}
              </span>
            ) : (
              <a
                key={lv}
                href="#"
                onClick={(e) => {
                  e.preventDefault();
                  setLevel(lv);
                }}
              >
                {l.levelName}
              </a>
            );
          })}
        </div>
      </div>
      <div className="rec_group">
        <ChartCard
          key={`${section.metric}-${level}`}
          chart={{ metric: section.metric, metricName: section.metricName, points: cur?.points ?? [] }}
          levelName={cur?.levelName ?? ""}
          color={LEVEL_COLORS[level]}
        />
        {/* 全站 BV 纪录墙（2026-12-15 张老师需求）：级别选中初中高级时图表下方出现，
            与个人主页纪录板块同版式，聚合的是全站各 BV 最快纪录——格子数据按级别取，
            取值按本板块的指标（time/3bvs/stnb 各自的全站最优） */}
        {level !== "total" && siteWalls && (siteWalls[level]?.length ?? 0) > 0 && (
          <SiteBvWall
            key={`swall-${section.metric}-${level}`}
            level={level}
            metric={section.metric}
            cells={siteWalls[level] ?? []}
            range={ranges?.[level]}
          />
        )}
      </div>
    </div>
  );
}

// ==================== 全站 BV 纪录墙（2026-12-15 张老师需求，/records 左栏） ====================
//
// 与个人主页纪录板块的 BV 纪录墙（UserRecordsSection RecordBvWall）同版式：
// 一行 10 格十位分段、格内两行（BV 值 + 当前指标纪录值，评级四档着色）、
// 朝上气泡、点击新标签页开录像页；差异是聚合口径——每个 (级别, 3BV) 格子
// 是**全站**该指标的最快纪录（时间最快 / 3BV/s·STNB 最高，lib/site-bv-best.ts 落盘表）。
// 气泡三行（张老师定稿）：
//   ① 3BV=XX 与出现概率（bbvProbabilityPercent，与收集墙/个人墙同源）；
//   ② 「姓名 性别 军衔：成绩 评级：SSS」——保持者姓名+性别+军衔徽章（快照制口径，
//      服务端 dualTitles 批量换算好传入）；
//   ③ 深灰小字「点击查看录像」。
// CSS 复用个人主页 rw_* 全套（globals.css 选择器已扩展 :is(#user_records, .records_box)）。

/** 保持者 DTO（服务端把双体系称号对批量换算好再下发） */
export interface SiteBvHolderDTO {
  uid: number;
  name: string;
  /** 英文名（hover 气泡用） */
  en: string;
  /** 0=女 1=男（AvatarCell/GenderMark 同口径） */
  s: number;
  /** 双体系称号对（快照制：该格纪录盘上传/过审时刻的军衔） */
  t: TitlePair;
}

/** 全站 BV 墙单格 DTO：某级别某 3BV 的三指标全站最优 */
export interface SiteBvCellDTO {
  bv: number;
  time: number | null;
  timeVid: number;
  timeGrade: string;
  timeH: SiteBvHolderDTO | null;
  bvs: number | null;
  bvsVid: number;
  bvsGrade: string;
  bvsH: SiteBvHolderDTO | null;
  stnb: number | null;
  stnbVid: number;
  stnbGrade: string;
  stnbH: SiteBvHolderDTO | null;
}

/** 墙级别 key（总计无 BV 轴不出墙） */
type WallLevel = "beg" | "int" | "exp";

/** 评级色类（与 UserRecordsSection wallTone 同判据——SS 及以上不含 SS-=标题金、
 *  SSS~S 含 SS-=元帅金、A~B 玫红、C~E 紫、F·? 灯灰。两处各自独立文件无法共用
 *  （循环引用），判据改动必须两边同步） */
function siteWallTone(grade: string): string {
  const g = grade.replace(/[+-]$/, "");
  if ((g === "SS" || g === "SSS") && grade !== "SS-") return "rw_title";
  if (g === "SSS" || g === "SS" || g === "S") return "rw_gold";
  if (g === "A" || g === "B") return "rw_rose";
  if (g === "C" || g === "D" || g === "E") return "rw_violet";
  return "rw_gray"; // F / ?
}

/** 当前指标在格子里的取值 / 纪录盘 / 评级 / 保持者 */
function siteCellMetric(cell: SiteBvCellDTO, metric: "time" | "3bvs" | "stnb") {
  if (metric === "time") return { v: cell.time, vid: cell.timeVid, grade: cell.timeGrade, h: cell.timeH };
  if (metric === "3bvs") return { v: cell.bvs, vid: cell.bvsVid, grade: cell.bvsGrade, h: cell.bvsH };
  return { v: cell.stnb, vid: cell.stnbVid, grade: cell.stnbGrade, h: cell.stnbH };
}

/** 纪录值显示（全站口径同个人墙）：time 走 scoreTime / 3bvs ×1000 三位小数 / stnb 一位小数 */
function fmtSiteMetric(metric: "time" | "3bvs" | "stnb", v: number): string {
  if (metric === "time") return scoreTime(v);
  if (metric === "3bvs") return (v / 1000).toFixed(3);
  return v.toFixed(1);
}

/** 悬停气泡状态：坐标相对墙容器（同个人墙——行首/行尾格子气泡夹回墙内） */
interface SiteWallTip {
  x: number;
  y: number;
  below: boolean;
  bv: number;
  prob: string | null;
  v: number | null;
  grade: string;
  vid: number;
  h: SiteBvHolderDTO | null;
}

function SiteBvWall({
  level,
  metric,
  cells,
  range,
}: {
  level: WallLevel;
  metric: "time" | "3bvs" | "stnb";
  cells: SiteBvCellDTO[];
  range?: { min: number; max: number };
}) {
  const byBv = new Map(cells.map((c) => [c.bv, c]));
  // 全序列（区间缺行兜底：退回已有纪录 BV 的并集，只画有数据的格）
  const dead = new Set(UNREACHABLE_3BV[level as VideoLevel] ?? []);
  let values: number[];
  if (range && range.min <= range.max) {
    values = [];
    for (let b = range.min; b <= range.max; b++) if (!dead.has(b)) values.push(b);
  } else {
    values = cells.map((c) => c.bv);
  }
  const wallRef = useRef<HTMLDivElement | null>(null);
  const [tip, setTip] = useState<SiteWallTip | null>(null);
  const t = useTR();
  const locale = useLocale();

  if (values.length === 0) return null;
  // 十位分段（一行 10 格，个位对齐；末段不足 10 个仍占前几列，格子宽度不变）
  const bands = new Map<number, number[]>();
  for (const b of values) {
    const lo = Math.floor(b / 10) * 10;
    const arr = bands.get(lo);
    if (arr) arr.push(b);
    else bands.set(lo, [b]);
  }

  const showTip = (el: HTMLElement, cell: SiteBvCellDTO) => {
    const wall = wallRef.current;
    if (!wall) return;
    const rec = siteCellMetric(cell, metric);
    const wr = wall.getBoundingClientRect();
    const cr = el.getBoundingClientRect();
    // 气泡按 ~208px 宽估半宽夹紧（文案最长一行 = 保持者名+军衔+成绩+评级）
    const half = 104;
    const cx = cr.left + cr.width / 2 - wr.left;
    const x = Math.min(Math.max(cx, half), Math.max(half, wr.width - half));
    const top = cr.top - wr.top;
    const below = top < 46;
    setTip({
      x,
      y: below ? cr.bottom - wr.top : top,
      below,
      bv: cell.bv,
      prob: bbvProbabilityPercent(level as VideoLevel, cell.bv),
      v: rec.v,
      grade: rec.grade,
      vid: rec.vid,
      h: rec.h,
    });
  };

  return (
    <div
      className="rw_wall"
      ref={wallRef}
      aria-label={t("BV纪录墙")}
      onMouseLeave={() => setTip(null)}
    >
      {[...bands.entries()].map(([lo, bvs]) => (
        <div className="rw_band" key={lo}>
          {bvs.map((bv) => {
            const cell = byBv.get(bv);
            const rec = cell ? siteCellMetric(cell, metric) : null;
            const v = rec?.v ?? null;
            const grade = rec?.grade ?? "";
            const vid = rec?.vid ?? 0;
            const has = v !== null && vid > 0;
            const cls = `rw_sq${v !== null ? ` rw_on ${siteWallTone(grade)}` : " rw_empty"}`;
            // 值槽恒占位：无成绩填 nbsp —— 暗格与有成绩格同高，行高不抖
            const body = (
              <>
                <em className="rw_bv">{bv}</em>
                <b className="rw_val">
                  {v !== null ? fmtSiteMetric(metric, v) : "\u00a0"}
                </b>
              </>
            );
            const enter = (e: React.SyntheticEvent<HTMLElement>) => cell && showTip(e.currentTarget, cell);
            return has ? (
              /* 2026-12-15 张老师需求：点格子跳该 BV 全部录像列表（成绩升序）
                 ——/video 定向视图 level+3bv+order=time，升序是该列默认方向 */
              <Link
                key={bv}
                className={cls}
                href={`/video?level=${level}&3bv=${bv}&order=time&dir=asc`}
                target="_blank"
                rel="noopener"
                prefetch={false}
                onMouseEnter={enter}
                onFocus={enter}
                onBlur={() => setTip(null)}
              >
                {body}
              </Link>
            ) : (
              <span key={bv} className={cls} onMouseEnter={enter}>
                {body}
              </span>
            );
          })}
        </div>
      ))}
      {tip && (
        <i className={`rw_tip${tip.below ? " rw_tip_b" : ""}`} style={{ left: tip.x, top: tip.y }}>
          <b className="rw_tip_bv">
            {/* 第一行「3BV=XX」带等号（2026-12-15 张老师口径，与 /online 练习页墙气泡同款） */}
            3BV={tip.bv}
            {tip.prob != null && <span className="rw_prob">　{t("出现概率：")}{tip.prob}%</span>}
          </b>
          {tip.v !== null ? (
            <>
              <span className="rw_holder">
                {tip.h && (
                  <>
                    <AvatarCell id={tip.h.uid} name={tip.h.name} englishName={tip.h.en} sex={tip.h.s} link gender="small" />
                    <TitleBadge title={tip.h.t.m} classic={tip.h.t.c} link />
                  </>
                )}
                {locale === "en" ? ": " : "："}
                <em>{fmtSiteMetric(metric, tip.v)}</em>
                {metric === "time" && (locale === "en" ? "s" : " 秒")}{locale === "en" ? " " : "　"}{t("评级：")}
                <b className="rw_grade" style={{ color: gradeColor(tip.grade) }}>
                  {tip.grade}
                </b>
              </span>
              {tip.vid > 0 && <span className="rw_hint">{t("点击查看录像")}</span>}
            </>
          ) : (
            <span>{t("暂无成绩")}</span>
          )}
        </i>
      )}
    </div>
  );
}

export function RecordsCurves({
  sections,
  siteWalls,
  ranges,
}: {
  sections: MetricSectionData[];
  /** 全站 BV 纪录墙（级别 → 格子数组，lib/site-bv-best.ts 落盘表读出，bv 升序） */
  siteWalls?: Partial<Record<WallLevel, SiteBvCellDTO[]>>;
  /** 级别 3BV 区间（level_3bv_range，与收集墙同源；缺行时墙退回已达成并集） */
  ranges?: Partial<Record<VideoLevel, { min: number; max: number }>>;
}) {
  return (
    <>
      {sections.map((s) => (
        <MetricSection key={s.metric} section={s} siteWalls={siteWalls} ranges={ranges} />
      ))}
    </>
  );
}
