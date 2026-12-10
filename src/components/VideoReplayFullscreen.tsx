"use client";

/* 全屏回放层 + 页面态回放配件（2026-12-10 拆包懒件）：
   ReplayFullscreen＝全屏回放/试玩层；BoardExtras＝页面态棋盘配件
   （数据统计面板/轨迹层/控制条/小鼠标，回放中才挂）。
   由 VideoReplay.tsx next/dynamic 按需引入，不进录像详情页首屏 chunk；
   类型/Context/音效出口取自 replay-shared，引擎取自 replay-engine。 */

import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useT } from "./LocaleProvider";
import { Board } from "./Board";
import { VideoAnalysisRadar } from "./VideoAnalysis";
import { isReplayMouseLive, ReplayMouseIndicator } from "./ReplayMouse";
import { gradeColor, radarOverall as overallGrade, radarPointsFrom } from "@/lib/videoscore";
import type { MetricKey, VideoAnalysisPoint } from "@/lib/videoscore";
import { statsRows } from "@/lib/replay-core";
import { LEVEL_NAMES, MIN_3BV_FOR_3BVS, type VideoLevel } from "@/lib/config";
import {
  playSnd,
  replaySndOn,
  sndHidden,
  writeSndPref,
  ReplayCtx,
  ReplayStatsCtx,
  useReplayStats,
  type Engine,
  type FaceKind,
  type ReplayData,
  type ReplayStats,
  type Status,
} from "./replay-shared";
import {
  boardVecUse,
  isSentinelPx,
  runPlayGame,
  runReplay,
  CELL_VEC_MAP,
  VEC_SYM_CHAR,
  type PlayResult,
} from "./replay-engine";

/* 笑脸→FlopSprites symbol 映射（原 VideoReplay.tsx 392 行段，随全屏层搬迁） */
const FACE_MAP: Record<FaceKind | "press", string> = {
  smile: "face-normal",
  ooh: "face-press-cell",
  dead: "face-lose",
  win: "face-win",
  press: "face-press-normal",
};

/** 数据统计面板内容（十期拆出）：行集/口径/气泡＝共享件 statsRows（2026-11-08
 *  统一，与练习页 statsReport 同源，口径永不分叉）。页面模式与全屏层共用。 */
function ReplayStatsTable({ level, s }: { level: VideoLevel; s: ReplayStats }) {
  const tStat = useT();
  /* 难度档：录像页只会出现标准级别（beg/int/exp），ln 直取 1/2/3；
     练习页自定义盘在 core 侧按雷密度折算后传入同一共享件 */
  const ln = level === "beg" ? 1 : level === "int" ? 2 : 3;
  const rows = statsRows({
    /* 毫秒域直供（2026-11-14 367056 案）：百分秒 round 丢 5ms（782csec→7.820
       vs 标题 7.815）——引擎 ms 时钟终点校正后，面板 t 改 ms/1000 */
    t: s.ms / 1000,
    board3bv: s.board3bv,
    solvedBv: s.solvedBv,
    solvedOps: s.solvedOps,
    totalOps: s.totalOps,
    solvedIsls: s.solvedIsls,
    totalIsls: s.totalIsls,
    clLeft: s.clLeft,
    clRight: s.clRight,
    clDouble: s.clDouble,
    ce: s.ce,
    pathPx: s.path,
    crossings: s.cp,
    flags: s.flags,
    ln,
    minClicks: s.minClicks,
  });
  return (
    <>
      <div className="gr_title">{tStat("数据统计")}</div>
      <table>
        <tbody>
          {rows.map((r) => (
            <tr key={r[0]}>
              <td className="gt">{r[0]}</td>
              <td className="gv">
                {r[1]}
                <span className="tip">{tStat(r[2])}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

/** 页面态数据面板（九期；十期 portal 化）：挂 body 直下（.video_cell 的 legacy
 *  overflow:hidden 会把盒内绝对定位子元素整块裁掉——面板伸到盒外必被裁，
 *  实测 elementFromPoint 落在 BODY 上，与 #gr_modal 挂 body 的既有教训同源）。
 *  JS 定位：锚 .play_board 左缘外 14px、top 与棋盘顶对齐；
 *  宽高自适应（练习页 syncReportZoom 同思路）inline zoom 封顶，下限 0.3。
 *  2026-10-28 张老师需求：移动端横屏左侧空间不足时面板改锚棋盘【右侧】
 *  （左侧硬塞小字号不可读、真机定位漂移时还会盖住棋盘）；右侧也放不下才隐藏 */
function ReplayStatsPanel({ level, s }: { level: VideoLevel; s: ReplayStats }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let raf = 0;
    const fit = () => {
      raf = 0;
      const wrap = document.querySelector<HTMLElement>("#video_view .play_board");
      if (!wrap) return;
      const wr = wrap.getBoundingClientRect();
      el.style.zoom = "1";
      el.style.display = "";
      const pr = el.getBoundingClientRect();
      if (pr.width < 1 || pr.height < 1) return;
      /* 定位：面板贴棋盘左缘 −14px（左锚）或棋盘右缘 +14px（右锚）、顶边对齐棋盘顶。
         absolute（2026-10-17 定：随页滚动、与棋盘保持位置关系，不用 fixed）→
         文档坐标 = 视口坐标 + scrollX/Y。
         zoom 语义：CSS left/top 会随 zoom 同步缩放 → 换算成 CSS 值要除回 z；
         宽度在 CSS 域是自然宽 pr.width（不随 left 换算走）——
         即左锚 CSS left = (wr.left − gap)/z − pr.width（首版把自然宽也除了 z，
         z<1 时面板向左飞出屏，1920 因 z=1 蒙混过关） */
      const hostRect = wrap.closest(".playable")?.getBoundingClientRect();
      const hostH = hostRect ? hostRect.height : wr.height;
      const gap = 14;
      const zH = hostH > 1 ? hostH / pr.height : 1;
      /* 十九期张老师定：页面态（未全屏）面板放大 1.25 倍——先按既有约束取 fit
         （宽不重叠棋盘、高不高于「棋盘+控制条」整块），再整体 ×1.25；
         放大后横向仍不得与棋盘重叠，纵向允许向棋盘下方延伸（面板不是棋盘的一部分）。 */
      const zCap = Math.min(1, zH) * 1.25;
      /* 侧别判定（2026-10-28 张老师需求）：移动端横屏（coarse+landscape）一律右锚
         ——左侧空间小，硬塞会盖棋盘/字号不可读；其余维持左锚，左侧 <0.5x
         （字号 13px×0.5 不可读的下限，宁缺毋滥）时右侧兜底，两侧都放不下才隐藏 */
      const zW = (wr.left - gap - 12) / pr.width;
      const zR = (window.innerWidth - wr.right - gap - 12) / pr.width;
      const coarseLandscape = window.matchMedia(
        "(pointer: coarse) and (orientation: landscape)"
      ).matches;
      const useRight = coarseLandscape ? zR >= 0.5 : zW < 0.5 && zR >= 0.5;
      let z: number;
      let docLeft: number; // 面板视觉左缘（文档坐标）→ CSS left = docLeft / z
      if (useRight) {
        z = Math.max(0.3, Math.min(zR, zCap));
        docLeft = wr.right + window.scrollX + gap;
      } else {
        if (zW < 0.5) {
          el.style.display = "none";
          return;
        }
        z = Math.max(0.3, Math.min(zW, zCap));
        /* 视觉宽 = pr.width × z（不随 left 换算走）——左锚视觉左缘 =
           棋盘左缘 − gap − 面板视觉宽（首版把自然宽也除了 z，
           z<1 时面板向左飞出屏，1920 因 z=1 蒙混过关） */
        docLeft = wr.left + window.scrollX - gap - pr.width * z;
      }
      el.style.zoom = String(z);
      el.style.left = docLeft / z + "px";
      el.style.top = (wr.top + window.scrollY) / z + "px";
    };
    /* 定位失效兜底（2026-10-28）：此前只挂 window resize——真机上棋盘/其上方
       内容（封面图、标题区）异步就绪会改变棋盘文档位置，回放中统计值变化也
       会改面板自然宽，均不触发 resize → 面板按过期坐标漂移、盖住棋盘。
       rAF 合帧后统一重算。 */
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(fit);
    };
    fit();
    window.addEventListener("resize", schedule);
    const ro = new ResizeObserver(schedule);
    ro.observe(el);
    const stage = document.querySelector("#video_view");
    if (stage) ro.observe(stage);
    return () => {
      window.removeEventListener("resize", schedule);
      ro.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);
  if (typeof document === "undefined") return null;
  return createPortal(
    <div className="replay_panel" ref={ref}>
      <ReplayStatsTable level={level} s={s} />
    </div>,
    document.body
  );
}

/** 鼠标轨迹覆盖层（2026-11-05 张老师需求）：回放时在游戏地图上蒙 25% 黑遮罩，
 *  亮灰画出鼠标已走过的轨迹，三色圆点标注点击位置——青=左键单击、绿=右键单击、
 *  玫红=双击（双键/Shift/中键 chord，与统计口径的 Double 同义；chord 位置只标
 *  玫红不再叠青点）。数据全部来自解析事件流（16px/格 坐标域＝svg viewBox 域），
 *  随回放时钟只增不减；seek 回退同步收缩（前缀截取按 csec 二分）。
 *  宿主须是 position:relative 的棋盘容器（页面态 .play_board / 全屏 .vprfs_board_wrap）：
 *  覆盖层 absolute 定位，量取 table 相对宿主偏移并除以全链 zoom 折回布局域
 *  （与回放引擎光标 measureOff 同手法，zoom 挂宿主/祖先两种形态都成立），
 *  事件像素坐标在 svg 内 1:1 直用，宿主 zoom 整体等比缩放。 */
function TrajLayer({
  boardDomId,
  csec,
  data,
}: {
  /** Board 渲染的 DOM id（board_{id} / fs_board_{id}），据此定位 table 量偏移 */
  boardDomId: string;
  /** 回放时钟（百分秒）：统计 100ms 节流粒度足够——轨迹只增长不追帧 */
  csec: number;
  data: ReplayData;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [off, setOff] = useState({ x: 0, y: 0 });
  const measure = useCallback(() => {
    const host = hostRef.current;
    const op = (host?.offsetParent as HTMLElement | null) ?? null;
    const table = document.getElementById(boardDomId)?.querySelector("table");
    if (!host || !op || !table) return;
    const tr = table.getBoundingClientRect();
    const or = op.getBoundingClientRect();
    /* 全链 zoom＝table 视觉宽 / 布局宽（td 布局宽恒 16px 同源，2026-11-05 教训：
       人工算 zoom×pageZoom 有浏览器差异，用实测宽反推） */
    const z = table.offsetWidth > 0 ? tr.width / table.offsetWidth : 1;
    if (!(z > 0)) return;
    const x = (tr.left - or.left) / z;
    const y = (tr.top - or.top) / z;
    setOff((o) => (Math.abs(o.x - x) < 0.5 && Math.abs(o.y - y) < 0.5 ? o : { x, y }));
  }, [boardDomId]);
  /* 量取时机：挂载（rAF）+ 布局收敛兜底（350/900ms，横竖屏/页级 zoom 档位
     异步收敛的实测窗口）+ resize；csec 变化不影响布局不重测 */
  useEffect(() => {
    measure();
    const raf = requestAnimationFrame(measure);
    const t1 = window.setTimeout(measure, 350);
    const t2 = window.setTimeout(measure, 900);
    window.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.removeEventListener("resize", measure);
    };
  }, [measure]);
  /* 事件一次性分类（per data）：轨迹折线点（mv 微动 <3px 折叠，点击事件恒保留）
     + 三类点击位置。按键态机与引擎 buildStats 口径严格一致（2026-11-05 修正：
     引擎 case "mr" 无条件计双击——转码文件存在无 mc 配对的 mr，mp 守卫会漏标）：
     lc 按下→lr 松开＝左键单击（点标松开位——开格/光标都在松开坐标，flop 同款，
     2026-11-07 张老师定；按下位失真不取）；rc 在 lp 按住时＝chord 预备不标右、
     否则右键单击（插旗在按下即刻生效，点标按下位＝生效位）；lr 时右/Shift 按住、
     rr 时左键按住、mr 松开＝chord 双击（chord 生效在松开，点标松开位）。 */
  const { path, lefts, rights, doubles } = useMemo(() => {
    const path: { t: number; x: number; y: number }[] = [];
    const lefts: { t: number; x: number; y: number }[] = [];
    const rights: { t: number; x: number; y: number }[] = [];
    const doubles: { t: number; x: number; y: number }[] = [];
    let lp = false,
      rp = false,
      sv = false,
      mp = false;
    let lx = NaN,
      ly = NaN;
    for (const e of data.evs) {
      // 哨兵事件：轨迹与点击标记透明（355571），键态照常推进（对齐引擎/ms-toollib 口径）
      const sent = isSentinelPx(e.px, e.py, data.w, data.h);
      const click = e.ev !== "mv";
      if (sent) {
        // 不进 path、不更新轨迹锚点
      } else if (click || !(Math.abs(e.px - lx) < 3 && Math.abs(e.py - ly) < 3)) {
        path.push({ t: e.csec, x: e.px, y: e.py });
        lx = e.px;
        ly = e.py;
      }
      switch (e.ev) {
        case "lc":
          lp = true;
          break;
        case "lr":
          if (!sent) {
            if (rp || sv) doubles.push({ t: e.csec, x: e.px, y: e.py });
            else lefts.push({ t: e.csec, x: e.px, y: e.py });
          }
          lp = false;
          sv = false;
          break;
        case "rc":
          rp = true;
          if (!sent && !lp) rights.push({ t: e.csec, x: e.px, y: e.py }); // lp 按住＝chord 预备（引擎不计数）
          break;
        case "rr":
          if (!sent && lp) doubles.push({ t: e.csec, x: e.px, y: e.py });
          rp = false;
          break;
        case "mc":
          mp = true;
          break;
        case "mr":
          mp = false;
          if (!sent) doubles.push({ t: e.csec, x: e.px, y: e.py }); // 引擎口径：mr 无条件计双击
          break;
        case "sc":
          sv = true;
          break;
      }
    }
    return { path, lefts, rights, doubles };
  }, [data]);
  /* 前缀截取：path 按 csec 有序，二分找当前时钟前的点数 */
  const upto = useMemo(() => {
    let lo = 0,
      hi = path.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (path[mid].t <= csec + 0.01) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }, [path, csec]);
  const ptsStr = useMemo(() => {
    let s = "";
    for (let i = 0; i < upto; i++) s += (i ? " " : "") + path[i].x + "," + path[i].y;
    return s;
  }, [path, upto]);
  const W = data.w * 16;
  const H = data.h * 16;
  const dots = (arr: { t: number; x: number; y: number }[], fill: string) =>
    arr.map((p, i) =>
      p.t <= csec + 0.01 ? (
        <circle key={i} cx={p.x} cy={p.y} r={2.8} fill={fill} stroke="rgba(0,0,0,.5)" strokeWidth={0.7} />
      ) : null
    );
  return (
    <div ref={hostRef} className="traj_layer" style={{ left: off.x, top: off.y }} aria-hidden="true">
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`}>
        {/* 25% 黑遮罩：只蒙地图本体 */}
        <rect width={W} height={H} fill="rgba(0,0,0,.25)" />
        {/* 亮灰轨迹（与回放光标同色系 #D6D6CE） */}
        {upto > 1 && (
          <polyline
            points={ptsStr}
            fill="none"
            stroke="#D6D6CE"
            strokeOpacity={0.9}
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
        {/* 三色点击点：绿=左键单击 玫红=右键单击 青=双击 */}
        {dots(lefts, "#3BD55F")}
        {dots(rights, "#F2568F")}
        {dots(doubles, "#2BD9E0")}
      </svg>
    </div>
  );
}

/** 控制条（九期；十期改版）：暂停/播放 + 全屏按钮 + 可拖拽进度条，
 *  拖拽：按住即暂停（记住原播放态），拖动中按帧 seek 实时预览，松手定位——
 *  拖前在播则松手续播；点轨道任意位置＝单次跳转（同语义）。
 *  当前时间＝站绿 #a6e22e（十期张老师定）；总时间已去（标题上有）。
 *  倍速钮（2026-11-05 张老师需求）：播放钮右侧，向上弹出速度滑条（复刻 flop），默认永远 1x。 */
/** 速度档位（2026-11-05 复刻 flop 控制条 SPEED_ARRAY，1:1 共 41 档）：
 *  0.01 + 0.05–0.95（步进 0.05）+ 1–1.9（步进 0.1）+ 2–10（步进 1）+ 15 + 20 */
const SPEED_GEARS = [
  0.01, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6,
  0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6,
  1.7, 1.8, 1.9, 2, 3, 4, 5, 6, 7, 8, 9, 10, 15, 20,
];
/** 速度文案（flop 同款）：toFixed(2) 截 4 字符——0.01x / 1.00x / 20.0x */
const fmtSpeed = (v: number) => `${v.toFixed(2).slice(0, 4)}x`;
function ReplayBar({
  status,
  stats,
  onToggle,
  onPause,
  onSeek,
  onResume,
  onFullscreen,
  fsActive = false,
  speed = 1,
  onSpeed,
  snd,
  onSndToggle,
}: {
  status: Status;
  stats: ReplayStats;
  onToggle: () => void;
  onPause: () => void;
  onSeek: (csec: number) => void;
  onResume: () => void;
  /** 全屏按钮回调（页面态＝进全屏；全屏层内＝退出全屏继续播放） */
  onFullscreen?: () => void;
  /** 全屏态：按钮高亮、title 变「退出全屏」 */
  fsActive?: boolean;
  /** 播放倍速与切换回调（2026-11-05 张老师需求）；onSpeed 缺省＝不渲染倍速钮 */
  speed?: number;
  onSpeed?: (v: number) => void;
  /** 声音开关（2026-11-10 张老师需求）：全屏按钮左侧，默认开；standalone
   *  （后台审核）无 Provider 时走 props——缺省读 ReplayCtx */
  snd?: boolean;
  onSndToggle?: () => void;
}) {
  const t = useT();
  const trackRef = useRef<HTMLDivElement>(null);
  /* 倍速菜单开合：点钮切换，点外部（pointerdown 捕获早于 click）或选中后关闭 */
  const [speedOpen, setSpeedOpen] = useState(false);
  const speedWrapRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!speedOpen) return;
    const close = (e: PointerEvent) => {
      if (!speedWrapRef.current?.contains(e.target as Node)) setSpeedOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [speedOpen]);
  const dragRef = useRef({ active: false, wasPlaying: false, raf: 0, lastCsec: 0 });
  /* 轨迹钮（2026-11-05 张老师需求）：全屏按钮左侧；开关在 Provider（页面态与
     全屏层共用同一状态），standalone（后台审核）无 Provider 不渲染 */
  const trajCtx = useContext(ReplayCtx);
  /* 声音开关（2026-11-10 张老师需求）：全屏按钮左侧；Provider 模式状态存
     ReplayCtx（页面态与全屏层共用一份），standalone（后台审核）走 props；
     开＝亮灰（.rb_btn 默认钮色）、关＝暗灰（.snd_off） */
  const sndVal = snd !== undefined ? snd : trajCtx?.snd;
  const sndToggleFn = onSndToggle ?? trajCtx?.toggleSnd;
  const total = stats.totalCsec;
  const pct = total > 0 ? Math.max(0, Math.min(1, stats.csec / total)) : 0;
  const posToCsec = (clientX: number) => {
    /* 轨道内衬即 .rb_rail（thumb/fill 都锚在 rail 里）：直接用 rail rect 折算，
       100% 时 thumb 中心在 rail 右缘、半宽不出轨道（修尾部溢出） */
    const rail = trackRef.current?.querySelector<HTMLElement>(".rb_rail");
    if (!rail || total <= 0) return 0;
    const r = rail.getBoundingClientRect();
    const ratio = r.width > 0 ? Math.max(0, Math.min(1, (clientX - r.left) / r.width)) : 0;
    return Math.round(ratio * total);
  };
  /* 按帧合并拖动 seek（pointermove 频率高于帧率，逐事件重放会白费） */
  const seekFrame = (clientX: number) => {
    const d = dragRef.current;
    d.lastCsec = posToCsec(clientX);
    if (!d.raf) {
      d.raf = requestAnimationFrame(() => {
        d.raf = 0;
        onSeek(d.lastCsec);
      });
    }
  };
  const cancelFrame = () => {
    const d = dragRef.current;
    if (d.raf) {
      cancelAnimationFrame(d.raf);
      d.raf = 0;
    }
  };
  useEffect(() => cancelFrame, []);
  const playing = status === "playing";
  return (
    <div className="replay_bar" onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        className="rb_btn"
        title={playing ? t("暂停") : t("播放")}
        aria-label={playing ? t("暂停") : t("播放")}
        onClick={(e) => {
          e.stopPropagation(); /* 按钮在 .play_board 内，不冒泡到「点棋盘退出」 */
          onToggle();
        }}
      >
        {playing ? (
          <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
            <rect x="6" y="4" width="4" height="16" rx="1" />
            <rect x="14" y="4" width="4" height="16" rx="1" />
          </svg>
        ) : (
          <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
            <path d="M7 4.8v14.4c0 .9 1 1.45 1.76.96l9.6-7.2a1.14 1.14 0 0 0 0-1.92l-9.6-7.2A1.14 1.14 0 0 0 7 4.8z" />
          </svg>
        )}
      </button>
      {/* 倍速钮（2026-11-05 张老师需求）：播放钮右侧「1x」，点按向上弹出速度滑条
          （复刻 flop 控制条：SPEED_ARRAY 41 档 + 复位钮）；默认永远为 1x，
          选中非默认倍速时按钮高亮 */}
      {onSpeed && (
        <div className="rb_speed" ref={speedWrapRef}>
          <button
            type="button"
            className={"rb_btn" + (speedOpen || speed !== 1 ? " active" : "")}
            title={t("播放速度")}
            aria-label={t("播放速度")}
            onClick={(e) => {
              e.stopPropagation();
              setSpeedOpen((o) => !o);
            }}
          >
            {fmtSpeed(speed)}
          </button>
          {speedOpen && (
            <div className="rs_pop" onClick={(e) => e.stopPropagation()}>
              {/* 左侧深灰标签「播放速度」（2026-11-05 张老师需求） */}
              <span className="rs_label">{t("播放速度")}</span>
              {/* 滑条＝档位索引（flop speedSlider 同款：value=index、max=len-1），
                  拖动即时生效；speed 恒取自档位数组，indexOf 兜底钳 0 */}
              <input
                type="range"
                className="rs_slider"
                min={0}
                max={SPEED_GEARS.length - 1}
                step={1}
                value={Math.max(0, SPEED_GEARS.indexOf(speed))}
                aria-label={t("播放速度")}
                onChange={(e) => onSpeed(SPEED_GEARS[Number(e.target.value)])}
              />
              {/* 复位钮（flop resetSpeed 同款）：显示当前速度，点按回 1x */}
              <button
                type="button"
                className="rs_reset"
                title={t("复位速度")}
                aria-label={t("复位速度")}
                onClick={() => onSpeed(1)}
              >
                {fmtSpeed(speed)}
              </button>
            </div>
          )}
        </div>
      )}
      {trajCtx && (
        <button
          type="button"
          className={"rb_btn" + (trajCtx.traj ? " traj_on" : "")}
          title={trajCtx.traj ? t("关闭鼠标轨迹") : t("显示鼠标轨迹")}
          aria-label={trajCtx.traj ? t("关闭鼠标轨迹") : t("显示鼠标轨迹")}
          onClick={(e) => {
            e.stopPropagation(); /* 同上：不冒泡到棋盘退出 */
            trajCtx.toggleTraj();
          }}
        >
          {/* 从左上到右下的绕圈折线：直线进入→右侧绕圈→甩尾到右下 */}
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 5h8a4.5 4.5 0 1 1 0 9c0 4 3 5 8 5" />
          </svg>
        </button>
      )}
      {/* 声音开关（2026-11-13 张老师定：移动端不渲染——sndHidden 时整体隐藏，
          页面态/全屏层共用此渲染点自动生效） */}
      {!sndHidden && sndVal !== undefined && sndToggleFn && (
        <button
          type="button"
          className={"rb_btn" + (sndVal ? "" : " snd_off")}
          title={sndVal ? t("关闭声音") : t("开启声音")}
          aria-label={sndVal ? t("关闭声音") : t("开启声音")}
          onClick={(e) => {
            e.stopPropagation(); /* 同上：不冒泡到棋盘退出 */
            sndToggleFn();
          }}
        >
          {sndVal ? (
            /* 开：喇叭 + 声波 */
            <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
              <polygon points="11 5 6 9 2 9 2 15 6 15 11 19" fill="currentColor" />
              <path d="M15.5 8.5a5 5 0 0 1 0 7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              <path d="M19 5.8a10 10 0 0 1 0 12.4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          ) : (
            /* 关：喇叭 + 叉 */
            <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
              <polygon points="11 5 6 9 2 9 2 15 6 15 11 19" fill="currentColor" />
              <path d="m16.5 9.5 5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              <path d="m21.5 9.5-5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          )}
        </button>
      )}
      {onFullscreen && (
        <button
          type="button"
          className={"rb_btn" + (fsActive ? " active" : "")}
          title={fsActive ? t("退出全屏") : t("全屏播放")}
          aria-label={fsActive ? t("退出全屏") : t("全屏播放")}
          onClick={(e) => {
            e.stopPropagation(); /* 同上：不冒泡到棋盘退出 */
            onFullscreen();
          }}
        >
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            {fsActive ? (
              /* 退出态：四角向内收（收缩箭头语义） */
              <>
                <path d="M5 8V5h3" />
                <path d="M19 8V5h-3" />
                <path d="M5 16v3h3" />
                <path d="M19 16v3h-3" />
              </>
            ) : (
              <>
                <path d="M8 3H5a2 2 0 0 0-2 2v3" />
                <path d="M16 3h3a2 2 0 0 1 2 2v3" />
                <path d="M8 21H5a2 2 0 0 1-2-2v-3" />
                <path d="M16 21h3a2 2 0 0 0 2-2v-3" />
              </>
            )}
          </svg>
        </button>
      )}
      <span className="rb_time">{(stats.csec / 100).toFixed(2)}</span>
      <div
        className="rb_track"
        ref={trackRef}
        title={t("拖动跳转进度")}
        onPointerDown={(e) => {
          const d = dragRef.current;
          d.active = true;
          d.wasPlaying = status === "playing";
          if (d.wasPlaying) onPause();
          e.currentTarget.setPointerCapture(e.pointerId);
          seekFrame(e.clientX);
        }}
        onPointerMove={(e) => {
          if (dragRef.current.active) seekFrame(e.clientX);
        }}
        onPointerUp={(e) => {
          const d = dragRef.current;
          if (!d.active) return;
          d.active = false;
          cancelFrame();
          const csec = posToCsec(e.clientX);
          onSeek(csec);
          /* 拖到最右＝停在结束那一刻（十三期张老师定）：不 resume——
             resume 在引擎里命中「curCsec≥total → 从头重播」分支，
             语义留给「播放按钮在 ended 态」专属（重播） */
          if (d.wasPlaying && csec < total) onResume();
        }}
        onPointerCancel={() => {
          const d = dragRef.current;
          if (!d.active) return;
          d.active = false;
          cancelFrame();
          /* cancel 时无松手坐标：按最后帧位置判定（d.lastCsec） */
          if (d.wasPlaying && d.lastCsec < total) onResume();
        }}
      >
        {/* thumb 挂 rail 内：left 百分比锚 rail 宽（=轨道宽−左右内衬 10px），
            两端 thumb 半宽 10px 恰好落在轨道边框内——修 100% 时超出容器 */}
        <div className="rb_rail">
          <div className="rb_fill" style={{ width: (pct * 100).toFixed(2) + "%" }} />
          <div className="rb_thumb" style={{ left: (pct * 100).toFixed(2) + "%" }} />
        </div>
      </div>
    </div>
  );
}

/* ---- 全屏回放层（十期张老师需求；十七期改版） ----
   复用在线练习的全屏口径：遮罩点击退出、自适应尺寸尽量吃满屏幕、滚轮调比例
   （上滑放大 0.1x/格、单事件封顶 5 格，练习页 onWheelZoom 同参数）。
   十七期（2026-10-16 张老师定）：界面与在线练习完全一致——银灰外框（.gwrap）+
   凹面计数条（.gbar：LED 雷数 / 笑脸 / LED 计时，CSS 自 #online_play 同名一组
   1:1 移植）；右栏「录像评级」撤除，空间留给游戏界面；点笑脸＝自己玩本局
   （同一盘面，试玩引擎练习页同款交互），试玩中再点＝重开本局。
   笑脸状态与点击相关（练习页口径）：按下 ooh / 松开 smile / 终局 win·dead。
   布局两栏：左＝数据统计、中＝游戏窗（计数条+棋盘+控制条，zoom 挂中栏）。
   ⚠️ FS 层的 Board id 用 fs_{boardId}：与页面 board_{boardId} 不撞 DOM id。 */
const VFS_MIN_ZOOM = 0.5;
const VFS_MAX_ZOOM = 3;
/* 面板缩放下限（十四期口径保留）：面板 1x 字号 13px，随棋盘等比、下限 1.05 */
const PANEL_MIN_Z = 1.05;
const VFS_ZOOM_LS = "video_replay_fs_zoom";
/* 滚轮步进（练习页 WHEEL_* 同款参数） */
const VFS_WHEEL_STEP_PX = 100;
const VFS_WHEEL_STEP_Z = 0.1;
const VFS_WHEEL_MAX_STEPS = 5;
/* 练习页游戏窗的固定布局开销（1x CSS px，fitZoom 高度预算用）：
   gwrap padding 9×2 + border 3×2 = 24；gbar（LED 25 + padding 4×2 + border 2×2 + margin 9）= 46 */
const GWRAP_OVERHEAD_Y = 70;
const GWRAP_OVERHEAD_X = 24;

/* LED 数码管渲染（练习页 led 同款：-99~999 钳制、负数两格+负号） */
function ledRender(uses: NodeListOf<SVGElement> | undefined | null, v: number) {
  if (!uses || uses.length < 3) return;
  v = Math.max(-99, Math.min(999, Math.round(v)));
  const a = Math.abs(v);
  const ds: (string | number)[] =
    v < 0 ? ["minus", ((a / 10) | 0) % 10, a % 10] : [((a / 100) | 0) % 10, ((a / 10) | 0) % 10, a % 10];
  for (let k = 0; k < 3; k++) uses[k].setAttribute("href", "#count-" + ds[k]);
}

/* 2026-10-22 导出：后台审核播放器（AdminVideoPlayer）直接复用本全屏层
 *  （standalone 模式：无页面棋盘，引擎直跑 FS 棋盘）——前台详情页/后台审核
 *  同一套播放器 UI（游戏窗/计数条/控制条/数据统计面板/滚轮缩放）。 */
export function ReplayFullscreen({
  level,
  boardId,
  boardStr,
  minClicks,
  status = "idle",
  replayData = null,
  leftPressed = false,
  rightPressed = false,
  engineFace = "smile",
  radarPoints,
  radarOverall: radarOverallProp,
  radarDists,
  radarPoolDesc,
  radarBppBucketPrefix,
  noflag,
  autoEnterPlay,
  onAutoEnterDone,
  onToggle = () => {},
  onPause = () => {},
  onSeek = () => {},
  onResume = () => {},
  speed = 1,
  onSpeed,
  onExit,
  standalone = false,
  fsData = null,
  header,
}: {
  level: VideoLevel;
  boardId: number;
  boardStr: string;
  /** DOMS 精确最少点击数（2026-12-02 替换 ZiNi）：详情页下发透传至回放/试玩
   *  引擎数据面板；缺省（后台审核播放器等无库值场景）面板显示 "*" */
  minClicks?: number | null;
  /** Provider 的回放状态（standalone 下不传，用内部 fsStatus） */
  status?: Status;
  /** Provider 持有的解析产物（试玩引擎锁定同盘布雷的数据源；鼠标 hover 事件流同源） */
  replayData?: ReplayData | null;
  /** 矢量鼠标的即时按键态（引擎 onButtons 直通，不经统计节流） */
  leftPressed?: boolean;
  rightPressed?: boolean;
  /** 回放引擎的笑脸状态（十七期：按下 ooh / 松开 smile / 终局 win·dead） */
  engineFace?: FaceKind;
  /** 全屏右栏「录像评级」数据（十九期恢复；与详情页右栏同源） */
  radarPoints?: VideoAnalysisPoint[];
  radarOverall?: string;
  /** 组内分位基准（2026-10-31 定稿全轴组内比）——试玩结束「我的评级」同基准打分（二十期） */
  radarDists?: Partial<Record<MetricKey, number[]>>;
  /** 气泡池描述（如「高级NF玩家」，2026-10-31）：「我的评级」气泡同源 */
  radarPoolDesc?: string;
  /** 路线规划桶描述（如「高级小图上的NF玩家」；null=整组回退）——「我的评级」同源 */
  radarBppBucketPrefix?: string | null;
  /** 打法（2026-10-31 起：池描述按 NF/FL 拼词用） */
  noflag?: boolean;
  /** 二十一期一键试玩：挂载即自动「点笑脸」进试玩（等价点全屏后点笑脸） */
  autoEnterPlay?: boolean;
  /** 自动试玩一次性 flag 的回收（触发或层卸载时调用） */
  onAutoEnterDone?: () => void;
  onToggle?: () => void;
  onPause?: () => void;
  onSeek?: (csec: number) => void;
  onResume?: () => void;
  /** 播放倍速与切换回调（2026-11-05 张老师需求）：Provider 链路直通；
   *  standalone（后台审核）不传——用内部自持 fsSpeed 直连 fsEngine */
  speed?: number;
  onSpeed?: (v: number) => void;
  onExit: () => void;
  /** 独立模式（2026-10-22 后台审核播放器）：无页面棋盘可镜像，回放引擎直接
   *  跑在 FS 棋盘上；试玩与右栏评级不开放（审核场景只看）。status/stats/
   *  engineFace 等 props 被内部自持状态取代，仅需传 fsData/onExit。 */
  standalone?: boolean;
  /** standalone 数据源：外部 fetch+parse 的解析产物（就绪即自动开播） */
  fsData?: ReplayData | null;
  /** standalone 顶部信息条（标题/关闭按钮，由调用方组装） */
  header?: ReactNode;
}) {
  const t = useT();
  const [mounted, setMounted] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const zoomRef = useRef<number | null>(null);
  const wheelAcc = useRef(0);
  /* 十八期（游戏窗 ≥ 面板高）：面板自然尺寸测量 + 面板 zoom 记账 + 落盘定时器；
     十九期加宽度（--vprfs-pw 驱动右栏评级 1.5 倍宽） */
  const panelRef = useRef<HTMLDivElement>(null);
  const panelZRef = useRef(PANEL_MIN_Z);
  const panelNatHRef = useRef(0);
  const panelNatWRef = useRef(0);
  const dropTRef = useRef<number | undefined>(undefined);
  /* 十七期：回放/试玩双模式——replay＝引擎镜像 + 事件驱动笑脸/计数条；
     play＝试玩引擎（点笑脸进入），退出回 replay（回放从定格处继续）。
     笑脸显示源：回放态＝engineFace（引擎事件驱动）、试玩态＝本地 face。
     二十一期补丁：一键试玩（autoEnterPlay）时初始即 "play"——挂载帧镜像 rAF
     不启动（否则把页面回放引擎已重演几帧的开格抄进 FS 污染干净盘面），
     FS 棋盘也从空盘渲染（boardStr 是录像终局图，见 Board 处注释） */
  const [mode, setMode] = useState<"replay" | "play">(autoEnterPlay ? "play" : "replay");
  /* 轨迹层开关（2026-11-05 张老师需求）：读 Provider（standalone 无 Provider
     自动隐藏，后台审核不开放该功能） */
  const trajCtx = useContext(ReplayCtx);
  /* standalone 自持状态（2026-10-22 后台审核播放器）----
     页面态的 status/stats/engineFace 来自 Provider props；standalone 下没有
     Provider，本组件自持同构状态机（引擎 onStats/onFace/onEnd 驱动）。
     stats 改读高频 ReplayStatsCtx（2026-11-14 拆 context）：FS 层内部已把
     消费面收进子组件，本层不再因 100ms tick 整树重渲染 */
  const [fsStatus, setFsStatus] = useState<Status>("idle");
  const [fsStats, setFsStats] = useState<ReplayStats | null>(null);
  const ctxStats = useReplayStats();
  const stats = standalone ? fsStats : ctxStats;
  const [fsButtons, setFsButtons] = useState({ left: false, right: false });
  const [fsFace, setFsFace] = useState<FaceKind>("smile");
  /* standalone 播放倍速（2026-11-05 张老师需求）：与 fsEngine setSpeed 直连 */
  const [fsSpeed, setFsSpeed] = useState(1);
  /* standalone 声音开关（2026-11-10 张老师需求）：无 Provider 自持一份，
     初始读模块级 replaySndOn（＝localStorage 持久值，默认开），切换即写
     模块变量+localStorage（跨录像跨会话生效）。
     fullscreen 层只在用户交互后渲染，SSR 水印无差 */
  const [fsSnd, setFsSnd] = useState(replaySndOn);
  const fsToggleSnd = useCallback(() => {
    /* 同 Provider toggleSnd：模块变量 updater 外同步写，防 rAF 抢跑漏声 */
    writeSndPref(!replaySndOn);
    setFsSnd(replaySndOn);
  }, []);
  const fsEngineRef = useRef<Engine | null>(null);
  /* 三模式开关（NF/速旗/连击），行为与练习页快捷钮同口径（练习页快捷钮
     就这三颗——「左键双击」在练习页只是设置浮窗项，试玩底条 2026-11-07
     张老师定不再放独立开关，引擎 leftDbl 能力保留、恒 false）；
     初始值**继承练习页设置**（online_play_settings 的 nf/combo/autoChord——
     张老师定的「试玩模式开关跟随练习页」）；写回**独立键** vprfs_play_modes
     （不动练习页存档——练习页那份数据级别更重，别让试玩的临时偏好污染它）。
     NF 与速旗互斥（练习页 2026-10-16 口径）。
     ⚠️ localStorage 读取放 lazy 初始化器（react-hooks/set-state-in-effect 禁止
     effect 体内同步 setState；SSR 下 localStorage 不存在须 typeof 守卫） */
  const readInitModes = (): { nf: boolean; qf: boolean; combo: boolean; hf: boolean; hd: number } => {
    if (typeof document === "undefined") return { nf: false, qf: false, combo: false, hf: false, hd: 150 };
    const read = (s: { nf?: boolean; combo?: boolean; autoChord?: boolean; holdFlag?: boolean; holdDelay?: number }) => ({
      nf: typeof s.nf === "boolean" ? s.nf : false,
      qf: typeof s.autoChord === "boolean" ? s.autoChord : false,
      combo: typeof s.combo === "boolean" ? s.combo : false,
      hf: typeof s.holdFlag === "boolean" ? s.holdFlag : false,
      hd: typeof s.holdDelay === "number" && Number.isFinite(s.holdDelay) ? Math.max(100, Math.min(400, Math.round(s.holdDelay))) : 150,
    });
    try {
      /* 优先级：试玩自己的存档 > 练习页设置（首次试玩继承）> 全关 */
      const raw = localStorage.getItem("vprfs_play_modes");
      if (raw) return read(JSON.parse(raw));
      const opRaw = localStorage.getItem("online_play_settings");
      if (opRaw) return read(JSON.parse(opRaw));
    } catch {
      /* 隐私模式/脏数据：全关 */
    }
    return { nf: false, qf: false, combo: false, hf: false, hd: 150 };
  };
  const [initModes] = useState(readInitModes);
  const [playNf, setPlayNf] = useState(initModes.nf);
  const [playQuickFlag, setPlayQuickFlag] = useState(initModes.qf);
  const [playCombo, setPlayCombo] = useState(initModes.combo);
  /* 长按标雷（2026-10-29 练习页口径同步）：试玩层无独立 UI 入口，
     跟随练习页设置（继承 initModes 后全程只读镜像进 modesRef） */
  const [playHoldFlag] = useState(initModes.hf);
  const [playHoldDelay] = useState(initModes.hd);
  const savePlayModes = useCallback((nf: boolean, qf: boolean, combo: boolean) => {
    try {
      localStorage.setItem("vprfs_play_modes", JSON.stringify({ nf, qf: qf, combo }));
    } catch {
      /* 隐私模式 */
    }
  }, []);
  /* 开关切换（二十一期）：NF↔速旗互斥；NF 切换即重开本局（练习页口径——NF 下
     已插的旗语义不连续）；速旗/连击只改行为不重开。状态变更即写盘。
     重开通过 startPlayRef 转发（startPlay 在下方声明，引用晚绑定） */
  const startPlayRef = useRef<() => void>(() => {});
  const togglePlayNf = useCallback(() => {
    const nv = !playNf;
    const nq = nv ? false : playQuickFlag; // NF 与速旗互斥
    setPlayNf(nv);
    setPlayQuickFlag(nq);
    savePlayModes(nv, nq, playCombo);
    if (mode === "play") startPlayRef.current(); // NF 切换重开本局
  }, [playNf, playQuickFlag, playCombo, mode, savePlayModes]);
  const togglePlayQuickFlag = useCallback(() => {
    const nv = !playQuickFlag;
    const nn = nv ? false : playNf; // 互斥：开速旗关 NF
    setPlayQuickFlag(nv);
    setPlayNf(nn);
    savePlayModes(nn, nv, playCombo);
  }, [playNf, playQuickFlag, playCombo, savePlayModes]);
  const togglePlayCombo = useCallback(() => {
    const nv = !playCombo;
    setPlayCombo(nv);
    savePlayModes(playNf, playQuickFlag, nv);
  }, [playNf, playQuickFlag, savePlayModes]);
  /* 引擎模式读数（getModes）：ref 镜像最新 state，事件入口现读即时生效
     （渲染期不写 ref——react-hooks/refs 口径，同步收进 effect）。
     leftDbl 恒 false（2026-11-07 张老师定：底条撤「左键双击」开关，
     引擎能力保留） */
  const modesRef = useRef({ nf: false, quickFlag: false, combo: false, leftDbl: false, holdFlag: false, holdDelay: 150 });
  useEffect(() => {
    modesRef.current = { nf: playNf, quickFlag: playQuickFlag, combo: playCombo, leftDbl: false, holdFlag: playHoldFlag, holdDelay: playHoldDelay };
  }, [playNf, playQuickFlag, playCombo, playHoldFlag, playHoldDelay]);
  const getModes = useCallback(() => modesRef.current, []);
  /* NF 被拦反馈：抖 NF 钮（练习页 shakeModeBtn 同款视觉） */
  const nfBtnRef = useRef<HTMLButtonElement | null>(null);
  const onNfBlocked = useCallback(() => {
    const b = nfBtnRef.current;
    if (!b) return;
    b.classList.remove("pg_shake");
    void b.offsetWidth; // 强制 reflow 重放动画
    b.classList.add("pg_shake");
  }, []);
  const [face, setFace] = useState<FaceKind>("smile");
  const playRef = useRef<{ destroy: () => void } | null>(null);
  const faceUseRef = useRef<SVGUseElement | null>(null);
  /* 试玩面板数值：本地 state（Provider stats 是回放时钟，两套不混用） */
  const [playStats, setPlayStats] = useState<ReplayStats | null>(null);
  /* 试玩终局成绩（二十期）：非空＝本局已结束，右栏由「录像评级」切「我的评级」。
     进入试玩 / 重开 / 回到回放一律清空（见 startPlay / enterPlay / exitPlay） */
  const [playResult, setPlayResult] = useState<PlayResult | null>(null);
  /* 试玩数据源快照：enterPlay 事件里从 prop 取（事件回调中读 prop 是新鲜值，
     渲染期不碰 ref——react-hooks/refs 口径） */
  const replayDataRef = useRef<ReplayData | null>(null);
  useEffect(() => {
    replayDataRef.current = replayData;
  }, [replayData]);

  /* 笑脸渲染：use href 切贴图（练习页 setFace 同款；press 为瞬时态不记忆）。
     显示源按模式切换：replay＝engineFace、play＝本地 face */
  const faceShown = standalone ? fsFace : mode === "play" ? face : engineFace;
  useEffect(() => {
    faceUseRef.current?.setAttribute("href", "#" + FACE_MAP[faceShown]);
  }, [faceShown]);

  /* 挂载下一帧再显形（同 #fs_tip 的做法：插入帧先 opacity:0，避免层闪现） */
  useEffect(() => {
    const raf = requestAnimationFrame(() => setMounted(true));
    return () => cancelAnimationFrame(raf);
  }, []);

  /* 卸载兜底（层卸载＝退出全屏：试玩引擎若在跑一并销毁，纯副作用无 setState） */
  useEffect(
    () => () => {
      playRef.current?.destroy();
      playRef.current = null;
      fsEngineRef.current?.stop();
      fsEngineRef.current = null;
    },
    []
  );

  /* ---- standalone 引擎接线（2026-10-22 后台审核播放器）----
     fsData prop 就绪（外部 fetch+parse 完成）即自动开播：引擎直挂 FS 棋盘
     （.vprfs_board_wrap + .gframe tbody），onStats/onFace/onEnd 驱动本组件
     自持状态（fsStats/fsFace/fsStatus → 计数条 LED/控制条/笑脸）。
     rAF 下一帧启动：portal DOM 需先挂载（Board 渲染出 tbody 才能 runReplay）。
     重播（ended 后点播放/笑脸）走 fsEngineRef.restart()。 */
  const startFsEngine = useCallback(
    (d: ReplayData) => {
      const wrap = wrapRef.current?.querySelector<HTMLElement>(".vprfs_board_wrap");
      const tbody = wrapRef.current?.querySelector<HTMLTableSectionElement>(".gframe tbody");
      if (!wrap || !tbody) return;
      const rows = tbody.rows.length;
      const cols = rows ? tbody.rows[0].cells.length : 0;
      if (!rows || !cols) return;
      if (d.w !== cols || d.h !== rows) return;
      fsEngineRef.current?.stop();
      fsEngineRef.current = runReplay({
        wrap,
        tbody,
        rows,
        cols,
        data: d,
        onEnd: () => setFsStatus("ended"),
        onStats: setFsStats,
        onFace: setFsFace,
        onButtons: (left, right) => {
          if (!isReplayMouseLive()) return;
          setFsButtons((old) => old.left === left && old.right === right ? old : { left, right });
        },
        getHostZoom: () => zoomRef.current ?? 1,
        /* 静态封面恢复用 DB 含旗串（2026-10-31）：boardStr 即本 FS 层的封面骨架 */
        coverBoard: boardStr,
        /* DOMS 精确最少点击数（2026-12-02）：详情页下发，数据面板 DOMS 行 */
        minClicks,
      });
      setFsStatus("playing");
    },
    []
  );
  useEffect(() => {
    if (!standalone || !fsData) return;
    const raf = requestAnimationFrame(() => {
      if (!fsEngineRef.current) startFsEngine(fsData);
    });
    return () => cancelAnimationFrame(raf);
  }, [standalone, fsData, startFsEngine]);

  /* 试玩启动（进入 + 重开共用）：盘面残留由试玩引擎自身重置（state 全 0 起步）。
     playStats 的清理由本函数在启动前统一做（替代模式 effect 里的 setState——
     react-hooks/set-state-in-effect 禁止在 effect 体里同步置 state）。
     光标在试玩态即刻隐藏（镜像 rAF 已停，残留会钉在原地） */
  const startPlay = useCallback(() => {
    const host = wrapRef.current?.querySelector<HTMLElement>(".vprfs_board_wrap");
    const tbody = wrapRef.current?.querySelector<HTMLTableSectionElement>(".gframe tbody");
    const data = replayDataRef.current;
    if (!host || !tbody || !data) return;
    const rows = tbody.rows.length;
    const cols = rows ? tbody.rows[0].cells.length : 0;
    if (!rows || !cols) return;
    const cursor = host.querySelector<HTMLElement>(".replay_cursor");
    if (cursor) cursor.style.display = "none";
    /* 重开路径防双引擎（2026-11-20 张老师录像报障）：NF 切换重开经 startPlayRef
       直进本函数，旧引擎若不先销毁，其 setInterval 计时与事件监听全部存活，
       与新引擎双写同一 LED 时间条/统计面板（RTime 乱跳且倒退＝双计时波形）。
       enterPlay 重开同款口径——先 destroy 再建新 */
    playRef.current?.destroy();
    playRef.current = null;
    playRef.current = runPlayGame({
      boardHost: host,
      tbody,
      rows,
      cols,
      data,
      onFace: (k) => setFace(k === "press" ? "smile" : k),
      onStats: setPlayStats,
      onFinish: setPlayResult,
      getModes,
      onNfBlocked,
      level,
      /* DOMS 精确最少点击数（2026-12-02）：与回放引擎同一盘同一份 */
      minClicks,
    });
    setFace("smile");
  }, [getModes, onNfBlocked, level]);
  /* 晚绑定 startPlay（togglePlayNf 的 NF 切换重开入口；渲染期不写 ref） */
  useEffect(() => {
    startPlayRef.current = startPlay;
  }, [startPlay]);

  /* 点笑脸：回放态＝暂停回放进入试玩；试玩态＝重开本局（练习页 F2 口径） */
  const enterPlay = useCallback(() => {
    playRef.current?.destroy(); // 重开路径同款：旧引擎监听/定时器全清
    playRef.current = null;
    setPlayStats(null); // 旧试玩面板数值即刻作废
    setPlayResult(null); // 上一局的「我的评级」随即撤下（重开＝新的一局）
    if (mode !== "play") {
      onPause(); // 回放定格（exitPlay 回来时从定格处继续）
      setMode("play");
    }
    startPlay();
  }, [mode, onPause, startPlay]);

  /* 一键试玩直达（二十一期）：autoEnterPlay 置位时挂载即自动 enterPlay
     （等价「点全屏按钮 + 点笑脸」两步）。enterPlay 需要棋盘 DOM 已挂载，
     故放 rAF 下一帧执行；fire-and-forget（不挂 cleanup 取消——onAutoEnterDone
     的 setState 会立刻改 deps 触发 cleanup 把 rAF 误杀；层若在下一帧前卸载，
     startPlay 的空守卫自然吞掉）。doneRef 防重入：deps 波动不二次进试玩。
     ⚠️ mode 已在 useState 初始化为 "play"（本层挂载帧镜像 rAF 就不启动），
     但页面回放引擎还在跑（playGame 起播后它 playing 中）——先 onPause() 定格，
     否则 exitPlay 回 replay 时引擎从已跑远的时间点继续（试玩刚开时它还
     在页面侧继续重演进度）。 */
  const autoPlayDoneRef = useRef(false);
  useEffect(() => {
    if (!autoEnterPlay || autoPlayDoneRef.current) return;
    autoPlayDoneRef.current = true;
    onAutoEnterDone?.();
    onPause(); // 页面回放引擎定格（mode 已是 play，镜像 rAF 不在跑）
    requestAnimationFrame(() => enterPlay());
  }, [autoEnterPlay, enterPlay, onAutoEnterDone, onPause]);

  /* 退出试玩回到回放：销毁试玩引擎 + 面板切回回放统计（事件回调里 setState 合法）；
     镜像 rAF 自动把页面引擎的盘面抄回 FS 棋盘 */
  const exitPlay = useCallback(() => {
    playRef.current?.destroy();
    playRef.current = null;
    setPlayStats(null);
    setPlayResult(null);
    setMode("replay");
  }, []);

  /* 试玩结束的「我的评级」（二十期 2026-10-16 张老师定）：级别 + 本录像所属的分位基准
     （radarDists prop，全轴组内比）在客户端算出与「录像评级」同一套五轴点 ——
     组装与评级全部走 lib/videoscore 的共享件，本文件不自造口径。
     2026-10-30 五轴改版：五轴 = 竞技水准（time/3bvs/stnb 三合一组内取最高）/
     移动速度（cps）/ 操作效率（thrp）/ 路线规划（bpp，3BV 三桶）/ 有效点击（ces），
     2026-10-31 定稿：全部按级别×模式组内比。
     可评级的门槛（零点击 / 完成度 < 10%）同练习页。 */
  const mineRating = useMemo(() => {
    if (!playResult) return null;
    const t = playResult.csec / 100;
    const hasBv = playResult.solvedBv > 0 && t > 0;
    const ln = level === "beg" ? 1 : level === "int" ? 2 : 3;
    /* QG/STNB 用 Est RTime 代入（2026-10-30 张老师定，与 ReplayStatsTable/练习页同口径）：
       est = t × 3BV ÷ 已完成 3BV，败局不再把半成品速度当整盘速度；
       胜局 est=t 恒等旧值 */
    const est = hasBv ? t * (playResult.board3bv / playResult.solvedBv) : 0;
    const qg = hasBv ? Math.pow(est, 1.7) / playResult.solvedBv : 0;
    const stnb = hasBv
      ? ((73.5 * ln * ln - 94.5 * ln + 57) / qg) * Math.sqrt(playResult.solvedBv / playResult.board3bv)
      : 0;
    const values: Partial<Record<MetricKey, number>> = {
      // 2026-10-30 五轴改版：time/ces/cps 三项新值；**time 用 Est RTime**（2026-10-31
      // 张老师定：败局半截用时直接进组内比会个个「全网第一」，est 折算后可比；
      // 胜局 est=t 恒等）、有效点击 = Ce÷t、移动速度 = crossings÷t、bvs 按 Est 折算
      time: hasBv ? est : 0,
      bvs: hasBv ? playResult.solvedBv / est : 0,
      stnb,
      thrp: playResult.ce > 0 ? playResult.solvedBv / playResult.ce : 0,
      bpp: playResult.cp > 0 ? playResult.solvedBv / playResult.cp : 0,
      ces: t > 0 && playResult.ce > 0 ? playResult.ce / t : 0,
      cps: t > 0 && playResult.cp > 0 ? playResult.cp / t : 0,
    };
    const lowCompletion = playResult.board3bv <= 0 || playResult.solvedBv / playResult.board3bv < 0.1;
    const points = radarPointsFrom(
      values,
      radarDists,
      !!radarDists && playResult.cl > 0 && !lowCompletion,
      noflag,
      undefined,
      radarPoolDesc,
      radarBppBucketPrefix,
    );
    /* 预计完成用时（未完成时展示）：与上方 est 同一值 */
    const estSec = est;
    return { points, overall: overallGrade(points), estSec };
  }, [playResult, level, radarDists, noflag, radarPoolDesc, radarBppBucketPrefix]);

  /* 自适应基准（十九期：三栏复原——面板 + 游戏窗 + 评级栏）。
     十九期张老师定：全屏右侧恢复「录像评级」，宽度＝数据统计面板的 1.5 倍。
     难点＝面板/评级的 zoom 与棋盘 zoom 不再恒等（十八期高度对齐把 pz 封顶到
     「面板高＝游戏窗高」→ pz = z/R，R＝面板自然高/游戏窗含框基准高），
     宽度方程随 pz 分段；解在 z = zFloor 处连续，取「高度换算解」与「宽度解」较小。
     R 未实测（首帧 ref=0）时按 1 走保守估算，测量 effect 落地后立即重算。 */
  const fitZoom = useCallback((): number => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pad = 16 * 2; // 内衬
    const showPanel = vw >= 900; // 极窄藏左面板（CSS 断点同步）
    const showSide = vw >= 1180; // 更窄藏右栏（评级卡 / 鼠标；standalone 也有鼠标）
    const gapTotal = 18 * ((showPanel ? 1 : 0) + (showSide ? 1 : 0)); // 栏间 gap 18/个
    const dim = { beg: [8, 8], int: [16, 16], exp: [30, 16] }[level] ?? [30, 16];
    const bw = dim[0] * 16 + 4 + GWRAP_OVERHEAD_X;
    const bh = dim[1] * 16 + 4 + GWRAP_OVERHEAD_Y;
    const availW0 = vw - pad - gapTotal;
    const availH = vh - pad - 24 - 42 - 10; // 顶部呼吸 24 + 控制条 42 + 间隙 10
    if (availW0 < 50 || availH < 50) return 1;
    const clamp = (v: number) => Math.max(VFS_MIN_ZOOM, Math.min(VFS_MAX_ZOOM, v));
    /* 面板宽用实测自然宽（回退 248）；右栏（录像评级 / 我的评级）渲染宽＝面板的
       1.5 倍——CSS 域宽度 1.5×pw、zoom 与面板同域（--vfz-panel），故渲染即 1.5 倍 */
    const pw = panelNatWRef.current > 0 ? panelNatWRef.current : 248;
    const sideW = pw * 1.5; // 右栏在 CSS 域占的宽（与 .vprfs_side 的 width 同式）
    const span = showPanel ? pw + (showSide ? sideW : 0) : showSide ? sideW : 0;
    const natH = panelNatHRef.current;
    const R = natH > 0 ? natH / bh : 1; // 面板 zoom = 棋盘 zoom / R（高度对齐反解）
    const zFloor = natH > 0 ? (natH * PANEL_MIN_Z) / bh : PANEL_MIN_Z; // 等高所需最小棋盘 zoom
    const zByH = availH / bh;
    /* 段判定：z = zFloor 时面板/评级已按最小倍率(1.05)铺开的宽度是否放得下 */
    const wAtFloor = bw * zFloor + span * PANEL_MIN_Z;
    const zByW =
      wAtFloor <= availW0
        ? availW0 / (bw + span / R) // 段 1：z ≥ zFloor，面板/评级随 z/R 等比
        : (availW0 - span * PANEL_MIN_Z) / bw; // 段 2：宽度吃紧，面板/评级钉在最小倍率
    return clamp(Math.min(zByW, zByH));
  }, [level]);

  /* 统一 zoom 施加（十八期重构）：地板/上限/面板 zoom 收敛到一处。
     十八期张老师定「全屏时游戏版图至少要和数据统计栏高度相同」——
     棋盘 zoom 地板＝面板最小倍率(1.05)高度折算值（面板自然高由测量 effect 回填）；
     面板 zoom 改「面板高 ≤ 游戏窗高」封顶（十一期的恒等比绑定在面板内容天然
     比棋盘高时永不收敛，作废）；
     上限＝视口 fit（十二期口径），地板超上限时让位视口（小屏放不下则随它去）。 */
  const applyZoom = useCallback(
    (next: number, persist = true) => {
      const el = wrapRef.current;
      if (!el) return;
      const dim = { beg: [8, 8], int: [16, 16], exp: [30, 16] }[level] ?? [30, 16];
      const bh = dim[1] * 16 + 4 + GWRAP_OVERHEAD_Y;
      const natH = panelNatHRef.current;
      const cap = Math.min(VFS_MAX_ZOOM, fitZoom());
      const floor = natH > 0 ? Math.min((natH * PANEL_MIN_Z) / bh, cap) : VFS_MIN_ZOOM;
      const z = Math.min(cap, Math.max(floor, next));
      /* 面板 zoom：min(棋盘 zoom 与下限 1.05 取大, 面板高=游戏窗高的封顶)——
         natH<bh（棋盘本比面板高）时封顶>z，自然退回等比行为 */
      const pz =
        natH > 0
          ? Math.min(Math.max(PANEL_MIN_Z, z), Math.max(PANEL_MIN_Z, (bh * z) / natH))
          : Math.max(PANEL_MIN_Z, z);
      zoomRef.current = z;
      panelZRef.current = pz;
      el.style.setProperty("--vfz", String(z));
      el.style.setProperty("--vfz-panel", String(pz));
      if (persist) {
        window.clearTimeout(dropTRef.current);
        dropTRef.current = window.setTimeout(() => localStorage.setItem(VFS_ZOOM_LS, String(z)), 320);
      }
    },
    [fitZoom, level]
  );

  /* 初始倍率：记住的滚轮值（过地板/上限收敛）→ 没有则视口 fit */
  useEffect(() => {
    if (zoomRef.current === null) {
      let z = parseFloat(localStorage.getItem(VFS_ZOOM_LS) || "");
      if (!Number.isFinite(z)) z = fitZoom();
      applyZoom(z, false);
    }
  }, [fitZoom, applyZoom]);

  /* 面板自然尺寸测量（十八期高 / 十九期宽）：每次渲染后测一次（行数恒定，
     几何稳定后只读不写；CSS zoom 的 rect 是放大后的，除回当前面板 zoom 得自然值）。
     高变化 → 重施 zoom（纯 DOM 写，无 setState）：首测把地板从 0.5 抬到面板折算值，
     游戏窗随之上抬到与面板等高；
     宽变化 → 写 --vprfs-pw（右栏评级 = 1.5×面板宽的 CSS 来源）；不重算 zoom，
     避免数字位数微变引起整体缩放抖动。 */
  useEffect(() => {
    const el = panelRef.current;
    if (!el || el.offsetParent === null) return; // 窄屏 display:none 跳过
    /* natural 实测改「清链测 natural」（2026-11-06 OPPO 案同源修法）：旧 rect/pz
       假设 rect 已含 zoom（Chromium≥128 标准语义）；legacy 内核 rect 不含 zoom
       → natH/natW 低估 pz 倍 → fit 地板/面板封顶全歪（桌面老 Chrome 同病）。
       清自身 zoom 测量在三种语义下都＝自然尺寸（面板祖先 .vprfs_inner 无 zoom，
       清自身即清全链）；读 rect 强制同步布局两次/渲染，仅桌面窄屏外执行可接受 */
    const prevZoom = el.style.zoom;
    el.style.zoom = "1";
    const rect = el.getBoundingClientRect();
    el.style.zoom = prevZoom;
    const h = rect.height;
    const w = rect.width;
    if (w > 0 && Math.abs(w - panelNatWRef.current) > 1) {
      panelNatWRef.current = w;
      wrapRef.current?.style.setProperty("--vprfs-pw", `${w.toFixed(1)}px`);
    }
    if (h > 0 && Math.abs(h - panelNatHRef.current) > 2) {
      panelNatHRef.current = h;
      applyZoom(zoomRef.current ?? 1, false);
    }
  });

  /* 滚轮调比例（练习页口径：上滑放大、累计 100px 迈 0.1x、单事件封顶 5 格、停滚落盘；
     十八期：缩不出「游戏窗矮于面板」——applyZoom 内含地板） */
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      wheelAcc.current += e.deltaY;
      const steps = Math.min(VFS_WHEEL_MAX_STEPS, Math.abs(wheelAcc.current) / VFS_WHEEL_STEP_PX);
      if (steps < 1) return;
      wheelAcc.current = 0;
      const dir = e.deltaY < 0 ? 1 : -1;
      const cur = zoomRef.current ?? 1;
      applyZoom(cur + dir * VFS_WHEEL_STEP_Z * Math.floor(steps));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", wheel);
      window.clearTimeout(dropTRef.current);
    };
  }, [applyZoom]);

  /* 窗口缩放：按新视口 refit（zoom 统一走 applyZoom，地板/上限随视口重算） */
  useEffect(() => {
    const onResize = () => applyZoom(zoomRef.current ?? 1, false);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [applyZoom]);

  /* 镜像（十七期加 mode 门控）：回放态 rAF 逐帧把页面回放引擎的格子类名抄到
     FS 棋盘 + 光标位置换算；试玩态跳过（试玩引擎直接画 FS 棋盘）。
     ⚠️ Board 组件内部把 id 渲染成 `board_{id}`（FS 传 "fs_board_338799" → 实际
     id="board_fs_board_338799"）——十期选择器写 #fs_board_* 从未匹配，棋盘一直
     显示的是 boardStr 静态终局图（碰巧「看起来对」），回放中盘根本不同步。
     ⚠️ 光标坐标系（十一期修）：两侧棋盘不在同一视口位置，视口差换算是错的；
     正确参照系＝棋盘表本体——页面光标相对页面棋盘的比例 × FS 棋盘当前尺寸，
     缩放级别（滚轮）变化后每帧重算自动同步。 */
  useEffect(() => {
    if (mode !== "replay" || standalone) return;
    let raf = 0;
    const mirror = () => {
      const srcTable = document.querySelector<HTMLTableSectionElement>(`#board_${boardId} tbody`);
      const dstTable = document.querySelector<HTMLTableSectionElement>(`#board_fs_board_${boardId} tbody`);
      if (srcTable && dstTable) {
        const srcRows = srcTable.rows;
        const dstRows = dstTable.rows;
        /* 矢量覆盖层镜像：td 类名变化时同步切 FS 覆盖层的 use href（两侧都是
           vec 棋盘；取一次 use 数组，60fps 下仅类名变化格发生 attr 写入） */
        const dstVec = boardVecUse(dstTable);
        for (let r = 0; r < srcRows.length; r++) {
          const sc = srcRows[r].cells;
          const dc = dstRows[r].cells;
          for (let c = 0; c < sc.length; c++) {
            const scls = sc[c].className;
            if (dc[c].className !== scls) {
              dc[c].className = scls;
              if (scls === "bmb") dc[c].innerHTML = sc[c].innerHTML;
              else if (dc[c].innerHTML) dc[c].innerHTML = "";
              if (dstVec.length) {
                const i = r * sc.length + c;
                dstVec[i]?.setAttribute("href", "#" + (CELL_VEC_MAP[scls] ?? "cell-normal-solid"));
              }
            }
          }
        }
      }
      const srcCur = document.querySelector<HTMLElement>("#video_view .replay_cursor");
      const dstCur = wrapRef.current?.querySelector<HTMLElement>(".replay_cursor");
      const srcBoard = document.querySelector<HTMLElement>(`#board_${boardId}`);
      const dstBoard = document.querySelector<HTMLElement>(`#board_fs_board_${boardId}`);
      if (srcCur && dstCur && srcBoard && dstBoard) {
        const cr = srcCur.getBoundingClientRect();
        const sr = srcBoard.getBoundingClientRect();
        if (sr.width > 1 && cr.width > 0) {
          /* 页面光标尖端相对页面棋盘**表格**的比例 → FS 表格上的落点。
             ⚠️ 比例域用 table 而非 board div：事件坐标（16px/格）落在表格内，
             表格相对 div 有 2px 边框偏移（页面引擎 off 同口径）；两侧同取 table
             则偏移自消。FS 光标在 zoom 容器内：CSS left/top 会被 zoom 放大，
             换算回 CSS 域除以 zoom（每帧实时取，滚轮缩放后自动同步）；
             尖端锚 (0.5,1.21) 与页面引擎 TIP 口径一致。 */
          /* 换算系数改 FS td 视觉宽反推（2026-11-06 OPPO 案）：旧硬除 zoomRef 假设
             rect 已含 zoom（Chromium≥128 标准语义）；OPPO 自带浏览器等 legacy 内核
             （Chromium<128，与 2026-11-03 Chrome 102 flop 案同源）rect 不含 zoom，
             dt.width 量到自然宽再除 z → left/top 放大 1/z 倍 ≈ 光标甩出棋盘右下。
             td 实测比值在标准语义＝z、legacy＝1（rect 与 offsetWidth 同语义域），
             与引擎 measureOff / TrajLayer 同手法，三种 zoom 语义统一成立 */
          const srcTable = srcBoard.querySelector("table");
          const dstTableEl = dstBoard.querySelector("table");
          if (!srcTable || !dstTableEl) return;
          const td0 = dstTableEl.querySelector("td");
          const tdR = td0?.getBoundingClientRect();
          const z = tdR && tdR.width > 0 ? tdR.width / 16 : (zoomRef.current ?? 1);
          const st = srcTable.getBoundingClientRect();
          const dt = dstTableEl.getBoundingClientRect();
          const tipX = cr.left + 0.5 * (cr.width / 12); // 尖端（宽=12×页面侧缩放）
          const tipY = cr.top + 1.21 * (cr.height / 19);
          const rx = (tipX - st.left) / st.width;
          const ry = (tipY - st.top) / st.height;
          /* 光标容器挂在 .vprfs_board_wrap（紧贴 board div 外框）：比例域是 table，
             须补 table 相对 wrap 的渲染偏移（board div 2px 边框 × zoom）除回 CSS 域 */
          const fsWrap = dstCur.parentElement?.getBoundingClientRect();
          const offX = fsWrap ? (dt.left - fsWrap.left) / z : 0;
          const offY = fsWrap ? (dt.top - fsWrap.top) / z : 0;
          dstCur.style.left = offX + (rx * dt.width) / z - 0.5 + "px";
          dstCur.style.top = offY + (ry * dt.height) / z - 1.21 + "px";
        }
        dstCur.style.display = cr.width > 0 ? "block" : "none";
      }
      raf = requestAnimationFrame(mirror);
    };
    raf = requestAnimationFrame(mirror);
    return () => cancelAnimationFrame(raf);
  }, [boardId, mode, standalone]);

  /* 回放态计数条：LED 雷数＝totalMines − flags（胜利时归 0——练习页 L2495 口径：
     flags 改为只计玩家实际插旗后，终值不再「恰好」等于雷数，须显式 win 置 0）、
     LED 时间＝回放时钟整数秒（笑脸由 Provider 的 engineFace prop 驱动，见下；
     standalone 无 Provider——数据源切自持 fsStats/fsFace） */
  const ledStats = standalone ? fsStats : stats;
  const ledFace = standalone ? fsFace : engineFace;
  useEffect(() => {
    if (mode !== "replay") return;
    const uses = wrapRef.current?.querySelectorAll<SVGElement>("#fs_led_mines use.d");
    if (ledStats) ledRender(uses, ledFace === "win" ? 0 : ledStats.totalMines - ledStats.flags);
  }, [mode, ledStats, ledFace]);
  useEffect(() => {
    if (mode !== "replay") return;
    const uses = wrapRef.current?.querySelectorAll<SVGElement>("#fs_led_time use.d");
    if (ledStats) ledRender(uses, Math.floor(ledStats.csec / 100));
  }, [mode, ledStats]);

  /* 回放态棋盘点击不再退出（练习页语义：棋盘是对局区）；退出全屏走
     遮罩空白/Esc/控制条按钮——沿用十期遮罩命中口径 */

  if (typeof document === "undefined") return null;
  const showStats = standalone ? fsStats : mode === "play" ? playStats : stats;
  /* 小鼠标「实时态」（2026-11-14 张老师定）：按键记录面板打开才跟随回放时钟
     与按键亮灭；关闭时恒静态（csec=0、左右键 false），指示器组件的 32ms 级
     内部轮询照常但零 DOM 变更 */
  const mouseLive = isReplayMouseLive();
  /* standalone 控制条回调（引擎直挂 FS 棋盘，无 Provider）：ended 后重播走
     restart；seek/pause/resume 直通引擎 */
  const fsToggle = () => {
    if (fsStatus === "playing") {
      fsEngineRef.current?.pause();
      setFsStatus("paused");
    } else {
      /* paused/ended 同门：引擎 resume 在终点时自动从头重播（练习页六期口径） */
      fsEngineRef.current?.resume();
      setFsStatus("playing");
    }
  };
  const fsPause = () => {
    if (fsStatus === "playing") {
      fsEngineRef.current?.pause();
      setFsStatus("paused");
    }
  };
  const fsResume = () => {
    if (fsStatus === "paused") {
      fsEngineRef.current?.resume();
      setFsStatus("playing");
    }
  };
  const fsSeek = (csec: number) => {
    if (!fsEngineRef.current || !fsStats) return;
    fsEngineRef.current.seek(csec);
    setFsStatus(csec >= fsStats.totalCsec ? "ended" : "paused");
  };
  const fsSetSpeed = (v: number) => {
    setFsSpeed(v);
    fsEngineRef.current?.setSpeed(v);
  };
  return createPortal(
    <div
      className={"vprfs" + (mounted ? " show" : "")}
      ref={wrapRef}
      onClick={(e) => {
        /* 退出判定＝「点击落在两栏内容实体之外」：遮罩/层本体，或 .vprfs_inner 的
           空白区（十七期实测：左栏面板比游戏窗高时，游戏区正下方的 inner 空白
           挂着 stopPropagation 吞点击，底部大块「看着是遮罩」的点不退出）。 */
        if (
          e.target === e.currentTarget ||
          (e.target as HTMLElement).classList?.contains("vprfs_mask") ||
          (e.target as HTMLElement).classList?.contains("vprfs_inner")
        )
          onExit();
      }}
    >
      {/* 视觉遮罩（命中判定在 .vprfs 的 onClick 统一处理） */}
      <div className="vprfs_mask" />
      {/* standalone 顶部信息条（2026-10-22 后台审核）：调用方组装（标题+关闭），
          绝对定位右上角（standalone 无右栏，该区域空白） */}
      {standalone && header && (
        <div className="vprfs_header" onClick={(e) => e.stopPropagation()}>
          {header}
        </div>
      )}
      {/* inner 空白区（面板/游戏窗之外的容器本体）＝退出热区：e.target===自身时退出；
          点击落在子内容上则照旧 stopPropagation 保护（冒泡到 inner 时 target 是子元素） */}
      <div
        className="vprfs_inner"
        onClick={(e) => {
          if (e.target === e.currentTarget) onExit();
          else e.stopPropagation();
        }}
      >
        {/* 左：数据统计（与页面态同一份内容组件；自然尺寸，不吃滚轮 zoom）。
            试玩态显示本局实时数据（onStats 流）；ref 供面板自然高测量（十八期） */}
        <div className="vprfs_panel replay_panel" ref={panelRef}>
          {showStats && <ReplayStatsTable level={level} s={showStats} />}
        </div>
        {/* 中：练习页同款游戏窗（.gwrap 银框：计数条+棋盘）+ 控制条（zoom 挂中栏） */}
        <div className="vprfs_center">
          <div className="gwrap">
            <div className="gbar">
              <svg className="ledc" id="fs_led_mines" viewBox="0 0 410 250" role="img" aria-label={t("剩余雷数")}>
                <use href="#top-counters" />
                <use className="d" href="#count-0" x="20" y="20" />
                <use className="d" href="#count-0" x="150" y="20" />
                <use className="d" href="#count-0" x="280" y="20" />
              </svg>
              <button
                className="face"
                id="fs_face_btn"
                type="button"
                title={standalone ? "重新播放" : mode === "play" ? "重开本局" : "自己玩本局"}
                onMouseDown={() => faceUseRef.current?.setAttribute("href", "#" + FACE_MAP.press)}
                onMouseUp={() => faceUseRef.current?.setAttribute("href", "#" + FACE_MAP[faceShown])}
                onMouseLeave={() => faceUseRef.current?.setAttribute("href", "#" + FACE_MAP[faceShown])}
                onClick={(e) => {
                  e.stopPropagation();
                  if (standalone) {
                    /* 审核场景：点笑脸＝从头重播（引擎 restart 含复位+重播） */
                    fsEngineRef.current?.restart();
                    setFsStatus("playing");
                    return;
                  }
                  enterPlay();
                }}
              >
                <svg viewBox="0 0 260 260" width="26" height="26">
                  <use ref={faceUseRef} href="#face-normal" />
                </svg>
              </button>
              <svg className="ledc" id="fs_led_time" viewBox="0 0 410 250" role="img" aria-label={t("计时")}>
                <use href="#top-counters" />
                <use className="d" href="#count-0" x="20" y="20" />
                <use className="d" href="#count-0" x="150" y="20" />
                <use className="d" href="#count-0" x="280" y="20" />
              </svg>
            </div>
            <div className="gframe">
              <div
                className="vprfs_board_wrap"
                onDragStart={(e) => e.preventDefault()} /* 游戏容器禁拖放（2026-10-24）：防原生拖拽 🚫 光标；standalone（后台审核）同层受益 */
              >
                {/* 试玩态渲染空盘（二十一期）：boardStr 是录像**终局图**（胜局全开格
                    +雷全标旗），一键试玩若按终局图渲染再靠引擎 reset 刷回，慢机器上
                    有可感知的「已开格→全闭合」闪变；runPlayGame 的初始全盘重置仍在
                    （兜底任何残留），但首帧就该是干净的未开盘面。回放态不受影响
                    （镜像 rAF 每帧把页面引擎盘面抄过来，boardStr 只是骨架）。
                    standalone（2026-10-22）：无镜像，引擎直接在本 tbody 上重演，
                    首帧同样要干净空盘。 */}
                <Board
                  id={"fs_board_" + boardId}
                  level={level}
                  board={mode === "play" || standalone ? "b".repeat(boardStr.length) : boardStr}
                  size={16}
                  vec
                />
                {/* 静态光标占位（镜像 rAF 驱动其位置；standalone 不渲染——
                    引擎自建光标直挂本 wrap，静态占位会双影） */}
                {!standalone && (
                  <div className="replay_cursor" aria-hidden="true">
                    <svg viewBox="0 0 120 190" width="12" height="19" aria-hidden="true"><use href="#cursor-arrow" /></svg>
                  </div>
                )}
                {/* 鼠标轨迹层（2026-11-05 张老师需求）：仅回放态；standalone
                    （后台审核）无 Provider 不开放。宿主 .vprfs_board_wrap 是
                    position:relative，量取偏移同页面态 */}
                {!standalone && mode === "replay" && trajCtx?.traj && replayData && stats && (
                  <TrajLayer boardDomId={"fs_board_" + boardId} csec={stats.csec} data={replayData} />
                )}
              </div>
            </div>
          </div>
          {/* 控制条（回放态）：暂停/播放 + 时间 + 进度 + 退出全屏；
              试玩态：回到回放 + 提示 + 退出全屏；
              standalone：数据源/回调切自持（fsStats/fsStatus/fsToggle…） */}
          {standalone && fsStats && (
            <ReplayBar
              status={fsStatus}
              stats={fsStats}
              onToggle={fsToggle}
              onPause={fsPause}
              onSeek={fsSeek}
              onResume={fsResume}
              speed={fsSpeed}
              onSpeed={fsSetSpeed}
              snd={fsSnd}
              onSndToggle={fsToggleSnd}
              onFullscreen={onExit}
              fsActive
            />
          )}
          {mode === "replay" && stats && (
            <ReplayBar
              status={status}
              stats={stats}
              onToggle={onToggle}
              onPause={onPause}
              onSeek={onSeek}
              onResume={onResume}
              speed={speed}
              onSpeed={onSpeed}
              onFullscreen={onExit}
              fsActive
            />
          )}
          {mode === "play" && (
            <div className="replay_bar vprfs_playbar" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                className="rb_btn vprfs_backbtn"
                title={t("回到回放")}
                onClick={(e) => {
                  e.stopPropagation();
                  exitPlay();
                }}
              >
                <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
                  <path d="M12 5V1L7 6l5 5V7c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6H4c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8z" />
                </svg>
              </button>
              {/* 三模式开关（NF/速旗/连击），行为与练习页快捷钮同口径（互斥、
                  重开、连点 chord 等）；初始继承练习页设置（online_play_settings），
                  此后试玩自己的偏好独立落盘（vprfs_play_modes）。「左键双击」
                  2026-11-07 张老师定撤底条开关（练习页快捷钮本就没有它）。
                  图标与练习页快捷钮同款（NF 文本钮 / 小旗 / 连击手势） */}
              <div className="vprfs_modes">
                <button
                  ref={nfBtnRef}
                  type="button"
                  className={"rb_btn rb_mode" + (playNf ? " active" : "")}
                  title={t("NF 模式：不能插旗，右键已禁用（切换重开本局）")}
                  onClick={(e) => {
                    e.stopPropagation();
                    togglePlayNf();
                  }}
                >
                  NF
                </button>
                <button
                  type="button"
                  className={"rb_btn rb_mode" + (playQuickFlag ? " active" : "")}
                  title={t("速旗模式：右键标雷自动双击周围数字格，右键点数字格也视为双击（与 NF 互斥）")}
                  onClick={(e) => {
                    e.stopPropagation();
                    togglePlayQuickFlag();
                  }}
                >
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M6 21V3.5" />
                    <path d="M6 4.5h11.5l-3 4 3 4H6z" />
                  </svg>
                </button>
                <button
                  type="button"
                  className={"rb_btn rb_mode" + (playCombo ? " active" : "")}
                  title={t("连击模式：按下即触发，按住左/右键滑动连续点击滑过的格子")}
                  onClick={(e) => {
                    e.stopPropagation();
                    togglePlayCombo();
                  }}
                >
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M5.25 8.2a6.4 6.4 0 0 1 12.8 0" />
                    <path d="M7.75 8.2a3.9 3.9 0 0 1 7.8 0" />
                    <path d="M9.9 14.2V7.3a1.75 1.75 0 0 1 3.5 0V10.5a1.55 1.55 0 0 1 3.1 .55a1.55 1.55 0 0 1 3.1 .55V16.6a6.3 6.3 0 0 1 -9.7 3.1V14.2Z" />
                  </svg>
                </button>
              </div>
              {/* 退出全屏（2026-11-07 张老师定：按钮集中在左侧——排在连击右边，
                  不再推条右端；.rb_hint 浮层 left 偏移按本组 5 颗预留） */}
              <button
                type="button"
                className="rb_btn active"
                title={t("退出全屏")}
                aria-label={t("退出全屏")}
                onClick={(e) => {
                  e.stopPropagation();
                  onExit();
                }}
              >
                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M5 8V5h3" />
                  <path d="M19 8V5h-3" />
                  <path d="M5 16v3h3" />
                  <path d="M19 16v3h-3" />
                </svg>
              </button>
              <span className="rb_hint">{t("试玩模式")}</span>
            </div>
          )}
        </div>
        {/* 右：评级卡（二十期张老师定）——
             ① 试玩**已结束**（playResult 非空）→「我的评级」：本局成绩 + 五轴评级 + 雷达
                ＋ 查看回放 / 下载录像（版式参考在线练习结算面板）；
             ② 回放态 / 试玩进行中 →「录像评级」（十九期恢复；雷达与详情页右栏同源）。
             宽度＝数据统计面板渲染宽的 1.5 倍（.vprfs_side 的 width，与面板同缩放域）；
             窄屏（<1180）CSS 隐藏；
             standalone（后台审核）不渲染——审核场景不需要评级卡 */}
        {(
          <div className="vprfs_right">
            {!standalone && mode === "play" && playResult && mineRating ? (
              <div className="vprfs_side vprfs_mine">
            <h2 className="vr_h">
              我的评级
              <span className="vr_rate" style={{ color: gradeColor(mineRating.overall) }}>
                {mineRating.overall === "?" ? "—" : mineRating.overall}
              </span>
            </h2>
            <div className="vr_line" />
            {/* 成绩行：胜局＝级别名 + 级别色用时；未完成＝灰「未完成」+ 括号预计用时
                （两条口径都与练习页结算面板同一份文案规则） */}
            <div className="vr_score">
              {playResult.won ? (
                <>
                  <span>{LEVEL_NAMES[level] ?? level}</span>
                  <em className={"lv_" + level}>{(playResult.csec / 100).toFixed(3)}</em>
                  <span>秒</span>
                </>
              ) : (
                <>
                  <span className="fail">未完成</span>
                  {mineRating.estSec > 0 && (
                    <span className="est">(预计 {mineRating.estSec.toFixed(2)}秒)</span>
                  )}
                </>
              )}
            </div>
            <div className="vr_wrap">
              <VideoAnalysisRadar data={mineRating.points} fill />
            </div>
            <div className="gr_btns">
              <button
                type="button"
                className="grb"
                title={t("退出试玩，从头播放本录像的回放")}
                onClick={(e) => {
                  e.stopPropagation();
                  exitPlay();
                  onSeek(0); // 回放回到起点（练习页「查看回放」＝从头看）
                  onResume();
                }}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path fill="currentColor" d="M8 5v14l11-7z" />
                </svg>
                查看回放
              </button>
              <a className="grb" href={`/video/download/${boardId}`} title={t("下载本录像文件")}>
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <path fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" d="m7 10 5 5 5-5" />
                  <path fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" d="M12 15V3" />
                </svg>
                下载录像
              </a>
            </div>
              </div>
            ) : !standalone && radarPoints ? (
              <div className="vprfs_side">
                <h2 className="vr_h">
                  {t("录像评级")}
                  <span className="vr_rate" style={{ color: gradeColor(radarOverallProp ?? "?") }}>
                    {radarOverallProp ?? "—"}
                  </span>
                </h2>
                <div className="vr_line" />
                <div className="vr_wrap">
                  <VideoAnalysisRadar data={radarPoints} />
                </div>
              </div>
            ) : null}
            {/* 回放鼠标固定在右侧评级/结算卡正下方，独立于中栏棋盘 zoom。
                csec 走「实时态」口径（2026-11-14 张老师定）：面板关闭恒 0，
                打开后跟随真实回放时钟；按键态同样只在实时态透传 */}
            {mode === "replay" && (standalone ? fsStats && fsData : stats && replayData) && (
              <ReplayMouseIndicator
                left={mouseLive ? (standalone ? fsButtons.left : leftPressed) : false}
                right={mouseLive ? (standalone ? fsButtons.right : rightPressed) : false}
                events={(standalone ? fsData : replayData)!.evs}
                csec={mouseLive ? (standalone ? fsStats : stats)!.csec : 0}
                onSeek={standalone ? fsSeek : onSeek}
                panelAnchorSelector=".vprfs_center"
                className="replay_mouse_fs"
              />
            )}
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}

/** 可回放棋盘（替代原 BoardPlay：idle 点棋盘/浮层播放；回放中/结束点棋盘退出恢复原图） */
/* 页面态回放配件（2026-11-14 掉帧优化抽壳）：数据统计面板/轨迹层/控制条/
   小鼠标——唯一吃高频 stats 的集合。挂在 .play_board **内部**原位置
   （控制条/轨迹层须在棋盘 zoom 域内；小鼠标锚 #video_view .play_board），
   本组件随 stats 每 100ms 重渲染，但兄弟 Board（480 td + 480 use）不再进
   diff。indicator 的 csec 走「实时态」口径：面板关闭恒 0（张老师定：小鼠标
   状态更新默认关闭），打开后跟随真实回放时钟 */
export function BoardExtras({ id, level }: { id: number; level: VideoLevel }) {
  const ctx = useContext(ReplayCtx);
  const stats = useReplayStats();
  if (!ctx) return null;
  const replaying = ctx.status !== "idle";
  const mouseLive = isReplayMouseLive();
  return (
    <>
      {stats && <ReplayStatsPanel level={level} s={stats} />}
      {/* 鼠标轨迹层（2026-11-05 张老师需求）：控制条轨迹钮开启后蒙地图绘制；
          回放光标 z30 仍在其上，遮罩不压光标 */}
      {ctx.traj && ctx.replayData && stats && (
        <TrajLayer boardDomId={`board_${id}`} csec={stats.csec} data={ctx.replayData} />
      )}
      {/* 九期：回放控制条（棋盘正下方同宽；点击不冒泡到棋盘退出）；
          十期：加全屏按钮（进全屏回放层） */}
      {stats && (
        <ReplayBar
          status={ctx.status}
          stats={stats}
          onToggle={ctx.togglePlay}
          onPause={ctx.pause}
          onSeek={ctx.seek}
          onResume={ctx.resume}
          speed={ctx.speed}
          onSpeed={ctx.setSpeed}
          onFullscreen={() => ctx.setFullscreen(true)}
        />
      )}
      {/* 三个级别统一落在游戏区域右侧底部；宿主随 BoardExtras 在 .play_board
          内（版图 zoom 域）——globals.css .replay_mouse_page_side 按 --pbz
          反折算位置与尺寸，portal-free 挂这里不覆盖格子 */}
      {stats && ctx.replayData && (
        <ReplayMouseIndicator
          left={mouseLive ? ctx.leftPressed : false}
          right={mouseLive ? ctx.rightPressed : false}
          events={ctx.replayData.evs}
          csec={mouseLive ? stats.csec : 0}
          onSeek={ctx.seek}
          panelAnchorSelector="#video_view .play_board"
          className={`replay_mouse_page replay_mouse_page_side replay_mouse_${level}`}
        />
      )}
    </>
  );
}

