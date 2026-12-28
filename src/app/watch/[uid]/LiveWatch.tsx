"use client";

// 旁观播放器（2026-11-27 张老师需求，四版终稿）：版式与练习页 /online 完全同款。
//
// 标题行：板块内只放「旁观」（黄 h1）；紧靠标题放「YYY正在练习」——YYY=玩家
// 头像、中文名、性别标记、军衔徽章+称号（正确配色、无边框），筛选器字号 15px；
// 状态点动态图标紧靠「正在练习」右侧；右上设置/全屏两颗 gicon 永远右对齐
// （margin-left:auto）。页面标题（浏览器标签页）＝「旁观XXX的练习」。
//
// 播放语义：每局只播一次（playedSet）。一局播完进 ended：
// · 右侧结算面板**恒显示**（完全复用练习页样式：#online_play .greport/.gresult
//   悬浮在 #game_area，不挤占游戏区）；含评级 + 雷达图（radarPointsFrom/
//   radarOverall/VideoAnalysisRadar 共享件）+「下一局」按钮。
//   左侧数据统计面板受「数据统计」开关控制（练习页同口径：showStats 只管
//   paintStatPanel，gresult 从不看它——2026-11-30 00:17 张老师定，此前两面板
//   绑在同一开关上是首版理解偏差）。
// · 结算面板「下一局」按钮：队列有未看录像＝金色可点（亮起时开始
//   倒计时）；倒计时内嵌按钮文本「下一局(3)」——统一 N=3 秒（21:44 张老师定，
//   原「短踩雷局<15% 3 秒、其余 5 秒」两档收并）；hover 后倒计时停止并从文本
//   消失，只能手动点击。ended 态下玩家新完一局＝按钮再亮再计时。
//   2026-12-01 扩：鼠标在结算面板区域内移动（不止按钮）即停倒计时，本轮
//   只能手动进下一局；「下一局」态按钮文案前加 [空格] 键帽，按空格＝点下一局。
//   主按钮下一行新增「试玩本局」（T）/「下载录像」（D）：试玩＝本页弹层原地
//   试玩（录像页全屏层同款试玩引擎 runPlayGame，盘面锁死不录不传；Safari 下
//   跳页导入链路异常已废弃）；下载＝直接保存本局 rep 原始 EVF 文件。
// · 播完定格终局（14:23/14:24 张老师定）：踩雷局保留已标旗+炸雷 bmb、
//   胜局保留自动补旗（引擎 stop(keepFinal)），与练习页终局一致。
// · 多条待看录像：跳到时长最长的一条，中间跳过的不播。
//
// 滚轮缩放：窗口态以「银框下边缘不出视口底 + 横向不出滚动条」为界（练习页 flowBottom
//   同款，页脚让位）；两种全屏以全屏宿主为界。放大溢出回滚本步。
// 退出全屏 / 切级别（非全屏）：重置为最佳显示尺寸（高级盘铺满主板块；初级/中级与
//   高级同比例），且**不低于 1.71**（2026-11-30 13:03 张老师定）。基准恒按高级盘
//   1x 银框尺寸算（见 fitZoom），与当前所播级别无关。
//
// 设置浮窗（练习页 #online_play .gsettings 现成规则）：无筛选 Tab，六项——
// 数据统计/声音反馈/像素风格/网页全屏/滚轮缩放/显示比例。默认继承练习页
// online_play_settings，独立落 live_watch_settings / live_watch_zoom_<lv>。

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { FlopSprites } from "@/components/FlopSprites";
import { DefaultAvatar } from "@/components/DefaultAvatar";
import { GenderMark } from "@/components/GenderMark";
import { RankBadge } from "@/components/RankBadge";
import { LiveViewersBadge, type LiveViewerName } from "@/core/src/components/LiveViewersBadge";
import { VideoAnalysisRadar } from "@/components/VideoAnalysis";
import { parseReplayData, runReplay, runPlayGame } from "@/components/replay-engine";
import {
  setReplaySndForLive,
  type ReplayData,
  type ReplayStats,
} from "@/components/VideoReplay";
import { statsRows, type StatsRowSource } from "@/lib/replay-core";
import {
  bucketOf,
  DIST_BUCKET_ALL,
  radarOverall,
  radarPointsFrom,
  gradeColor,
  type VideoAnalysisPoint,
} from "@/lib/videoscore";
import { sfxPrefetch } from "@/lib/sfx";
import { toastLoading, toastLoadingDone } from "@/components/Toast";
import { useT, useLocale } from "@/components/LocaleProvider";
import { makeT, rankAbbr, type TFunction } from "@/lib/i18n/core";
import { BOARD_SIZE, LEVEL_NAMES, MIN_3BV_FOR_3BVS, titleConditionText, type VideoLevel } from "@/lib/config";
import { LiveGateAction } from "./LiveGateAction";
import { LiveFollowPrompt } from "./LiveFollowPrompt";
import { LiveWatchedBadge } from "./LiveWatchedBadge";

interface FeedRep {
  gameId: string;
  level: VideoLevel;
  w: number;
  h: number;
  /** 玩家该局是否完成（2026-11-27 18:54 张老师定：选局优先已完成，失败尝试跳过） */
  won?: boolean;
  /** 玩家放弃的残局（2026-11-29 22:50 张老师报）：换局封口（重开/切级别未发
   *  final）＝true。观众不必看完——起播前发现玩家已在别的局 → 直接标已播跳过 */
  abandoned?: boolean;
  url: string;
  at: number;
}

type Phase = "loading" | "playing" | "waiting" | "ended";

/** 玩家身份（SSR 传入：头像/中文名/性别/称号） */
export interface LiveHost {
  name: string;
  pinyin: string;
  sex: number;
  avatar: string;
  isDefault: boolean;
  title: string;
  titleColor: string;
}

/* 英文站级别缩写（2026-12-10）：与 LEVEL_SHORT 同值（本文件按 level 键取，另列免耦合） */
const LIVE_LV_EN: Record<string, string> = { beg: "Beg", int: "Int", exp: "Exp" };

/* 独立设置（观看页专用键；缺省＝继承练习页 online_play_settings 同名值） */
const LIVE_LS_KEY = "live_watch_settings";
const LIVE_ZOOM_KEY = (lv: VideoLevel) => `live_watch_zoom_${lv}`;
interface LiveSettings {
  stats: boolean;
  sndFb: boolean;
  pixelStyle: boolean;
  webFullscreen: boolean;
  wheelZoom: boolean;
}
const PLAY_LS_KEY = "online_play_settings";
const PLAY_ZOOM_KEY = (lv: VideoLevel) => `online_play_zoom_${lv}`;
/* 高级盘（30×16）1x 银框窗尺寸的推导基准：格子 16px（Board size={16}），银框 chrome
   （padding 9×2 + border 3×2 + 计数条）与棋盘行列数无关——由**当前盘**实测反推：
   expW = 30×16 + (offsetW − cols×16)，行数同理。不写死像素值，字体/CSS 微调自动跟随 */
const CELL_PX = 16;
const EXP_DIM = { x: 30, y: 16 };
/* 窗口态（非全屏）显示比例下限（2026-11-30 13:03 张老师定「只要是非全屏模式，每次切换
   级别、都应保证显示比例不低于 1.71」）：fitZoom 结果与切级别读回的记忆倍率都
   以此兜底；全屏态不受此限（全屏有自己的 fit） */
const MIN_WINDOW_ZOOM = 1.71;
/* 「面板悬停＝手动模式」的主动位移阈值（2026-12-04）：结算面板出现后鼠标在面板内
   移动累计不足此像素＝「面板自己撞上鼠标」而非用户主动悬停，不停倒计时。
   8px ≈ 手部微抖上限，远小于「把鼠标挪到面板上看数据」的正常行程 */
const PANEL_HOVER_MOVE_PX = 8;

/* 刷新续播（2026-11-29 张老师需求「旁观页看到一半原地刷新，feed 还是同一局，
 * 应该续上之前的进度」）。根因：刷新后 played 集清空 → feed 按「played 为空＝
 * 新进观众」口径直接给最新一局——正是刷新前在看的那局 → 引擎从 0 秒重播。
 * 修法：播放进度按被旁观玩家 uid 落 **sessionStorage**（标签页级，关标签即清；
 * 不用 localStorage——隔天再看同一局不该续到旧进度）。键值 {g: gameId, c: 百分秒}。
 * 仅当刷新后 feed 首个候选恰是**同一局**才续播；候选已换局＝存档过期直接作废 */
const RESUME_KEY = (uid: number) => `live_watch_resume_${uid}`;
function readResume(uid: number): { g: string; c: number } | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(RESUME_KEY(uid)) ?? "") as { g?: unknown; c?: unknown } | null;
    if (v && typeof v.g === "string" && v.g && typeof v.c === "number" && v.c > 0 && Number.isFinite(v.c)) {
      return { g: v.g, c: v.c };
    }
  } catch { /* 隐私模式/脏数据 */ }
  return null;
}
function writeResume(uid: number, gameId: string, csec: number) {
  try { sessionStorage.setItem(RESUME_KEY(uid), JSON.stringify({ g: gameId, c: Math.round(csec) })); } catch { /* 隐私模式 */ }
}
function clearResume(uid: number) {
  try { sessionStorage.removeItem(RESUME_KEY(uid)); } catch { /* 隐私模式 */ }
}

function readSettings(): LiveSettings {
  const def: LiveSettings = { stats: true, sndFb: true, pixelStyle: false, webFullscreen: false, wheelZoom: true };
  try {
    const raw = localStorage.getItem(PLAY_LS_KEY);
    if (raw) {
      const s = JSON.parse(raw) as Record<string, unknown>;
      if (typeof s.showStats === "boolean") def.stats = s.showStats;
      if (typeof s.sndFb === "boolean") def.sndFb = s.sndFb;
      if (typeof s.pixelStyle === "boolean") def.pixelStyle = s.pixelStyle;
      if (typeof s.webFullscreen === "boolean") def.webFullscreen = s.webFullscreen;
      if (typeof s.wheelZoom === "boolean") def.wheelZoom = s.wheelZoom;
    }
  } catch { /* 隐私模式/脏数据 */ }
  try {
    const raw = localStorage.getItem(LIVE_LS_KEY);
    if (raw) {
      const s = JSON.parse(raw) as Partial<Record<keyof LiveSettings, boolean>>;
      const out = { ...def };
      if (typeof s.stats === "boolean") out.stats = s.stats;
      if (typeof s.sndFb === "boolean") out.sndFb = s.sndFb;
      if (typeof s.pixelStyle === "boolean") out.pixelStyle = s.pixelStyle;
      if (typeof s.webFullscreen === "boolean") out.webFullscreen = s.webFullscreen;
      if (typeof s.wheelZoom === "boolean") out.wheelZoom = s.wheelZoom;
      return out;
    }
  } catch { /* 同上 */ }
  return def;
}
function writeSettings(s: LiveSettings) {
  try { localStorage.setItem(LIVE_LS_KEY, JSON.stringify(s)); } catch { /* 隐私模式 */ }
}
function readZoom(lv: VideoLevel): number {
  try {
    const own = parseFloat(localStorage.getItem(LIVE_ZOOM_KEY(lv)) ?? "");
    if (own > 0) return own;
    const play = parseFloat(localStorage.getItem(PLAY_ZOOM_KEY(lv)) ?? "");
    if (play > 0) return play;
  } catch { /* 隐私模式 */ }
  return 1;
}
function writeZoom(lv: VideoLevel, v: number) {
  try { localStorage.setItem(LIVE_ZOOM_KEY(lv), String(v)); } catch { /* 隐私模式 */ }
}

/* LED 数码管渲染（练习页 led 同款） */
function ledRender(el: SVGElement | null, v: number) {
  if (!el) return;
  const uses = el.querySelectorAll<SVGElement>("use.d");
  if (uses.length < 3) return;
  v = Math.max(-99, Math.min(999, Math.round(v)));
  const a = Math.abs(v);
  const ds: (string | number)[] =
    v < 0 ? ["minus", ((a / 10) | 0) % 10, a % 10] : [((a / 100) | 0) % 10, ((a / 10) | 0) % 10, a % 10];
  for (let k = 0; k < 3; k++) uses[k].setAttribute("href", "#count-" + ds[k]);
}

const FACE_MAP: Record<string, string> = {
  smile: "face-normal", ooh: "face-press-cell", dead: "face-lose",
  win: "face-win", press: "face-press-normal",
};
/* 与练习页 OnlinePlay 同源（2026-12-27 口径）：非像素默认 HD 笑脸，像素开关打开回落 FACE_MAP */
const FACE_HD_MAP: Record<string, string> = {
  smile: "face-normal-hd", ooh: "face-ooh-hd", dead: "face-lose-hd",
  win: "face-win-hd", press: "face-press-hd",
};
/* 练习页 OnlinePlay VEC_MAP / HD_MARKS / bombSym 同源（像素风格开关分支一致） */
const LIVE_VEC_MAP: Record<string, string> = {
  bb: "cell-normal-solid", bf: "cell-flag-solid", bq: "cell-question-solid",
  b0: "cell-number-0", b1: "cell-number-1", b2: "cell-number-2", b3: "cell-number-3",
  b4: "cell-number-4", b5: "cell-number-5", b6: "cell-number-6", b7: "cell-number-7",
  b8: "cell-number-8", bm: "cell-mine", bn: "cell-flag-wrong", bmb: "cell-mine-bomb",
};
const LIVE_HD_MARKS: Record<string, string> = {
  bb: "cell-normal-solid", bq: "cell-question-solid",
  bf: "cell-flag-solid", bm: "cell-mine-hd", bn: "cell-flag-wrong-hd",
};
const LEVEL_MINES: Record<VideoLevel, number> = { beg: 10, int: 40, exp: 99 };

/* 小格原版直角数字 symbol（cell-num-grid-1..8）运行时注入——与 OnlinePlay canvasLoadSymbols
   逐行同构：克隆 #cell-number-N 的非 use 子节点（保留 fill 与银色内孔），底用 #cell-press，
   字形包 crispEdges，viewBox 160。不注入会导致旁观页小格数字引用不存在的 symbol 变空白。 */
function ensureGridNumSymbols(rootSvg: SVGSVGElement | null) {
  if (!rootSvg) return;
  const NS = "http://www.w3.org/2000/svg";
  for (let n = 1; n <= 8; n++) {
    const gid = "cell-num-grid-" + n;
    if (document.getElementById(gid)) continue;
    const srcSym = document.getElementById("cell-number-" + n);
    if (!srcSym) continue;
    const sym = document.createElementNS(NS, "symbol");
    sym.setAttribute("id", gid);
    sym.setAttribute("viewBox", "0 0 160 160");
    const bgUse = document.createElementNS(NS, "use");
    bgUse.setAttribute("href", "#cell-press");
    bgUse.setAttribute("width", "160");
    bgUse.setAttribute("height", "160");
    sym.appendChild(bgUse);
    const g = document.createElementNS(NS, "g");
    g.setAttribute("shape-rendering", "crispEdges");
    for (const ch of Array.from(srcSym.children)) {
      if (ch.tagName.toLowerCase() === "use") continue;
      g.appendChild(ch.cloneNode(true));
    }
    sym.appendChild(g);
    rootSvg.appendChild(sym);
  }
}

/** 练习页 numSym 同源的格子 symbol 解析（含像素开关与物理格宽 ≤24px 分支） */
function liveCellSymbol(cls: string, pixelStyle: boolean, scope: HTMLElement | null): string {
  if (cls === "bmb") return pixelStyle ? "cell-mine-bomb" : "cell-mine-bomb-hd";
  const sym = LIVE_VEC_MAP[cls] ?? "cell-normal-solid";
  if (pixelStyle) return sym;
  if (/^[1-8]$/.test(cls.slice(1))) {
    let cw = 32; // SSR/量不到时按大格处理
    const td = scope?.querySelector<HTMLTableCellElement>("tbody tr td");
    if (td && td.offsetWidth > 0) {
      /* td 自身无 zoom，rect.width 已含所有祖先 zoom（Chromium/WebKit 一致） */
      cw = (td.getBoundingClientRect().width / td.offsetWidth) * 16 * (window.devicePixelRatio || 1);
    }
    return cw <= 24 ? "cell-num-grid-" + cls.slice(1) : sym + "-hd";
  }
  return LIVE_HD_MARKS[cls] ?? sym;
}

/**
 * 真实屏幕矩形（2026-11-28 张老师 Safari 旁观报障「滚轮放大后结算/数据面板错位」根修）。
 *
 * ⚠️ WebKit（Safari / iOS）下，带 CSS `zoom` 的元素 `getBoundingClientRect()` 返回的
 * 矩形**不含自身缩放**：布局 100×100、zoom:2 的元素，Chromium 报 400×400（真实屏幕
 * 尺寸），WebKit 报 100×100，且坐标被压到 zoom 原点附近（真实位置 ÷ zoom）。
 * place() 的全部坐标来自 `.gwrap` 的 rect，而 gwrap 正是带 zoom 的那个元素——
 * 1x 时两者一致，**滚轮放大后 WebKit 给的是假矩形**（宽高小、坐标偏），面板
 * 按假矩形定位 → 左面板压银框、结算面板盖棋盘（1440×900 1.8x 实测：左间隙
 * −27px、右间隙 −77px、顶差 9px）。Chromium 下 k 恒为 1，行为零变化。
 *
 * 修正：取元素自身 computed zoom，WebKit 口径下（rect.width == offsetWidth）
 * 把整个矩形（坐标+尺寸）乘回 zoom；Chromium 口径（rect 已含 zoom）原样返回。
 */
function screenRect(el: HTMLElement): DOMRect {
  const r = el.getBoundingClientRect();
  const z = parseFloat(getComputedStyle(el).zoom) || 1;
  if (!(z > 0) || Math.abs(z - 1) < 0.001) return r;
  /* 引擎口径判定：Chromium 的 rect 已含自身 zoom（rect.width = offsetWidth×z），
     WebKit 的 rect 不含（rect.width = offsetWidth）。用 offsetWidth 一比即知 */
  if (Math.abs(r.width - el.offsetWidth) > 0.5) return r; // Chromium：已是真实矩形
  /* WebKit：整个矩形（坐标+尺寸）都是「真实值 ÷ z」，乘回去 */
  const x = r.left * z, y = r.top * z, w = r.width * z, h = r.height * z;
  return { x, y, left: x, top: y, right: x + w, bottom: y + h, width: w, height: h,
    toJSON: () => ({}) } as DOMRect;
}

/** 结算雷达五轴（练习页 computeRadarPoints/buildResultPanel 同口径：
 * t=秒、est=t×3BV÷已完成3BV（败局半成品速度按 Est 折算）、
 * bvs=solvedBv/est、thrp=solvedBv/ce、ces=ce/t、cps=crossings/t、
 * bpp=solvedBv/crossings。池按 级别×模式 组内，初级运气盘 3bvs/stnb 摘除） */
function liveRadarPoints(
  st: ReplayStats,
  level: VideoLevel,
  nf: boolean, /* 事件流无法判 NF（EVF 里有 mode 位，但观看页恒按 FL 池评） */
  metricDists: Record<string, Record<string, Record<string, number[]>>>,
): VideoAnalysisPoint[] {
  const t = st.ms / 1000;
  const cl = st.clLeft + st.clRight + st.clDouble;
  const hasBv = st.solvedBv > 0 && t > 0;
  const est = hasBv ? t * (st.board3bv / st.solvedBv) : 0;
  const distLevel = level;
  /* 池 key（getOnlineMetricDists 口径）：FL＝裸级别（int）、NF＝int_nf。
   * ⚠️ 不是 int_fl（旧笔误：池恒 undefined → 全轴无评级、雷达收缩成点
   *   ——2026-11-27 14:24 张老师报「胜局雷达图没显示」根因） */
  const key = distLevel + (nf ? "_nf" : "");
  const pool = metricDists[key];
  const bk = bucketOf(distLevel, st.board3bv);
  const bucketRow = pool?.[String(bk)];
  const wholeRow = pool?.[String(DIST_BUCKET_ALL)];
  const group = bucketRow ?? wholeRow;
  const groupDists: Record<string, number[]> = {};
  if (group?.bpp) groupDists.bpp = group.bpp;
  if (wholeRow?.time) groupDists.time = wholeRow.time;
  if (wholeRow?.bvs) groupDists.bvs = wholeRow.bvs;
  if (wholeRow?.stnb) groupDists.stnb = wholeRow.stnb;
  if (wholeRow?.thrp) groupDists.thrp = wholeRow.thrp;
  if (wholeRow?.ces) groupDists.ces = wholeRow.ces;
  if (wholeRow?.cps) groupDists.cps = wholeRow.cps;
  if (distLevel === "beg" && st.board3bv < MIN_3BV_FOR_3BVS.beg) {
    delete groupDists.bvs;
    delete groupDists.stnb;
  }
  const lowCompletion = st.board3bv <= 0 || st.solvedBv / st.board3bv < 0.1;
  const rateable = !!group && cl > 0 && !lowCompletion;
  return radarPointsFrom(
    {
      time: hasBv ? est : 0,
      bvs: hasBv ? st.solvedBv / est : 0,
      thrp: st.ce > 0 ? st.solvedBv / st.ce : 0,
      ces: t > 0 && st.ce > 0 ? st.ce / t : 0,
      cps: t > 0 && st.cp > 0 ? st.cp / t : 0,
      bpp: st.cp > 0 ? st.solvedBv / st.cp : 0,
    },
    groupDists,
    rateable,
    false,
    undefined,
    `${(LEVEL_NAMES as Record<string, string>)[distLevel] ?? distLevel}FL玩家`,
    null,
  );
}

export function LiveWatch({ uid, host, initiallyLive, metricDists, initialComp, initialLevel, following: followingProp, loggedIn, viewerId }: {
  uid: number;
  host: LiveHost;
  initiallyLive: boolean;
  /** 评级基准分布池（SSR 取 getOnlineMetricDists，与练习页同源） */
  metricDists: Record<string, Record<string, Record<string, number[]>>>;
  /** 比赛模式（2026-11-27 20:30 张老师定）：SSR 从 state.json 带出（心跳落盘）
   *  的当前比赛——标题行「正在参加xxx（剩余…）」（详情页新标签链接）；轮询随 feed 刷新 */
  initialComp: { id: number; name: string; end?: number } | null;
  /** 玩家此刻所练级别（2026-11-29 22:15 张老师定标题旁带级别；22:27 定文案「正在练习X级」）：SSR 从
   *  state.level 带出（非播放中 rep 的 level——那是已封口的旧局，切级别后会滞后）；
   *  轮询随 feed.curLevel 刷新；离线 null */
  initialLevel: VideoLevel | null;
  /** 观看者是否已关注该玩家（2026-11-29：关注不再是旁观前提，停止引导页的关注按钮
   *  要如实显示初始态——此前能进本页的必是已关注，写死 following 不再成立）。
   *  SSR 快照只做 state 初值，页内弹窗关注成功后由 onFollowed 更新（2026-11-30） */
  following: boolean;
  loggedIn: boolean;
  /** 观众 uid（2026-11-30：旁观活跃值采集用——localStorage 去重键按观众、自己旁观自己不计） */
  viewerId?: number;
}) {
  // 文案随语言（2026-12-10 张老师报「/watch 整体需要翻译」）。⚠️ 本组件多个 effect 里有块级
  // `const t = window.setInterval(…)`，会合法遮蔽组件级 t——effect 内一律用别名
  // `const tr: TFunction = makeT(isEn ? "en" : "zh")`（与 OnlinePlay 同一通道）。
  const t = useT();
  const isEn = useLocale() === "en";
  /* 旁观对象的显示名 / 军衔名（2026-12-10 张老师报「/watch 整体需要翻译」）：
     en＝英文名（host.pinyin，空回落中文）/ 军衔缩写；zh 原样。host.title 本身不动
     （RankBadge 按中文军衔名取图、titleConditionText 按它查条件句） */
  const hostDispName = isEn && host.pinyin.trim() ? host.pinyin.trim() : host.name;
  const hostDispTitle = rankAbbr(isEn ? "en" : "zh", host.title) ?? host.title;
  const [phase, setPhase] = useState<Phase>("waiting");
  const [err, setErr] = useState<string | null>(null);
  const [live, setLive] = useState(initiallyLive);
  /* 关注态 state（2026-11-30 张老师报「弹窗点了关注已成功，玩家退出练习后引导页
   * 仍显示 +关注他」根修）：prop following 只是 SSR 进页时的一次性快照，此前整页
   * 没有任何地方更新它——弹窗关注成功后玩家退出，引导页 LiveGateAction /
   * AvatarFollowBtn 按过期快照重新挂载＝未关注态。改为 state：SSR 值做初值，
   * LiveFollowPrompt 关注成功回调置 true。引导页按钮自己点关注/取关不经此处
   * （AvatarFollowBtn 内部 state 自管），本 state 只保证「弹窗关注过」的事实
   * 能传到稍后挂载的引导页 */
  const [following, setFollowing] = useState(followingProp);
  /* 弹窗关注成功（LiveFollowPrompt onFollowed） */
  const onFollowed = useCallback(() => setFollowing(true), []);
  /* 旁观数（2026-11-27 14:18 张老师需求）：红点后「x人正在旁观」 */
  const [viewerCount, setViewerCount] = useState(0);
  /* 旁观众名单（2026-11-30 张老师定旁观页复用练习页徽标）：feed 每轮并列带回
     viewerList（uid+姓名），喂给 LiveViewersBadge 做「xx来了」差集——与练习页心跳
     响应同口径（首轮不弹；只有「上一轮已知 → 本轮新增」才算加入） */
  const [viewerList, setViewerList] = useState<LiveViewerName[] | null>(null);
  /* 已观看分钟数 / 本次会话活跃值（2026-11-30 张老师需求「观看满一分钟后，在原来显示
     在线观看人数的地方显示『已观看x分钟，活跃值+N』」）：x＝本页本次观看累计满
     分钟数（前台可见且有焦点的播放时长）；N＝**已上报**的分钟数（走 /api/track/live-watch
     真实落库口径——别的标签页已记/自己看自己不计的不计，显示值＝真实活跃值，不虚报）。
     两者由活跃值采集 effect 维护；<1 分钟时徽标位仍显示「N人正在旁观」 */
  const [watchedMin, setWatchedMin] = useState(0);
  const [actGained, setActGained] = useState(0);
  /* 每日封顶态（服务端回 {capped:true}＝当日旁观活跃值已达 300）：徽标 N 后缀「今日已达上限」 */
  const [capReached, setCapReached] = useState(false);
  /* 玩家当前局完成百分比（2026-11-27 19:21 张老师定）：已开安全格占比，
     feed 练习中带回——「对局中」气泡/按钮显示；停止/离线为 null */
  const [progress, setProgress] = useState<number | null>(null);
  /* 玩家当前局 gameId（2026-11-27 22:29 张老师定）：与观众最近看完的录像
     gameId 对比——相同＝玩家还停在上一局结算画面未开新局（「等待玩家开始」，
     不显示旧局进度残留）；不同＝玩家已开新局还在局中（「对局中」+进度） */
  const [curGameId, setCurGameId] = useState<string | null>(null);
  const [lastPlayedId, setLastPlayedId] = useState<string | null>(null);
  /* 刚跳过了玩家放弃的残局（2026-11-29 22:50）：waiting 态气泡文案切「玩家已
   * 重新开始，对局中（xx%）」（playNext 跳过闸 / 轮询切断闸置 true；真起播录像
   * 时清）。不从 curGameId/lastPlayedId 推导——那对「观众空白等待、玩家开新局」
   * 同样成立，但那是「正在对局中」不是「重新开始」。气泡 effect 直接依赖本 state */
  const [skippedAbandoned, setSkippedAbandoned] = useState(false);
  /* 两者的 ref 镜像上移到这里（playNext 起播闸 + 轮询切局 + 气泡 tip 闭包都要读
     最新值；声明在 state 旁避免「回调引用了下方才声明的 const」的阅读障碍） */
  const curGameIdRef = useRef<string | null>(null);
  useEffect(() => { curGameIdRef.current = curGameId; }, [curGameId]);
  const lastPlayedIdRef = useRef<string | null>(null);
  useEffect(() => { lastPlayedIdRef.current = lastPlayedId; }, [lastPlayedId]);
  /* 录像放完时刻（22:29 张老师定倒计时规则）：ended 后 ≤3s 内候选到达
     才出倒计时，>3s 直接连播不出倒计时 */
  const endedAtRef = useRef<number | null>(null);
  /* 旁观者已看完局数（2026-11-29 张老师需求：看完三局且未关注 → 下一局起播时
     弹关注引导）。只在引擎 onEnd（真正放完）计数——AFK 切局/跳播不算看完 */
  const [endedCount, setEndedCount] = useState(0);
  /* 比赛模式（2026-11-27 20:30 张老师定）：练习中玩家在比赛——标题行
     「正在练习」换「正在参加{全名}（剩余…）」（新标签详情页链接）；
     离线/非比赛 null */
  const [comp, setComp] = useState<{ id: number; name: string; end?: number } | null>(initialComp);
  /* 玩家此刻所练级别（2026-11-29 22:15 张老师定标题旁带级别；22:27 定文案「正在练习X级」）：标题行
     显示「正在练习X级」——数据源是 state.level（玩家当前局），与正在播放的 rep 的 level
     解耦（玩家切级别后新局未封口时，播放中的仍是旧级别 rep，但标题应立刻反映
     新级别）。SSR 初帧取 initialLevel，轮询随 feed.curLevel 刷新 */
  const [hostLevel, setHostLevel] = useState<VideoLevel | null>(initialLevel);
  /* 比赛剩余时间显示时钟（21:25 张老师定）：30s tick——客户端组件内取
     Date.now() 合法（RSC 渲染期禁 Date.now 的铁律只限服务端组件）；
     null＝SSR 初帧不显示括号，水合后 30s 内出现 */
  const [nowSec, setNowSec] = useState<number | null>(null);
  useEffect(() => {
    const upd = () => setNowSec(Math.floor(Date.now() / 1000));
    upd();
    const t = window.setInterval(upd, 30_000);
    return () => window.clearInterval(t);
  }, []);
  /* 玩家离开（2026-11-27 张老师 13:01 定）：不再用红气泡——直接切换到
     「XXX没有在练习」引导页形态（与未关注引导页同版式） */
  /* 初值跟 SSR initiallyLive 走：进页时玩家已离线直接出「没有在练习」引导页，
     不再先画一张空白初级盘干等（2026-12-29 根修「进去一个录像也看不见、卡在初级盘不动」）；
     引导页非终态，轮询 j.live 恢复即自动撤回 */
  const [stopped, setStopped] = useState(!initiallyLive);
  /* 中途被拒（2026-11-27 20:23 张老师定）：观看中被玩家拉黑 → feed 403
     ＝终态拒绝，整页切「由于该玩家的隐私设置，你无法旁观」（与 SSR 入口面板
     同文案）；轮询照跑——解除拉黑后 200 自动恢复观看。
     （2026-11-29 起取关不再导致 403：关注不是旁观前提，只是通知开关） */
  const [denied, setDenied] = useState<string | null>(null);
  /* stopped 的 ref 镜像：轮询回调里判「已停止」（避免依赖数组加 stopped
     导致轮询 effect 重建）；玩家恢复旁观时复位（15:11 张老师定） */
  const stoppedRef = useRef(!initiallyLive);
  /* 服务端选定的下一条待播录像（2026-11-27 19:31 张老师定：feed 只回一条
     决策结果，不再下发全量队列）；null＝没有该看的（对局中/未开始） */
  const [nextRep, setNextRep] = useState<FeedRep | null>(null);
  /* 当前决策里被跳过的局（与选中的同批候选——起播时一并标已播，跳播语义） */
  const [skipped, setSkipped] = useState<string[]>([]);
  /* 棋盘级别：起播时随录像切换（等待/空闲保持上一局级别，不回默认）。
     初值（2026-11-30 张老师报「提示玩家在练习高级，为何显示的是初级地图」）：取
     SSR 带出的玩家当前所练级别——此前写死 "beg"，观众刚进页、玩家当前局尚未封口
     （没有可播 rep）时 playNext 从不执行，空白棋盘恒画初级盘，直到第一局封口
     起播才跳成正确尺寸。null（离线/无 state）退回 "beg" */
  const [level, setLevel] = useState<VideoLevel>(initialLevel ?? "beg");
  /* 棋盘行列数独立状态：起播时以 EVF 真实 w/h 为准（防止 seal 时 state.level 与盘面尺寸不符
     导致 tbody 行列与引擎 rows/cols 错位），非播放等待态随 hostLevel 同步 */
  const [boardWh, setBoardWh] = useState<{ w: number; h: number }>(() => {
    const d = BOARD_SIZE[initialLevel ?? "beg"] ?? BOARD_SIZE.beg;
    return { w: d.x, h: d.y };
  });
  const [stats, setStats] = useState<ReplayStats | null>(null);
  const [countdown, setCountdown] = useState<number | null>(null); // null=不倒计时（hover 或无下一局）
  /* 最近起播过的一局（2026-12-01 张老师需求「试玩本局/下载录像」）：playNext
     起播时登记，结算面板按钮行（试玩/下载）的数据源；raw EVF 字节缓存在
     lastRepBytesRef（仅保留最近一局，试玩/下载命中缓存免二次拉取） */
  const [lastGame, setLastGame] = useState<{ gameId: string; url: string; level: VideoLevel } | null>(null);
  const lastRepBytesRef = useRef<{ gameId: string; buf: Uint8Array } | null>(null);
  const [settings, setSettings] = useState<LiveSettings | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [webFs, setWebFs] = useState(false);
  /* 原生全屏态（2026-11-27 18:20 张老师定：全屏中按钮变金色，退出复原）
     ——fullscreenchange 是浏览器事件不触发 React 重渲染，必须 state 化 */
  const [fsNative, setFsNative] = useState(false);
  /* webFs 的 ref 镜像：feed 轮询回调（deps=[uid] 不含 state）里判网页全屏态 */
  const webFsRef = useRef(false);
  /* 级别 ref（2026-11-30 上移）：resetZoomToBest/fitZoom 落盘读它——原声明在终局面板
     effect 之后，那里渲染期拿不到。真实值仍由下方 [level] effect 每次起播写入 */
  const levelRef = useRef<VideoLevel>("beg");

  const rootRef = useRef<HTMLDivElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const flopSvgRef = useRef<SVGSVGElement | null>(null);
  const gwrapRef = useRef<HTMLDivElement | null>(null);
  const gameAreaRef = useRef<HTMLDivElement | null>(null);
  const reportRef = useRef<HTMLDivElement | null>(null);
  const resultRef = useRef<HTMLDivElement | null>(null);
  const ledMinesRef = useRef<SVGSVGElement | null>(null);
  const ledTimeRef = useRef<SVGSVGElement | null>(null);
  const faceUseRef = useRef<SVGUseElement | null>(null);
  const engineRef = useRef<ReturnType<typeof runReplay> | null>(null);
  const phaseRef = useRef<Phase>("waiting");
  useEffect(() => { phaseRef.current = phase; }, [phase]);
  const cursorRef = useRef<HTMLElement | null>(null);
  /* playNext 重入闸（loading 阶段 engineRef 还是 null） */
  const playBusyRef = useRef(false);
  /* 当前正在播放的局（2026-11-27 21:03 张老师定：玩家 AFK 切局判定用——
     播放中该局未标已播，服务端「时长最长」选局仍会推它当 best，新局只在
     skipped 里出现；playNext 起播时记录，onEnd/中断后失效） */
  const playingGameIdRef = useRef<string | null>(null);
  /* 正在播的局是否玩家放弃的残局（2026-11-29 22:50）：feed 的 rep.abandoned。
   * true 且玩家已换局（curGameId≠该局）→ 轮询立即切断不等 AFK 5 秒阈值 */
  const playingAbandonedRef = useRef(false);
  /* 刷新续播闸（2026-11-29）：本次页面生命周期内尚未起播过任何局（＝刚刷新/
   * 新进）时为 true——只有这时才允许消费 sessionStorage 存档；一旦起播过就
   * 永久 false，后续轮询再把同一局推回来（played 已含它，正常不会）也不会
   * 误续播。存档只在「首候选 gameId 与存档一致」时生效，换局即作废 */
  const resumeArmedRef = useRef(true);
  /* nextRep/skipped 的 ref 镜像：playNext/onEnd 等回调闭包里读最新值 */
  const nextRepRef = useRef<FeedRep | null>(null);
  const skippedRef = useRef<string[]>([]);
  const playedRef = useRef<Set<string>>(new Set()); // 已播 gameId：每局只播一次
  const dataCache = useRef<Map<string, ReplayData>>(new Map());
  const fetchSeq = useRef(0);
  const zoomRef = useRef(1);
  const settingsRef = useRef<LiveSettings | null>(null);
  const wheelAcc = useRef(0);
  const wheelTimer = useRef<number | null>(null);
  const lastStatsRef = useRef<ReplayStats | null>(null);
  const countdownTimerRef = useRef<number | null>(null);

  useEffect(() => { zoomRef.current = zoom; }, [zoom]);
  useEffect(() => { settingsRef.current = settings; }, [settings]);
  useEffect(() => { nextRepRef.current = nextRep; }, [nextRep]);
  useEffect(() => { skippedRef.current = skipped; }, [skipped]);

  const faceKindRef = useRef("smile");
  const wpFaceKindRef = useRef("smile");

  const setFace = useCallback((k: string) => {
    if (k !== "press") faceKindRef.current = k;
    const map = settingsRef.current?.pixelStyle ? FACE_MAP : FACE_HD_MAP;
    const el = faceUseRef.current;
    if (el) el.setAttribute("href", "#" + (map[k] ?? map.smile));
  }, []);

  const symbolForMain = useCallback(
    (cls: string) => liveCellSymbol(cls, settingsRef.current?.pixelStyle ?? false, wrapRef.current),
    [],
  );
  const symbolForPlay = useCallback(
    (cls: string) => liveCellSymbol(cls, settingsRef.current?.pixelStyle ?? false, document.getElementById("wplay_board")),
    [],
  );

  useEffect(() => {
    const s = readSettings();
    setSettings(s);
    settingsRef.current = s;
    setReplaySndForLive(s.sndFb);
    if (s.sndFb) sfxPrefetch([
      "/sounds/pop1.mp3", "/sounds/pop2.mp3", "/sounds/pop3.mp3", "/sounds/pop4.mp3",
      "/sounds/pop5.mp3", "/sounds/pop6.mp3", "/sounds/pop7.mp3", "/sounds/flag.mp3", "/sounds/chord.mp3",
    ]);
    return () => { setReplaySndForLive(true); };
  }, []);

  /* 停引擎＝**恒定格**（2026-11-30 11:47 张老师定「应该都是定格。玩家没有打开的
     格子，我们不能代劳」）：本函数**没有** keepFinal 参数——旁观页任何路径都不
     允许「恢复静态封面」。原因：引擎 stop(false) 的封面恢复是
     `cover = coverBoard ?? data.board`，本页从不传 coverBoard，回退的 data.board
     是解析器原始盘面串（雷 + 全部数字），VEC_SYM_CHAR 把数字映射成已开格 →
     非雷格全部翻开＝替玩家翻了整个盘（11:01 修前的「玩家已重新开始」全盘翻开
     即此）。观众能看到的盘面只能是玩家自己下出来的，结构上把这条路堵死。
     · 定格语义（2026-11-27 14:23 张老师定）：踩雷局保留已标旗+炸雷 bmb、胜局
       保留自动补旗，与练习页终局一致；残局切断（重开/AFK）同样定格在切断瞬间。
     · 引擎内部清理（rAF/interval/监听/光标/续播存档）不受影响，照常释放。
     · 真正的「空白盘」只有两个来源，都不是引擎的事：下一局起播由引擎
       resetReplay 全清重画；玩家停止/恢复后观看树重建，<Board> 重新渲染空白。 */
  const stopEngine = useCallback(() => {
    /* 续播存档随引擎一起清：引擎不在＝没有「看到一半」的局可续（终局定格/
       AFK 切局/停止引导页都是这一局的终点，刷新后不该再回到中途）。
       ⚠️ 只在引擎**真的在**时清：dev StrictMode 首挂载的假卸载也会调到这里
       （engineRef 为 null），无条件清会把刷新带来的存档清掉（见下方注释） */
    if (engineRef.current) clearResume(uid);
    engineRef.current?.stop(true);
    engineRef.current = null;
    cursorRef.current?.remove();
    cursorRef.current = null;
  }, []);

  /* 网页全屏形态切换（练习页 setWebFs 口径）：只管类开关，被全屏按钮/
     开关关闭路径调用（声明在 feed 轮询之前——stopped 分支要调它退全屏） */
  const applyWebFs = useCallback((onF: boolean) => {
    rootRef.current?.classList.toggle("op-webfs", onF);
    document.documentElement.classList.toggle("op-webfs", onF);
    webFsRef.current = onF;
    setWebFs(onF);
  }, []);


  /* 全屏边界宿主（2026-11-30）：两种全屏态下 .box 已不在渲染约束链上
     （原生全屏浏览器只渲染 fullscreenElement 子树；网页全屏 root 为 fixed
     铺满），边界的量尺换成 root 本身；窗口态＝null（走文档流溢出口径，
     见 overflowPx）。与滚轮缩放的 bound 取法同源，抽成一处免两条路径漂移 */
  const boundHost = useCallback((): HTMLElement | null => {
    const root = rootRef.current;
    if (!root) return null;
    if (document.fullscreenElement === root || webFsRef.current) return root;
    return null;
  }, []);

  /* 溢出量（2026-11-30）：练习页 flowOverflowPx 同款「滚动溢出」口径——
     容器 scrollWidth/Height − clientWidth/Height，即「内容把容器撑出了多少
     可滚距离」。全屏态量全屏宿主 root（overflow:auto，撑出即可滚）。
     ⚠️ 不能拿 .box 的矩形量：.box 是 height:auto 的流式盒，会随 gwrap 放大
     一起长高，相对它恒「不溢出」（2026-11-30 探查实证：zoom 2.4 时 .box
     底 687 已越过视口 647，htmlH=812 出滚动条，而 gwrap 仍在 .box 内）。
     这也是此前窗口态滚轮「限 .box 内」实际拦不住的根因。
     窗口态（2026-11-30 13:3x 张老师两条）：全部按**矩形**量（锁滚后 scrollWidth
     不增长、恒 0，滚动量口径在窗口态是瞎的——首轮只把纵向改成矩形，横向仍用
     滚动量，结果 1.91 时银框右缘越出主板块 60px 没拦住）：
     · 纵向：银框下边缘不出视口底（练习页 onWheelZoom 的 flowBottom 口径，容差 2px）；
       **页脚被顶出视口不算溢出**（本页 html/body 已 overflow:hidden 锁滚，页脚只是
       被盖住不可滚达，正是练习页放大时的既定形态）。此前把页脚顶出也算溢出，
       比练习页多扣 84px，正是 1.71 被拦的根因；
       ⚠️ .box 是 height:auto 流式盒会随银框长高，纵向不能拿它量；
     · 横向：银框左右缘不越出**主板块 .box 的内容内边界**（张老师截图「游戏区域
       超出主板块」即此——.box 限宽、银框 inline-block 居中，放大后两侧对称外溢），
       同时不越出视口 */
  const overflowPx = useCallback((bound: HTMLElement | null): number => {
    const measure = (el: Element) => Math.max(el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight);
    if (bound) return measure(bound);
    const gw = gwrapRef.current;
    if (!gw) return 0;
    /* ⚠️ 必须经 screenRect：WebKit 下带 zoom 元素的裸 rect 不含自身缩放
       （本函数此前用裸 rect，iOS 上横向溢出被系统性低估——移动端「游戏区域
       超出主板块」封顶收档因此量不出来，2026-12-01 修） */
    const gr = screenRect(gw);
    const bottomOver = gr.bottom - window.innerHeight - 2;
    let ovX = Math.max(0 - gr.left, gr.right - window.innerWidth);
    const box = gameAreaRef.current?.closest(".box") as HTMLElement | null;
    if (box) {
      /* .box 内容内边界＝border 盒 − border − padding（横向 padding 左右对称） */
      const bcs = getComputedStyle(box);
      const bl = parseFloat(bcs.borderLeftWidth) || 0, br = parseFloat(bcs.borderRightWidth) || 0;
      const pl = parseFloat(bcs.paddingLeft) || 0, pr = parseFloat(bcs.paddingRight) || 0;
      const brct = box.getBoundingClientRect();
      const innerL = brct.left + bl + pl, innerR = brct.right - br - pr;
      ovX = Math.max(ovX, innerL - gr.left, gr.right - innerR);
    }
    return Math.max(ovX, bottomOver);
  }, []);

  /* 窗口态「最佳显示尺寸」（2026-11-30 张老师定「旁观页从全屏状态退出后，比例变得很小。
     应该重置为最佳显示尺寸——高级水平铺满，然后初级和中级比例和高级一样」）。
     口径＝练习页 normalMaxZoom 窗口态同款：宽＝game_area 内容宽 −16 余量，高＝视口底 −
     银框顶 − 银框下方占位（主板块 pb+border+margin、页面 pb、**页脚高**）−12 余量，取小，夹 [0.5, 2.5]。
     ⚠️ 基准恒按**高级盘** 1x 银框尺寸算（由当前盘反推 chrome，与所播级别无关）——这样初级/中级
     拿到的比例与高级「铺满主板块」的那个数值完全一致，正是张老师要的「比例和高级一样」；
     若按当前盘基准算，初级盘会算到 5x+ 再被 2.5 封顶，与高级脱节。
     偏移量 offsetWidth/Height 不含 zoom（练习页 normalMaxZoom 实证），与当前倍率无关 */
  const fitZoom = useCallback((): number => {
    const ga = gameAreaRef.current;
    const gwrap = gwrapRef.current;
    if (!ga || !gwrap) return 1;
    /* 银框顶＝game_area 顶（布局 px＝视口 px，页面无整页 zoom 时）。gwrap 在 game_area 内
       是 inline-block 首行、zoom 原点在顶，顶边不随倍率变——直接取 rect.top，不除倍率
       （2026-11-30 探查实证：z=1/1.6/2/2.5 下 gwrap.top 恒 151） */
    const gTop = gwrap.getBoundingClientRect().top;
    /* 高级盘 1x 基准：由当前盘 offset（不含 zoom）剥掉行列数反推 chrome 再加高级行列 */
    const dim = BOARD_SIZE[levelRef.current] ?? BOARD_SIZE.beg;
    const chromeW = gwrap.offsetWidth - dim.x * CELL_PX;
    const chromeH = gwrap.offsetHeight - dim.y * CELL_PX;
    const baseW = EXP_DIM.x * CELL_PX + chromeW;
    const baseH = EXP_DIM.y * CELL_PX + chromeH;
    if (baseW < 8 || baseH < 8) return 1;
    const box = ga.closest(".box") as HTMLElement | null;
    const page = document.getElementById("page");
    const px = (v: string) => parseFloat(v) || 0;
    let below = 12;
    if (box) {
      const bcs = getComputedStyle(box);
      below += px(bcs.paddingBottom) + px(bcs.borderBottomWidth) + px(bcs.marginBottom);
    }
    if (page) below += px(getComputedStyle(page).paddingBottom);
    /* 页脚不再计入竖向预算（2026-11-30 13:3x 张老师定「非全屏切级别比例不低于 1.71」）：
       本页 html/body 已 overflow:hidden 锁滚（:has(#online_play)），页脚被银框顶出视口
       只是不可滚达、不会出滚动条——与练习页 normalMaxZoom 同口径（那边刻意不扣页脚）。
       此前扣 84px 页脚高把 exp 盘 fit 压到 1.59，1.71 物理上放不下 */
    const availW = ga.clientWidth - 16;
    const availH = window.innerHeight - gTop - below;
    if (availW <= 8 || availH <= 8) return 1;
    const z = Math.min(availW / baseW, availH / baseH);
    return +Math.max(MIN_WINDOW_ZOOM, Math.min(2.5, z)).toFixed(2);
  }, []);

  /* 退出全屏 → 重置为最佳显示尺寸（2026-11-30 张老师定，取代「只收不放」的收敛）。
     此前 convergeZoom 只在溢出时逐档收：全屏里滚轮缩小过的比例（如 0.6x）退出后
     原样滞留——主板块大半空着，正是张老师截图里「比例变得很小」的根因。
     口径：目标＝fitZoom()（高级盘铺满主板块；初级/中级同值）。仍以「不出滚动条」兜底：
     fit 结果若溢出（极端版式）逐档收到不溢出。结果落盘，刷新不再回到小比例 */
  const resetZoomToBest = useCallback(() => {
    if (!gwrapRef.current) return;
    /* 等布局落定再量（2026-11-30 探查实证）：退出全屏后 html/body 的 overflow:hidden 锁滚
       仍在（:has(#online_play)），溢出只能量 body 的 scrollHeight−clientHeight；而 body 是
       min-height:100vh 的 flex 列，全屏元素归位那几帧里 scrollHeight 会**瞬时多出几 px**
       （实测 bodyOv 6 持续 2–3 帧，+1s 后归 0）。判「连续两帧相等」会被持续 3 帧的瞬态
       骗过（首版就栽在这）——改为等「目标比例下不溢出」或上限 40 帧（≈650ms）再定。
       真溢出（比例确实过大）时上限兜底，收档照常进行 */
    let frames = 0;
    let z0 = 0; // fit 目标只算一次（offsetWidth/clientWidth 不受全屏归位过渡影响，首帧即准）
    const tick = () => {
      const gwrap = gwrapRef.current;
      if (!gwrap) return;
      if (!z0) {
        z0 = fitZoom();
        gwrap.style.zoom = String(z0);
        zoomRef.current = z0;
      }
      /* 先把比例放到 fit 目标，再等它在布局里落定——settle 判的是「目标比例下不溢出」，
         既正确（收档判据本就该针对目标比例）又不白等（滞留的 2.5x 真溢出时不必干等 40 帧） */
      if (overflowPx(boundHost()) > 0 && ++frames < 40) { requestAnimationFrame(tick); return; }
      const bound = boundHost();
      let z = z0;
      let guard = 0;
      while (overflowPx(bound) > 0 && z > 0.51 && guard++ < 30) {
        z = Math.max(0.5, +(z - 0.1).toFixed(2));
        zoomRef.current = z;
        gwrap.style.zoom = String(z);
      }
      setZoom(z);
      writeZoom(levelRef.current, z);
    };
    requestAnimationFrame(tick);
  }, [boundHost, overflowPx, fitZoom]);
  /* 原生全屏态跟踪（金色按钮）：进入/退出都同步（含组件树外触发的 ESC）。
     退出时收敛比例（2026-11-30 张老师报「全屏后放大再退出，游戏区域超出主
     板块」）：全屏态滚轮放大的高倍率以 root 为边界，退出后约束回到 .box，
     必须逐档收回到主板块内——按钮退出与 ESC 退出都经此事件，一处收口 */
  useEffect(() => {
    const onFs = () => {
      const entered = document.fullscreenElement === rootRef.current && !!document.fullscreenElement;
      setFsNative(entered);
      if (!entered) resetZoomToBest();
    };
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, [resetZoomToBest]);

  /* 网页全屏退出同理收敛（2026-11-30，与原生全屏同口径）：op-webfs 没有浏览器
     事件，以 webFs state 由 true→false 为信号（按钮退出 / 关开关 / 玩家停止
     teardown 三路都经 applyWebFs 改 state，一处收口）。⚠️ 首帧 webFs 初值 false
     不触发（只在「曾是 true」后变 false 时收），避免初次挂载误收 */
  const webFsPrevRef = useRef(false);
  useEffect(() => {
    const was = webFsPrevRef.current;
    webFsPrevRef.current = webFs;
    if (was && !webFs) resetZoomToBest();
  }, [webFs, resetZoomToBest]);

  /* 观看收尾（玩家离开 stopped / 中途被拒 denied 两路共用）：遮罩面板搬回
     React 树再摘、退两种全屏、引擎硬重置、终局状态清空——2026-11-27 20:23
     从 stopped 分支抽出（中途被拉黑同样可能正在全屏观看/气泡常驻） */
  const teardownPlayback = useCallback(() => {
    const host = modalHostRef.current;
    const ga = gameAreaRef.current;
    if (host && ga) {
      const rep = reportRef.current;
      const res = resultRef.current;
      if (res && res.parentElement !== ga) ga.appendChild(res);
      if (rep && rep.parentElement !== ga) ga.appendChild(rep);
      host.hidden = true;
      host.remove();
      modalHostRef.current = null;
    }
    stoppedRef.current = true;
    if (webFsRef.current) applyWebFs(false);
    if (document.fullscreenElement) {
      const p = document.exitFullscreen();
      if (p && typeof p.catch === "function") p.catch(() => {});
    }
    stopEngine();
    lastStatsRef.current = null;
    setStats(null);
    setCountdown(null);
    setSkippedAbandoned(false); /* 「已重新开始」文案态随观看收尾清 */
    setStopped(true);
  }, [applyWebFs, stopEngine]);

  /* feed 轮询：3s 一次 */
  useEffect(() => {
    let alive = true;
    const tr: TFunction = makeT(isEn ? "en" : "zh"); // effect 内翻译别名（防被块级 const t 遮蔽）
    const poll = async () => {
      try {
        /* played（19:31 张老师定）：已看过的 gameId 上报给服务端选局——
           只回传最近 40 条（队列窗口 ≤20/24h，更旧的必然已过期） */
        const playedQs = encodeURIComponent([...playedRef.current].slice(-40).join(","));
        const r = await fetch(`/api/watch/feed?uid=${uid}&played=${playedQs}`, { cache: "no-store" });
        if (!alive) return;
        if (!r.ok) {
          const j = await r.json().catch(() => null) as { error?: string } | null;
          if (r.status === 403) {
            /* 中途被拉黑（2026-11-27 20:23 张老师定）：终态拒绝
               整页提示，收尾同 stopped（面板搬回/退全屏/停引擎） */
            teardownPlayback();
            // 服务端 error 是固定的中文串（可作词典键）：英文站过一遍词典，未知串原样回落
            setDenied(j?.error ? tr(j.error) : tr("由于该玩家的隐私设置，你无法旁观"));
            return;
          }
          setErr(j?.error ? tr(j.error) : tr("连接失败"));
          return;
        }
        const j = await r.json() as {
          ok: boolean; live: boolean; viewers?: number; viewerList?: unknown; progress?: number | null;
          curGameId?: string | null;
          comp?: { id: number; name: string; end?: number } | null;
          rep?: FeedRep | null; skipped?: string[]; lastLevel?: VideoLevel | null;
          curLevel?: VideoLevel | null;
        };
        if (!alive) return;
        setErr(null);
        setDenied(null); /* 拒绝态已解除（拉黑撤销）→ 回观看流 */
        setLive(j.live);
        /* 玩家此刻所练级别（22:15 张老师定）：标题行「正在练习X级」；离线 null */
        setHostLevel(j.live && j.curLevel ? j.curLevel : null);
        /* 服务端选局结果：单条候选 + 同批跳过的局（空＝没有该看的） */
        nextRepRef.current = j.rep ?? null;
        setNextRep(j.rep ?? null);
        skippedRef.current = j.skipped ?? [];
        setSkipped(j.skipped ?? []);
        /* 旁观数（2026-11-27 14:18 张老师需求）：标题行「x人正在旁观」
           （数字亮灰、文字深灰）；feed 响应带回 */
        setViewerCount(typeof j.viewers === "number" ? j.viewers : 0);
        /* 旁观众名单（2026-11-30）：「xx来了」差集用；非数组＝本轮无数据（不动首轮记忆） */
        setViewerList(Array.isArray(j.viewerList) ? j.viewerList : null);
        /* 当前局完成百分比（19:21 张老师定）：练习中显示在气泡/按钮 */
        setProgress(typeof j.progress === "number" ? j.progress : null);
        /* 玩家当前局 gameId（22:29 张老师定）：判「等待玩家开始」vs「对局中」 */
        setCurGameId(typeof j.curGameId === "string" ? j.curGameId : null);
        /* 比赛模式（20:30 张老师定）：练习中随心跳 state 刷新（进出比赛即时切换） */
        setComp(j.comp && j.comp.name ? j.comp : null);
        /* 播放中切局两路（都中断当前录像、标已播、清候选、停引擎回 waiting）：
           ① 玩家放弃的残局 + 已换局 → **立即**切（2026-11-29 22:50，硬事实）；
           ② 玩家 AFK 切局 → 录像 5 秒无事件且有新封口局才切（2026-11-27 21:03，
              软规则）。**两路盘面一律定格**在切断瞬间（2026-11-30 11:47 张老师定
              「应该都是定格。玩家没有打开的格子，我们不能代劳」）——stopEngine
              已无 keepFinal 参数，结构上不存在「恢复封面」。①优先于②判定 */
        if (engineRef.current && playingGameIdRef.current) {
          const curGame = playingGameIdRef.current;
          /* ① 玩家放弃的残局 + 已换局 → 立即切断（2026-11-29 22:50 张老师报「玩家
             开局后又重新开始，旁观页会一直卡在之前的进度里，直到玩家下一局
             扫完」根修）。正在播的是 abandoned（重开/切级别丢下的局），而 feed
             curGameId 已是别的局——观众在看玩家自己都不要的残局，不等 AFK
             5 秒阈值。另置 skippedAbandoned 让气泡文案「玩家已重新开始，
             对局中（xx%）」。正常打完的局（abandoned=false）不受影响：玩家
             打完 A 立刻开 B 时 A 照常播完（连播语义不变）。
             盘面定格在重开前那一刻（2026-11-30 张老师定「维持玩家重开前的局面」）
             ——此前传 false 走「恢复静态封面」，在旁观页等于按雷位全盘翻开（根因
             见 stopEngine 头注） */
          const curGid = typeof j.curGameId === "string" ? j.curGameId : null;
          if (playingAbandonedRef.current && curGid && curGid !== curGame) {
            playedRef.current.add(curGame);
            nextRepRef.current = null;
            setNextRep(null);
            skippedRef.current = [];
            setSkipped([]);
            setCountdown(null);
            stopEngine();
            setPhase("waiting");
            playingGameIdRef.current = null;
            setSkippedAbandoned(true);
          } else {
          /* ② 玩家 AFK 切局（2026-11-27 21:03 张老师定）：正在播的局鼠标累计
             5 秒不动（玩家开局后中途离开做其他事——录像又长又无操作），而
             feed 出现了新局 → 中断当前局直接等下一局（下轮 poll ≤3s 送达，
             waiting+候选自动起播）。新局识别：播放中该局未标已播，服务端
             「时长最长」选局仍会把它当 best 推回——新局要么顶替 best
             （rep.gameId 不同，won 优先时），要么落在 skipped 里。
             检测口径：录像时间轴上距最近已应用事件 ≥500 百分秒（5 秒无任何
             鼠标事件）；中断动作＝当前局标已播（不回看）+清候选+停引擎回
             waiting。盘面**定格**在切断瞬间（2026-11-30 11:47 张老师定「应该都是
             定格。玩家没有打开的格子，我们不能代劳」）——原「盘面硬重置」口径
             撤销：此前 stopEngine(false) 实际既不是空白也不是定格，而是按雷位
             全盘翻开（根因见 stopEngine 头注），与「不代劳」直接相悖 */
          const newGame = j.rep && j.rep.gameId !== curGame
            ? j.rep.gameId
            : (j.skipped ?? []).find((g) => g !== curGame);
          if (newGame && engineRef.current.idleCsec() >= 500) {
            playedRef.current.add(curGame);
            nextRepRef.current = null;
            setNextRep(null);
            skippedRef.current = [];
            setSkipped([]);
            setCountdown(null);
            stopEngine();
            setPhase("waiting");
            playingGameIdRef.current = null;
          }
          }
        }
        /* 玩家停止练习（2026-11-27 张老师定）：不 live 即切换到「XXX没有在练习」
           引导页（19:02 补充：**还有待播录像或引擎正在播/起播中或刚播完结算面板
           时不切**——玩家玩完最后一局就走，观众要等最后一局放完再切引导页）。
           2026-12-29 根修：此前要求 liveOnceRef（进页曾 live）才切，而离线进页时
           currentSessionReps 恒空（服务端不下发已离线玩家的封口录像）→ 永远卡在
           「正在练习」空白初级盘。现在不再依赖 liveOnceRef，进页离线直接进引导页；
           遮罩面板搬回/退全屏/停引擎/清状态收口在 teardownPlayback。 */
        if (!j.live && !stoppedRef.current) {
          const busy = engineRef.current !== null || playBusyRef.current;
          const showEndPanel = phaseRef.current === "ended" && lastStatsRef.current !== null;
          if (!busy && !showEndPanel && nextRepRef.current === null) {
            teardownPlayback();
          }
        }
        /* 玩家恢复旁观（2026-11-27 15:11 张老师定）：stopped 不是终态——
           停止期间轮询照跑，live 一恢复马上撤引导页回到观看。18:39 定：
           恒回 waiting 空白地图（面板已在停止时清空），有未播局起播无则等新局 */
        if (j.live) {
          if (stoppedRef.current) {
            stoppedRef.current = false;
            setStopped(false);
            setPhase("waiting");
          }
        }
      } catch {
        if (alive) setErr(tr("网络异常，正在重试…"));
      }
    };
    void poll();
    const timer = window.setInterval(poll, 3000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [uid, applyWebFs, stopEngine, teardownPlayback]);
  /* ⚠️ 续播存档**不能**在卸载时清（2026-11-29 无头实证踩到）：dev StrictMode 下
   * 首次挂载即 mount→unmount→mount 一轮，卸载清理会在 playNext 跑之前把刚刷新
   * 带过来的存档清掉（removeItem 在 t≈168ms 命中两次）——续播永远失效。生产
   * 无 StrictMode 不受影响，但代码不该依赖构建模式。存档的收口改为三处**业务
   * 终点**：①自然播完 onEnd→stopEngine 清；②残局切断/AFK 切局/玩家停止
   * stopEngine 清；③下次进页首候选≠存档局即作废（playNext armed 分支）。软导航离开留下的
   * 存档因此无害：sessionStorage 标签页级，且只对同一局生效 */

  /* 起播：消费服务端选局结果（nextRepRef）——选中局 + 同批跳过局全部标
     已播（跳播语义）；级别随录像切换。重入闸防 loading 阶段二次起播 */
  const playNext = useCallback(async () => {
    if (engineRef.current || playBusyRef.current) return;
    const next = nextRepRef.current;
    const wrap = wrapRef.current;
    if (!next || !wrap) {
      setPhase("waiting");
      return;
    }
    playBusyRef.current = true;
    /* 被放弃的残局跳过（2026-11-29 22:50 张老师报「玩家开局后又重新开始，旁观页
     * 会一直卡在之前的进度里」）：这局是玩家重开/切级别丢下的（服务端换局封口
     * abandoned=true），且玩家此刻已不在这一局（curGameId 已是别的局）→ 没有看
     * 完的意义，直接标已播、清候选、留 waiting 让绿色气泡「玩家已重新开始，
     * 对局中（xx%）」接管。lastPlayedId 对齐到它，使 newGameOn 判「玩家已开新局」。
     * 玩家仍在这一局（curGameId==该局，如观众刷新时 feed 给的最新封口局恰是
     * 玩家正在打的——不会发生：封口即换局；保守起见仍判）→ 照常播。
     * 盘面（2026-11-30 张老师定「维持玩家重开前的局面」）：此闸在引擎不在
     * （从未起播 / 上一局已 stopEngine 定格）时才进得来，棋盘原样不动——不
     * 重置也不恢复封面，自然维持当前局面 */
    if (next.abandoned && curGameIdRef.current && curGameIdRef.current !== next.gameId) {
      playedRef.current.add(next.gameId);
      for (const id of skippedRef.current) playedRef.current.add(id);
      nextRepRef.current = null;
      setNextRep(null);
      skippedRef.current = [];
      setSkipped([]);
      setLastPlayedId(next.gameId);
      setSkippedAbandoned(true); /* 气泡文案切「玩家已重新开始」 */
      playBusyRef.current = false;
      return;
    }
    const seq = ++fetchSeq.current;
    /* 刷新续播（2026-11-29）：本次页面生命周期首次起播、且 feed 首候选恰是
     * 存档那一局 → 从存档进度起播（引擎 startAt 静默快进）。存档只在 armed
     * 时消费一次：命中与否都解除武装，换局/不命中直接作废存档 */
    let startAt: number | undefined;
    if (resumeArmedRef.current) {
      resumeArmedRef.current = false;
      const saved = readResume(uid);
      if (saved && saved.g === next.gameId) {
        startAt = saved.c;
      } else {
        clearResume(uid);
      }
    }
    /* 当前局登记（玩家 AFK 切局判定用，见 playingGameIdRef 注释） */
    playingGameIdRef.current = next.gameId;
    playingAbandonedRef.current = next.abandoned === true; /* 轮询「玩家已换局即切」判据 */
    setSkippedAbandoned(false); /* 真起播＝不再是「刚跳过残局」的等待态 */
    /* 选中局与跳过的中间局直接入 played（张老师口径：不再播放） */
    playedRef.current.add(next.gameId);
    for (const id of skippedRef.current) playedRef.current.add(id);
    nextRepRef.current = null;
    setNextRep(null);
    skippedRef.current = [];
    setSkipped([]);
    setLevel(next.level);
    const initDim = BOARD_SIZE[next.level] ?? BOARD_SIZE.beg;
    setBoardWh({ w: initDim.x, h: initDim.y });
    /* 试玩/下载按钮行数据源（2026-12-01）：起播即登记本局 */
    setLastGame({ gameId: next.gameId, url: next.url, level: next.level });
    setLastPlayedId(next.gameId); /* 最近看完的局（22:29 张老师定：与 curGameId 对比判「等待玩家开始」） */
    setPhase("loading");
    /* 面板隐藏（19:06 张老师定：播放过程中统计/结算面板都不显示；
       新一局终局 onEnd 再刷新 stats） */
    setStats(null);
    setCountdown(null);
    setFace("smile");
    try {
      let data: ReplayData | undefined = dataCache.current.get(next.gameId);
      if (!data) {
        const res = await fetch(next.url, { cache: "no-store" });
        if (!res.ok) throw new Error("rep 加载失败");
        const raw = new Uint8Array(await res.arrayBuffer());
        const parsed = parseReplayData(raw, "evf");
        if (!parsed) throw new Error("rep 解析失败");
        data = parsed;
        dataCache.current.set(next.gameId, data);
        lastRepBytesRef.current = { gameId: next.gameId, buf: raw }; /* 试玩/下载免二次拉取 */
      }
      if (seq !== fetchSeq.current || !wrap.isConnected) return;
      /* 以 EVF 真实宽高为准同步级别/面板/radar 口径（seal 时 level 取当前 state.level，
         玩家切级别或 state 丢失时可能与 EVF 尺寸不一致）；等 React 把 <tbody>/<use>
         行列数更新到位（轮帧复核一致，最多 10 帧）再起播，杜绝行列与引擎 N 错位 */
      const realLv: VideoLevel = data.w === 8 && data.h === 8 ? "beg"
        : data.w === 16 && data.h === 16 ? "int"
        : data.w === 30 && data.h === 16 ? "exp" : next.level;
      setLevel(realLv);
      setBoardWh({ w: data.w, h: data.h });
      let tbody: HTMLTableSectionElement | null = null;
      for (let i = 0; i < 10; i++) {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        if (seq !== fetchSeq.current || !wrap.isConnected) return;
        const cand = wrap.querySelector<HTMLTableSectionElement>("tbody");
        const rr = cand ? cand.rows.length : 0;
        const cc = cand && rr > 0 ? cand.rows[0].cells.length : 0;
        const uses = wrap.querySelectorAll("svg.vecboard > use").length;
        if (cand && rr === data.h && cc === data.w && uses === data.w * data.h) {
          tbody = cand;
          break;
        }
      }
      if (!tbody || seq !== fetchSeq.current) throw new Error("棋盘行列同步超时");
      ensureGridNumSymbols(flopSvgRef.current);
      setFace("smile");
      engineRef.current = runReplay({
        wrap,
        tbody,
        rows: data.h,
        cols: data.w,
        data,
        startAt,
        symbolFor: symbolForMain,
        onEnd: () => {
          stopEngine();
          endedAtRef.current = Date.now(); /* 22:29 张老师定：倒计时 3 秒窗口起点 */
          setPhase("ended");
          setEndedCount((n) => n + 1); /* 旁观者看完一局（关注引导计数） */
          /* 后台「今日旁观」埋点（2026-11-30 张老师定「X局」口径＝看完才计，与此处同一信号）：
             sendBeacon 不阻塞终局收尾；未登录服务端跳过，落库失败静默 */
          try {
            navigator.sendBeacon("/api/track/watched", new Blob([JSON.stringify({ gameId: next.gameId })], { type: "application/json" }));
          } catch { /* 统计埋点尽力而为 */ }
          /* 结算面板恒显示（2026-11-30 00:17 张老师定「结算面板应一直显示，不受
             「数据统计」开关影响」）：stats 是结算面板（评级/雷达/预计/下一局按钮）
             的数据源，与左侧数据统计面板解耦——「数据统计」只控制左面板的行
             （练习页同口径：showStats 只管 paintStatPanel，gresult 从不看它）。
             此前绑在开关上，关了开关整块结算面板连「对局中/下一局」按钮一起消失 */
          if (lastStatsRef.current) setStats(lastStatsRef.current);
          /* 倒计时与自动连播由下方 pending/level 效果接管（候选可能要等
             下一个轮询才到——19:31 服务端选局后 onEnd 不再同步可判） */
        },
        onStats: (st) => {
          lastStatsRef.current = st;
          /* 续播存档（2026-11-29）：随引擎 ~100ms 节流的统计回调落进度——不另起
           * 定时器。只在播放中写（stopEngine 已清档，终局后引擎不在不会再触发） */
          if (playingGameIdRef.current === next.gameId && st.csec > 0 && st.csec < st.totalCsec) {
            writeResume(uid, next.gameId, st.csec);
          }
          /* LED 雷数：胜局清零（stats.won 引擎终态——flags 推算对自动补旗恒误判） */
          ledRender(ledMinesRef.current, st.won ? 0 : st.totalMines - st.flags);
          ledRender(ledTimeRef.current, Math.floor(st.csec / 100));
        },
        onFace: (k) => setFace(k),
      });
      cursorRef.current = wrap.querySelector<HTMLElement>(".replay_cursor");
      setPhase("playing");
    } catch {
      setPhase("waiting");
    } finally {
      playBusyRef.current = false;
    }
  }, [stopEngine, setFace, symbolForMain]);

  /* 等待态有候选即起播（候选由 feed 轮询送达；每次轮询候选对象身份更新，
     waiting 下逐轮重试起播） */
  useEffect(() => {
    if (phase === "waiting" && nextRep !== null) void playNext();
  }, [nextRep, phase, playNext]);

  /* 倒计时 tick：每秒递减，归零自动播下一局；hover「下一局」按钮时暂停
     （张老师 2026-11-27 定：提示消失、只能手动点击） */
  useEffect(() => {
    if (countdown === null) {
      if (countdownTimerRef.current !== null) {
        clearInterval(countdownTimerRef.current);
        countdownTimerRef.current = null;
      }
      return;
    }
    if (countdown <= 0) {
      setCountdown(null);
      void playNext();
      return;
    }
    countdownTimerRef.current = window.setInterval(() => {
      setCountdown((c) => {
        if (c === null) return null;
        if (c <= 1) return 0; // 归零：下一轮 effect 触发自动播
        return c - 1;
      });
    }, 1000);
    return () => {
      if (countdownTimerRef.current !== null) {
        clearInterval(countdownTimerRef.current);
        countdownTimerRef.current = null;
      }
    };
  }, [countdown, playNext]);

  /* 手动点「下一局」：回 waiting（面板随即隐藏，19:06 张老师定） */
  const onNextClick = useCallback(() => {
    if (countdownTimerRef.current !== null) {
      clearInterval(countdownTimerRef.current);
      countdownTimerRef.current = null;
    }
    setCountdown(null);
    setStats(null);
    setPhase("waiting");
  }, []);

  /* hover 下一局按钮（2026-11-27 14:25 张老师定）：倒计时停止并从按钮
     文本消失，只能手动点击。hover 后 countdown 恒置 null（onEnd 不再重启
     ——本轮 effect 依赖 countdown=null 清 interval；离开按钮也不恢复，
     直到下次 ended） */
  const onNextHover = useCallback((on: boolean) => {
    if (on) {
      hoverHoldRef.current = true; /* hover 保持：pending 不变不复活计时 */
      if (countdownTimerRef.current !== null) {
        clearInterval(countdownTimerRef.current);
        countdownTimerRef.current = null;
      }
      setCountdown(null);
    }
  }, []);

  /* ---- 试玩本局 / 下载录像（2026-12-01 张老师需求）----
     「试玩本局」＝**原地弹层**试玩：录像详情页全屏层同款试玩引擎（runPlayGame，
     17 期）——盘面锁定为本局布雷（boardStr 反推雷区，无重排无猜救回），纯娱乐
     局：不录事件流、不上传。首版「sessionStorage 交接 + window.open("/online")」
     跳页方案废弃（04:17 张老师 Safari 实报：新标签导入后盘面渲染异常；且跳页
     会打断旁观流），改本页弹层原地试玩。
     「下载录像」＝直接保存本局 rep 原始 EVF 文件（a[download]）。
     字节源优先 lastRepBytesRef 缓存（起播拉取时已存），未命中按 url 现拉。 */
  const [tryPlay, setTryPlay] = useState<{ id: string; data: ReplayData } | null>(null);
  const [wpNonce, setWpNonce] = useState(0); /* 弹层笑脸重开：+1 触发装配 effect 销毁重建 */
  /* 试玩弹层倍率（2026-12-01 张老师需求「1:1 复刻旁观时的尺寸」）：打开时取当前
     旁观棋盘的实时 zoom（zoomRef），滚轮可调（见下方 wpWheel effect）。
     之前按录像页全屏层口径（beg 2.6/int 1.15/exp 1）定死＋视口钳制——与旁观
     尺寸脱节，且 Safari 下弹层不居中（见 JSX 处 portal 注释）一并废弃 */
  const [wpZoom, setWpZoom] = useState(1);
  const wpAccRef = useRef(0); /* 滚轮滚动量累加（100px 一档，与旁观棋盘 wheelZoom 同口径） */
  const tryPlayRef = useRef(false); /* 旁观滚轮缩放的弹层让位闸（见 onWheel 处防御） */
  useEffect(() => { tryPlayRef.current = !!tryPlay; }, [tryPlay]);

  const repFileName = useCallback((g: { gameId: string; level: VideoLevel }) => {
    const lv = (LEVEL_NAMES as Record<string, string>)[g.level] ?? g.level;
    const safe = host.name.replace(/[\\/:*?"<>|\s]+/g, "_");
    return `旁观_${safe}_${lv}_${g.gameId}.evf`;
  }, [host.name]);

  const repBytesOf = useCallback(async (g: { gameId: string; url: string }): Promise<Uint8Array | null> => {
    if (lastRepBytesRef.current?.gameId === g.gameId) return lastRepBytesRef.current.buf;
    try {
      const res = await fetch(g.url, { cache: "no-store" });
      if (!res.ok) return null;
      const buf = new Uint8Array(await res.arrayBuffer());
      lastRepBytesRef.current = { gameId: g.gameId, buf };
      return buf;
    } catch {
      return null;
    }
  }, []);

  const onTryPlay = useCallback(async () => {
    const g = lastGame;
    if (!g) return;
    /* 解析结果直接复用回放缓存（dataCache 与回放引擎同一份）——repBytesRef
       里多半已有原始字节，命中免二次拉取 */
    let data = dataCache.current.get(g.gameId);
    if (!data) {
      const buf = await repBytesOf(g);
      if (!buf) return;
      const parsed = parseReplayData(buf, "evf");
      if (!parsed) return;
      data = parsed;
      dataCache.current.set(g.gameId, data);
    }
    /* 默认倍率＝当前旁观棋盘 zoom（1:1 复刻，张老师 05:1x 定）；重开同一弹层
       （wpNonce）不动倍率，滚轮调过的保持 */
    if (!tryPlay) setWpZoom(+Math.max(0.5, Math.min(3, zoomRef.current || 1)).toFixed(2));
    setTryPlay({ id: g.gameId, data });
  }, [lastGame, repBytesOf]);

  const closeTryPlay = useCallback(() => setTryPlay(null), []);

  const onDownloadRep = useCallback(async () => {
    const g = lastGame;
    if (!g) return;
    const buf = await repBytesOf(g);
    if (!buf) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([buf as unknown as BlobPart], { type: "application/octet-stream" }));
    a.download = repFileName(g);
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }, [lastGame, repBytesOf, repFileName]);

  /* 快捷键的具体绑定在下方 showEnd/canNext 声明之后（TDZ：依赖数组渲染期即求值） */

  useEffect(() => () => {
    fetchSeq.current++;
    stopEngine();
    if (countdownTimerRef.current !== null) clearInterval(countdownTimerRef.current);
  }, [stopEngine]);


  /* 旁观活跃值采集（2026-11-30 张老师定：旁观也和看录像一样记活跃值，但**需要去重**——
     同时开 3 个直播一分钟也只记 1 点；自己旁观自己不计）。
     口径：**玩家在练习中**（live && !stopped && !denied——有得看）且页面在屏幕上可见
     （visibilityState==="visible"，**不要求焦点**——2026-11-30 13:25 张老师定：小号浏览器放另一块
     屏幕上旁观、焦点在主屏别的窗口，页面完全可见就该计；此前要求 hasFocus 把这种整段排除了）。
     ⚠️ 12:59 张老师报「小号旁观几分钟无『已观看x分钟』」根因＝首版只认「引擎在播」：
     旁观的真实形态是「盯『对局中 xx%』等玩家打完 + 偶尔回放封口局」，回放只是局间片段，
     玩家一局几分钟里观众端引擎几乎不播（实测 70s 内 playing 占比 0）——按「引擎在播」
     计等于「只有看回放才算旁观」。改为「有得看」即计：玩家停止/离线/被拒三态不计。
     记账粒度＝全局分钟序号 minute=floor(unix_sec/60)：本分钟内有效观看累计 ≥ 45 秒
     才算「看满了这一分钟」→ 记该 minute（45 容忍短暂失焦/切标签页；无效 >15s 不记）。
     ⚠️ 计时器**不随 state 重建**：用 ref 镜像、tick 内实时判，跨局连续累计。
     去重两层（任一层失效另一层兜底）：
     ① localStorage 键 live_watch_min_<观众uid> 存最近 3 个已记分钟序号——同一账号的别的
        标签页/本页 StrictMode 双挂载先查到已记就不上报，跨标签页去重；
     ② 服务端 (user_id, minute) 主键 INSERT IGNORE 幂等（多设备/绕过客户端也只落 1 行）。
     只在登录态挂计时；viewerId===uid（自己旁观自己）不挂，零请求。 */
  const watchableRef = useRef(false);
  useEffect(() => { watchableRef.current = live && !stopped && !denied; }, [live, stopped, denied]);
  useEffect(() => {
    // 自己旁观自己不计（2026-11-30 张老师定）：主闸在此，不挂计时器零请求；服务端 host===uid 兜底
    if (!loggedIn || !viewerId || viewerId === uid) return;
    /* 跨标签页去重：读/写 localStorage 已记分钟集合（只保留最近 3 个，键值极小） */
    const MIN_KEY = `live_watch_min_${viewerId}`;
    const readSeen = (): number[] => {
      try {
        const v = JSON.parse(localStorage.getItem(MIN_KEY) ?? "[]") as unknown;
        return Array.isArray(v) ? v.filter((x): x is number => Number.isSafeInteger(x) && x > 0) : [];
      } catch { return []; }
    };
    const markSeen = (minute: number) => {
      try {
        const next = [...readSeen().filter((x) => x >= minute - 2), minute].sort((a, b) => a - b).slice(-3);
        localStorage.setItem(MIN_KEY, JSON.stringify(next));
      } catch { /* 隐私模式 */ }
    };
    let curMinute = 0; // 当前正在累计的分钟序号
    let accMs = 0; // curMinute 内有效观看累计毫秒
    let lastTs = 0; // 上次 tick 时间戳
    const flushMinute = (minute: number) => {
      if (minute <= 0 || accMs < 45_000) return;
      /* 已观看分钟数（「已观看x分钟，活跃值+N」的 x）：本分钟前台看满即计——
         不管下面去重闸是否放行，观众确实看满了这一分钟 */
      setWatchedMin((m) => m + 1);
      if (readSeen().includes(minute)) return; // ① 别的标签页已记
      markSeen(minute);
      /* 活跃值 N（2026-11-30 张老师定「N=已上报分钟数」）：过了客户端去重闸并真实
         发出上报的分钟数——与落库口径一致（别页已记/自己看自己不计），不虚报。
         用 fetch keepalive 而非 sendBeacon：要读响应里的 capped（每日封顶 300）置徽标
         封顶态；服务端 ±10 分钟时钟偏移拒绝属极端边角，忽略 */
      setActGained((n) => n + 1);
      fetch("/api/track/live-watch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ minute, host: uid }),
        keepalive: true,
      })
        .then((r) => r.json())
        .then((j: { capped?: boolean }) => { if (j?.capped) setCapReached(true); })
        .catch(() => { /* 统计埋点尽力而为 */ });
    };
    /* 前台判定（2026-11-30 13:25 张老师定「判断页面在屏幕上可见，不一定要焦点」）：
       只看 visibilityState——标签页在前台且窗口未最小化即算可见。此前还要求 hasFocus()，
       把「小号浏览器放另一块屏幕上旁观、焦点在主屏别的窗口」整段排除掉了（张老师实测
       几分钟不累计）。⚠️ 代价：浏览器不检测遮挡，同屏被别的窗口完全盖住仍可能 visible——
       用多屏可见换来的，张老师拍板。每秒 tick 实时判，切后台/最小化/玩家停止离线被拒
       的那几秒不计入 accMs。⚠️ 与「正在练习」通知（visible && hasFocus）口径**有意不同**，
       别为了「统一」改回去 */
    const isFront = () => document.visibilityState === "visible";
    const tick = () => {
      const now = Date.now();
      const dt = lastTs ? Math.min(now - lastTs, 1500) : 0; // 单次 tick 最多记 1.5s（休眠唤醒防跳变）
      lastTs = now;
      if (!watchableRef.current || !isFront()) return;
      const minute = Math.floor(now / 60000);
      if (minute !== curMinute) {
        // 分钟边界：先结算上一分钟（看满了才记），再开新桶
        flushMinute(curMinute);
        curMinute = minute;
        accMs = 0;
      }
      accMs += dt;
    };
    curMinute = Math.floor(Date.now() / 60000);
    const timer = window.setInterval(tick, 1000);
    return () => {
      // 卸载：本分钟未看满不记（与录像观看「不足 1 分钟不上报」同口径）
      window.clearInterval(timer);
    };
  }, [loggedIn, uid, viewerId]);

  /* 级别状态（起播时随录像切换，见 playNext）：驱动棋盘尺寸/级别切换。
     空白棋盘跟随玩家当前所练级别（2026-11-30 张老师报）：仅非播放/非起播中/
     非终局定格态（phase !== "ended"）时把空白盘切到玩家当前级别——终局面板展示
     期间绝不因玩家下一局切级别而洗掉刚播完定格的棋盘。
     ⚠️ 只在 engineRef 为空时生效：引擎在播时 tbody 行列必须与 runReplay 起播
     时的 rows/cols 一致，中途改尺寸会让引擎的 cellTd 索引越界 */
  useEffect(() => {
    if (hostLevel && !engineRef.current && !playBusyRef.current && phase !== "ended") {
      setLevel(hostLevel);
      const d = BOARD_SIZE[hostLevel] ?? BOARD_SIZE.beg;
      setBoardWh({ w: d.x, h: d.y });
    }
  }, [hostLevel, phase]);

  /* 等待态计数条对齐练习页新局：雷数 LED 显示当前级别初始雷数（10/40/99）、计时归零
     （此前恒 000，直到 onStats 首次回调才更新） */
  useEffect(() => {
    if (phase !== "waiting" || engineRef.current) return;
    ledRender(ledMinesRef.current, LEVEL_MINES[level] ?? LEVEL_MINES.beg);
    ledRender(ledTimeRef.current, 0);
  }, [level, phase]);

  useEffect(() => {
    levelRef.current = level;
    let z = readZoom(level);
    /* 非全屏切级别兜底 1.71（2026-11-30 13:03 张老师定「只要是非全屏模式，每次切换
       级别、都应保证显示比例不低于 1.71」）：记忆倍率可能来自全屏态手动缩小后的落盘
       （如 0.6x），或练习页继承的小比例——切级别是「换盘重摆」的时机，统一抬到下限。
       ⚠️ 非全屏才抬：全屏态下玩家刚手动调过的小比例不应被切级别打断 */
    const nativeFs = document.fullscreenElement === rootRef.current;
    if (!nativeFs && !webFsRef.current) z = Math.max(z, MIN_WINDOW_ZOOM);
    setZoom(z);
    zoomRef.current = z;
  }, [level]);

  useEffect(() => {
    /* deps 带 stopped（2026-11-27 18:39 张老师定）：玩家停止→返回后观看树
       整棵重建（gwrap 新元素），zoom/level 未变 effect 不会自己重跑——
       挂 stopped 变化强制重放记忆倍率，游戏区域保持此前比例不回默认 */
    const gw = gwrapRef.current;
    if (!gw) return;
    gw.style.zoom = String(zoom);
    /* 非全屏「不超出主板块」收档（2026-12-01 张老师定「移动版进入旁观页，应保证
       游戏区域不超出主板块边缘；横屏时保持游戏边缘显示（类似初级和中级那样）」）：
       全屏态边界本就是 root（滚轮 overflowPx 已拦），不动；窗口态先按期望值落位
       再实量溢出——银框越出主板块 .box 内容内边界或视口底则逐档收到不溢出
       （resetZoomToBest 收档同款口径）。桌面 fit≥1.71 时本收档是空转（行为零变化）；
       移动端无滚轮，进页/切级别/旋转/观看树重建全走这里收口 */
    const nativeFs = document.fullscreenElement === rootRef.current;
    if (nativeFs || webFsRef.current) return;
    const bound = boundHost();
    let z = zoom;
    let guard = 0;
    while (overflowPx(bound) > 0 && z > 0.51 && guard++ < 30) {
      z = Math.max(0.5, +(z - 0.1).toFixed(2));
      zoomRef.current = z;
      gw.style.zoom = String(z);
    }
    if (z !== zoom) setZoom(z);
  }, [zoom, level, stopped, boundHost, overflowPx]);

  /* 旋转/缩窗后重收口（2026-12-01 张老师定「横屏时保持游戏边缘显示」）：
     横竖切换、软键盘/地址栏伸缩后可用域变化，只收不放——超出即逐档收到
     不溢出（与进场收档同口径）；放大不自动跟，避免打扰手动调过的比例 */
  useEffect(() => {
    const reclamp = () => {
      const gw = gwrapRef.current;
      if (!gw) return;
      if (document.fullscreenElement === rootRef.current || webFsRef.current) return;
      if (overflowPx(boundHost()) <= 0) return;
      let z = zoomRef.current;
      let guard = 0;
      while (overflowPx(boundHost()) > 0 && z > 0.51 && guard++ < 30) {
        z = Math.max(0.5, +(z - 0.1).toFixed(2));
        zoomRef.current = z;
        gw.style.zoom = String(z);
      }
      setZoom(z);
    };
    const onRe = () => requestAnimationFrame(reclamp);
    window.addEventListener("resize", onRe);
    window.addEventListener("orientationchange", onRe);
    return () => {
      window.removeEventListener("resize", onRe);
      window.removeEventListener("orientationchange", onRe);
    };
  }, [boundHost, overflowPx]);

  /* 终局面板定位（2026-11-27 13:18 报障根修 / 13:26+13:29 定稿）：
     **与练习页复用同一套布局逻辑**（syncReportZoom/sideFit/placeSide 的
     观看页移植）——
     · 侧位：面板 zoom 与游戏倍率同步（zoomCur，>1.5 时以棋盘高封顶），
       再按侧空/视口高/数据面板高线性收缩；左面板右缘贴银框左−14、
       右面板左缘贴银框右+14、顶与银框对齐；坐标 = 渲染域 ÷ pz ÷ 面板 zoom。
     · 侧位放不下 → 整组搬进 #gr_modal 遮罩卡片居中（enterMask 口径——DOM
       搬家不重建，雷达/按钮/倒计时不丢；进遮罩清 inline 定位与缩放，点遮罩
       空白收卡片、面板搬回 game_area）。
     **侧空按视口量（2026-11-28 00:06 张老师定「面板应该是浮动的，不受主板块
       限制，和练习页逻辑一致」）**：面板挂 #game_area 但 left 可为负、溢出
       .box 浮到视口两侧——练习页 sideFit 逐字口径 `gw.left - 12 - 14` /
       `innerWidth - gw.right - 12 - 14`。此前误按「game_area 内余量」判侧空
       （#page.main 限宽 960，高级盘几乎占满 → 宽屏也恒走遮罩）。
     阈值同练习页：≥960 且两面板侧位渲染宽都 ≥120px，否则遮罩。
     依赖 [phase, stats, zoom, level] 重摆 + 120ms 二次复核（雷达异步落地） */
  const modalHostRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const ga = gameAreaRef.current;
    const gr = gwrapRef.current;
    const rep = reportRef.current;
    const res = resultRef.current;
    if (!ga || !gr || !rep || !res) return;
    if (phase !== "ended" || !stats) {
      /* 非终局（含播放中——19:06 张老师定面板隐藏）或无数据：收遮罩、
         面板归位清缩放（状态切换时 effect 重跑自然清） */
      const host = modalHostRef.current;
      if (host && !host.hidden) host.hidden = true;
      if (rep.parentElement !== ga && rep.parentElement !== null) ga.appendChild(rep);
      if (res.parentElement !== ga && res.parentElement !== null) ga.appendChild(res);
      rep.style.zoom = "";
      res.style.zoom = "";
      rep.style.visibility = "";
      res.style.visibility = "";
      return;
    }
    /* 进遮罩（enterMask 口径）：建宿主（首次）、面板搬进卡片、清 inline 定位
       与缩放，卡片 flex 接管 */
    const enterMask = () => {
      let host = modalHostRef.current;
      if (!host) {
        const h = document.createElement("div");
        h.id = "gr_modal";
        h.innerHTML = '<div class="grm_card"><div class="grm_slot" id="lv_grm_result"></div><div class="grm_slot" id="lv_grm_stats"></div></div>';
        document.body.appendChild(h);
        modalHostRef.current = h;
        /* 点遮罩空白收卡片：面板搬回 game_area 并隐藏（裸露在 game_area
           左上角会盖住棋盘——下次 place() 侧位/遮罩判定时再恢复显示） */
        h.addEventListener("click", (e) => {
          if (e.target !== h) return;
          h.hidden = true;
          ga.appendChild(res);
          ga.appendChild(rep);
          res.style.visibility = "hidden";
          rep.style.visibility = "hidden";
        });
        host = h;
      }
      host.hidden = false;
      rep.style.left = "";
      rep.style.top = "";
      rep.style.zoom = "";
      res.style.left = "";
      res.style.top = "";
      res.style.zoom = "";
      rep.style.visibility = "";
      res.style.visibility = "";
      host.querySelector("#lv_grm_result")?.appendChild(res);
      host.querySelector("#lv_grm_stats")?.appendChild(rep);
    };
    const place = () => {
      /* 已脱离文档（玩家停止切引导页——观看树被 React 替换，闭包里的
         ga/gr/rep/res 全成 detached 节点）时绝不再摆：否则 ESC 退出全屏
         触发 fullscreenchange → repl → place() 会把 detached 面板重新
         挂进新建的 #gr_modal，遮罩和结算面板「复活」在引导页上
         （2026-11-27 18:20 张老师报障根因） */
      if (!ga.isConnected || !gr.isConnected || !rep.isConnected || !res.isConnected) return;
      const gw = screenRect(gr);
      const gaR = screenRect(ga);
      /* 布局未就绪守卫（2026-11-27 22:29 张老师报 Safari 误进遮罩）：矩形
         尺寸还没量出来（字体/雷达落地前的瞬态）时不下判定——等重测链补测，
         一次误判会把面板锁死在遮罩里（ended 后无其他重摆触发） */
      if (gw.width < 40 || ga.clientWidth < 40) return;
      const pz = 1; /* #page 在 ≥960 恒 1（窄屏走遮罩，不进侧位路径） */
      const zGame = zoomRef.current;
      /* 窄屏恒遮罩（练习页 mqPanelDesktop 同口径）：.show 只在 ≥960 生效，
         窄屏面板 display:none 量不出，不进侧位路径 */
      if (!window.matchMedia("(min-width: 960px)").matches) {
        enterMask();
        return;
      }
      /* 面板先归位 game_area 再量：挂遮罩卡片时被 flex 拉伸（结算面板
         width:100%），量出的不是自然尺寸。同一任务内搬→量→判定→再落位，
         无中间帧闪烁 */
      if (rep.parentElement !== ga) ga.appendChild(rep);
      if (res.parentElement !== ga) ga.appendChild(res);
      rep.style.visibility = "";
      res.style.visibility = "";
      /* 1x 自然尺寸（练习页 panelNatural 口径：zoom 归 1 再量，每轮重量） */
      const measure = (p: HTMLElement) => {
        const saveZ = p.style.zoom;
        p.style.zoom = "";
        /* 布局宽高（非屏幕渲染宽）：offsetWidth/Height 两引擎一致恒为布局值，
           与 WebKit 的 rect 口径差异无关——见 screenRect 注释 */
        const r = { w: p.offsetWidth, h: p.offsetHeight };
        p.style.zoom = saveZ;
        return r;
      };
      const baseRep = measure(rep);
      const baseRes = measure(res);
      /* 「数据统计」关＝左面板不显示（2026-11-30 00:17 张老师定结算面板不受开关
         影响）：练习页 syncReportZoom 口径——只对**要显示的**面板做 fit 与阈值
         判定（wantStats ? sideFit(...) : null），数据面板不在则结算面板高度
         不封顶。此前两面板无条件参与：左面板 display:none 量出 0 → 渲染宽 0
         <120 → 恒判「侧位放不下」进遮罩，结算面板明明侧位够宽也被居中 */
      const wantStats = settings?.stats !== false;
      /* sideFit（练习页逐字口径）：naturalZ＝游戏倍率（面板与游戏同步缩放），
         大倍率高盘时以「面板高＝棋盘渲染高」封顶；侧空按**视口**量（视口缘
         12 + 面板间隙 14）、视口高再线性收缩。maxRenderedH＝渲染高上限 */
      const sideFit = (b: { w: number; h: number }, availSide: number, maxRenderedH?: number) => {
        const gameCapH = zGame > 1.5 && gw.height > 1 ? gw.height / (b.h * pz) : 2.5;
        const naturalZ = Math.max(0.3, Math.min(zGame, gameCapH, 2.5));
        const sideCap = b.w > 1 ? availSide / (b.w * pz) : 2.5;
        const hCap = b.h > 1 ? (window.innerHeight - 12 - gw.top) / (b.h * pz) : 2.5;
        const hMax = maxRenderedH != null && b.h > 1 ? maxRenderedH / (b.h * pz) : 2.5;
        const z = Math.max(0.25, Math.min(naturalZ, sideCap, hCap, hMax));
        return { z, renderedW: b.w * z * pz };
      };
      /* 侧空按视口量（练习页 sideFit 逐字）——面板浮动到主板块之外 */
      const availLeft = gw.left - 12 - 14;
      const availRight = window.innerWidth - gw.right - 12 - 14;
      const statsFit = wantStats ? sideFit(baseRep, availLeft) : null;
      /* 结算面板渲染高封顶＝数据面板渲染高（练习页 2026-10-19 口径）；数据面板
         没显示（统计开关关）则不设限 */
      const resultMaxH = statsFit && baseRep.h > 1 ? statsFit.z * baseRep.h * pz : undefined;
      const resultFit = sideFit(baseRes, availRight, resultMaxH);
      /* 阈值判定（练习页 PANEL_MIN_W 同值）：任一**要显示的**面板按侧位公式摆出来
         都不到 120px 渲染宽 → 侧位没有意义，转遮罩 */
      if ((statsFit && statsFit.renderedW < 120) || resultFit.renderedW < 120) {
        enterMask();
        return;
      }
      /* 侧位路径：面板在 game_area（上面已归位）、遮罩隐藏 */
      if (modalHostRef.current && !modalHostRef.current.hidden) modalHostRef.current.hidden = true;
      /* placeSide（练习页逐字口径）：put 后底部越出视口按高度比再压一档；
         返回实际生效 zoom（末段兜底收缩后可能 < 入参，结算封顶要用它） */
      const placeSide = (panel: HTMLElement, side: "left" | "right", baseW: number, z: number): number => {
        const put = (zz: number) => {
          const t = (v: number) => v / pz / zz;
          panel.style.zoom = String(zz);
          panel.style.top = t(gw.top - gaR.top) + "px";
          panel.style.left = side === "left"
            ? t(gw.left - gaR.left - 14) - baseW + "px"
            : t(gw.right - gaR.left + 14) + "px";
        };
        put(z);
        let zFinal = z;
        const now = screenRect(panel);
        if (now.bottom > window.innerHeight - 8 && now.height > 1) {
          zFinal = Math.max(0.25, z * ((window.innerHeight - 8 - now.top) / now.height));
          put(zFinal);
        }
        return zFinal;
      };
      /* 数据面板先摆，拿实际生效 zoom 给结算封顶（数据面板被底部兜底压过时
         封顶偏松，结算仍可能高过数据——练习页 9566 行口径）。数据面板不在
         （统计开关关）则跳过、结算不封顶（练习页 statsZFinal=null 分支） */
      let statsZFinal: number | null = null;
      if (statsFit) statsZFinal = placeSide(rep, "left", baseRep.w, statsFit.z);
      const capH = statsZFinal != null ? statsZFinal * baseRep.h * pz : resultMaxH;
      const zCap = capH != null && baseRes.h > 1 ? capH / (baseRes.h * pz) : 2.5;
      const zResult = Math.max(0.25, Math.min(resultFit.z, zCap));
      placeSide(res, "right", baseRes.w, zResult);
    };
    requestAnimationFrame(place);
    /* 面板内容尺寸可能异步变化（雷达 React root 落地）——阶梯重测：
       Safari 布局收敛慢（22:29 张老师报「侧位明明够宽却进遮罩」），一次
       瞬态误判即锁死——多档补测让侧位/遮罩判定随布局稳定自动纠正 */
    const retries = [150, 400, 900, 1500, 2500].map((ms) => window.setTimeout(() => requestAnimationFrame(place), ms));
    document.fonts?.ready.then(() => requestAnimationFrame(place)).catch(() => {});
    /* 全屏切换/窗口变化重摆（2026-11-27 13:46 张老师报障：进原生全屏后棋盘
       布局变了（fullscreenElement 铺满视口+gwrap 重定位），place() 不重跑
       → 面板停在窗口态坐标盖住棋盘。练习页 fullscreenchange 同口径重算） */
    const repl = () => requestAnimationFrame(place);
    window.addEventListener("resize", repl);
    document.addEventListener("fullscreenchange", repl);
    return () => {
      for (const t of retries) window.clearTimeout(t);
      window.removeEventListener("resize", repl);
      document.removeEventListener("fullscreenchange", repl);
      /* 卸载：面板搬回 game_area、遮罩摘除（组件卸载时 gr_modal 一并清）。
         面板的直接父是卡片里的槽节点（#lv_grm_*），判归属用 host.contains */
      const host = modalHostRef.current;
      if (host) {
        if (host.contains(rep)) ga.appendChild(rep);
        if (host.contains(res)) ga.appendChild(res);
        rep.style.visibility = "";
        res.style.visibility = "";
        host.remove();
        modalHostRef.current = null;
      }
    };
    /* settings?.stats 入依赖（2026-11-30）：ended 态下切「数据统计」开关要重摆
       ——开→关：左面板撤下，结算面板高度封顶解除、侧位/遮罩重新判定（练习页
       关统计后 syncReportZoom 同口径）；关→开：左面板回来重新 fit */
  }, [phase, stats, zoom, level, settings?.stats]);

  /* 滚轮缩放：放大以「不撑出可滚距离」为界（窗口态＝页面不出滚动条；两种
     全屏＝不超出全屏宿主）。判据与「退出全屏重置」resetZoomToBest 同源
     （boundHost/overflowPx）。监听挂 document：结算面板进遮罩后搬到 body，
     滚轮不再冒泡经过 root，也要能缩放 */
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const onWheel = (e: WheelEvent) => {
      if (!settingsRef.current?.wheelZoom) return;
      /* 试玩弹层开着时旁观缩放全面让位（防御：弹层盖满视口，正常路径 target
         不在 root 本就早退——双保险防全屏等边缘形态下滚轮串台，2026-12-01） */
      if (tryPlayRef.current) return;
      const target = e.target;
      const nativeFs = document.fullscreenElement === root;
      const inRoot = target instanceof Node && root.contains(target);
      const inModal = target instanceof Node && !!modalHostRef.current?.contains(target);
      if (!nativeFs && !inRoot && !inModal) return;
      e.preventDefault();
      wheelAcc.current += e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1);
      let steps = Math.trunc(wheelAcc.current / 100);
      if (steps === 0) return;
      if (Math.abs(steps) > 5) {
        steps = Math.sign(steps) * 5;
        wheelAcc.current = 0;
      } else {
        wheelAcc.current -= steps * 100;
      }
      const prevZ = zoomRef.current;
      let nz = Math.max(0.5, Math.min(2.5, prevZ - steps * 0.1));
      const gwrap = gwrapRef.current;
      /* 放大试放回滚（2026-11-30 修正）：先把 nz 写进 DOM 再量——溢出是按
         「应用后的布局」算的，先量当前态会恒放行（当前态本就不溢出），
         老代码「先量后放」实际拦不住放大，正是窗口态滚轮一直能撑破的根因。
         缩小恒放行不试 */
      if (nz > prevZ && gwrap) {
        gwrap.style.zoom = String(nz);
        if (overflowPx(boundHost()) > 0) {
          gwrap.style.zoom = String(prevZ);
          nz = prevZ;
        }
      }
      setZoom(nz);
      zoomRef.current = nz;
      if (wheelTimer.current !== null) clearTimeout(wheelTimer.current);
      wheelTimer.current = window.setTimeout(() => {
        writeZoom(levelRef.current ?? "beg", zoomRef.current);
      }, 320);
    };
    document.addEventListener("wheel", onWheel, { passive: false, capture: true });
    return () => {
      document.removeEventListener("wheel", onWheel, true);
      if (wheelTimer.current !== null) clearTimeout(wheelTimer.current);
    };
  }, [boundHost, overflowPx]);

  /* 网页全屏形态切换（练习页 setWebFs 口径）：只管类开关，被全屏按钮/
     开关关闭路径调用——声明已上移至 feed 轮询前（stopped 分支调用） */

  /* 全屏按钮（2026-11-27 13:39 张老师定，练习页 fsBtn 同口径）：
     · 网页全屏开关关（默认）→ 走**原生独占显示器全屏**（Fullscreen API）；
     · 开关开 → 点按钮才进网页全屏（op-webfs）。
     退出对称：原生全屏中点按钮＝exitFullscreen；网页全屏中点按钮＝关形态 */
  const onFsBtn = useCallback(() => {
    const s = settingsRef.current;
    const webFsPref = s?.webFullscreen === true;
    /* 原生全屏中且宿主是本组件 → 退出原生（全屏中点按钮的默认语义） */
    if (document.fullscreenElement === rootRef.current) {
      document.exitFullscreen();
      return;
    }
    if (webFs) {
      /* 当前在网页全屏态（开关开着进来的）→ 点按钮退出网页全屏 */
      applyWebFs(false);
      return;
    }
    if (webFsPref) {
      applyWebFs(true);
      return;
    }
    /* 默认：原生独占全屏（失败静默——无手势/权限被拒等） */
    const p = rootRef.current?.requestFullscreen();
    if (p && typeof p.catch === "function") p.catch(() => {});
  }, [webFs, applyWebFs]);

  const updateSettings = useCallback((patch: Partial<LiveSettings>) => {
    setSettings((prev) => {
      if (!prev) return prev;
      const next = { ...prev, ...patch };
      writeSettings(next);
      settingsRef.current = next;
      if (patch.sndFb !== undefined) setReplaySndForLive(next.sndFb);
      /* 「数据统计」开关（2026-11-30 00:17 张老师定）：只管左侧数据统计面板
         （.greport 的行，渲染处看 settings.stats）。结算面板、stats、phase、
         倒计时一概不动——此前关开关会 setStats(null)+ended→waiting，整块结算
         面板连同「对局中/下一局」按钮一起消失 */
      return next;
    });
    if (patch.webFullscreen === false && webFs) {
      /* 关掉开关时正处网页全屏态 → 立即退出（练习页口径：玩家找不到出口）；
         打开开关**只改按钮行为**，不立即进全屏（2026-11-27 13:39 张老师定） */
      applyWebFs(false);
    }
  }, [applyWebFs, webFs]);

  const onZoomRange = useCallback((v: number) => {
    const nz = Math.max(0.5, Math.min(2.5, v));
    setZoom(nz);
    zoomRef.current = nz;
    writeZoom(levelRef.current ?? "beg", nz);
  }, []);

  useEffect(() => {
    if (!settingsOpen) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (t instanceof Element && (t.closest(".live_gsettings") || t.closest("#btn_settings"))) return;
      setSettingsOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSettingsOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [settingsOpen]);

  const s = settings;
  /* 面板只在终局态显示（2026-11-27 19:06 张老师定：播放过程中统计/结算
     面板都隐藏——收回 18:39 的「持续可见」口径） */
  const statRows: [string, string, string][] | null = stats && phase === "ended"
    ? (() => {
        const rows: [string, string, string][] = statsRows({
          t: stats.ms / 1000,
          board3bv: stats.board3bv,
          solvedBv: stats.solvedBv,
          solvedOps: stats.solvedOps,
          totalOps: stats.totalOps,
          solvedIsls: stats.solvedIsls,
          totalIsls: stats.totalIsls,
          clLeft: stats.clLeft,
          clRight: stats.clRight,
          clDouble: stats.clDouble,
          ce: stats.ce,
          pathPx: stats.path,
          crossings: stats.cp,
          flags: stats.flags,
          ln: level === "beg" ? 1 : level === "int" ? 2 : 3,
        } satisfies StatsRowSource);
        /* 练习页同口径（2026-12-08 张老师定）：DOMS 行直接剔除，不显示 "*" */
        const di = rows.findIndex((r) => r[0] === "DOMS");
        if (di >= 0) rows.splice(di, 1);
        return rows;
      })()
    : null;
  /* 结算雷达与评级（练习页终局口径）；面板只在 ended 态显示 */
  const showEnd = phase === "ended" && !!stats;
  const radarPts = showEnd && stats ? liveRadarPoints(stats, level, false, metricDists) : null;
  const perfGrade = radarPts ? radarOverall(radarPts) : "?";
  /* 是否有待播候选（服务端决策结果，19:31 张老师定单条下发） */
  const hasPending = nextRep !== null;
  /* 下一局亮起计时的辅助 ref（见下方 effect：hover 保持/新一轮判定） */
  const prevPendingRef = useRef(false);
  const hoverHoldRef = useRef(false);
  /* 鼠标此刻是否在结算面板区域内（2026-12-01 张老师定「鼠标在结算面板区域内
     移动就停止倒计时，只能手动进入下一局」）：panel 内 enter/move 置 true、
     leave 置 false——计数启动 effect 里据此拦住「hover 期间候选到达」的自动
     重启；配合 hoverHoldRef（本计过一轮停过即整轮手动）
   *
   * ⚠️ 「面板撞上鼠标」不算悬停（2026-12-04 张老师报「网页全屏的状态下不能
   * 倒计时自动下一局，每次都要手动点」根修）：网页全屏时布局是「统计面板 |
   * 棋盘铺满 | 结算面板」三块横向顶满，结算面板紧贴棋盘右缘（+14px）——观众
   * 点完全屏/调完倍率鼠标正停在棋盘右半边，一局放完面板**凭空出现在鼠标底下**，
   * 浏览器随即补派 mouseenter/mousemove → 首版（12-01）onMouseEnter 直接置
   * panelHoverRef+hoverHoldRef → 倒计时被拦、只能手动。窗口态面板离棋盘远，
   * 鼠标不常落在那儿，所以只有全屏态「每次都要手动点」。
   * 判据：面板进入可见态时对鼠标位置拍快照（panelBornMouseRef），面板内
   * mousemove 与快照比——位移 < PANEL_HOVER_MOVE_PX 视为「面板自己撞上来」
   * 不置位；真动过才算主动悬停（12-01 语义不变）。enter 不再直接置位 */
  const panelHoverRef = useRef(false);
  const panelBornMouseRef = useRef<{ x: number; y: number } | null>(null);
  const lastMouseRef = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const onMove = (e: MouseEvent) => { lastMouseRef.current = { x: e.clientX, y: e.clientY }; };
    window.addEventListener("mousemove", onMove, { passive: true });
    return () => window.removeEventListener("mousemove", onMove);
  }, []);
  /* 面板出现时拍快照：phase 进 ended 的那一拍记下此刻鼠标坐标（place() 的
   * 阶梯重测会多次搬动面板，快照只拍一次——以首次进入 ended 为准） */
  useEffect(() => {
    if (phase === "ended") panelBornMouseRef.current = lastMouseRef.current ? { ...lastMouseRef.current } : null;
  }, [phase]);
  /* 面板内移动：与快照比位移。够大＝主动悬停（置位 + 停表）；不够大＝面板
   * 撞上来/手抖，不置位。已置位后不再比较（本轮恒手动，与 12-01 一致） */
  const onPanelMove = useCallback((e: React.MouseEvent) => {
    if (panelHoverRef.current) return;
    const born = panelBornMouseRef.current;
    if (born) {
      const dx = e.clientX - born.x, dy = e.clientY - born.y;
      if (dx * dx + dy * dy < PANEL_HOVER_MOVE_PX * PANEL_HOVER_MOVE_PX) return;
    }
    panelHoverRef.current = true;
    onNextHover(true);
  }, [onNextHover]);
  const onPanelLeave = useCallback(() => { panelHoverRef.current = false; }, []);
  /* ended 态下候选到达（2026-11-27 14:54 张老师报：玩家打完新一局「下一局」
     亮起但没有倒计时）。口径：**按钮亮起即开始计时**——统一 N=3 秒
     （21:44 张老师定：原「短踩雷局<15% 3 秒、其余 5 秒」的两档收并，5 秒偏长）；
     hover 停过的同轮不复活，候选出现＝新一轮重启。候选可能晚于 onEnd 才到
     （服务端选局走轮询），统一在此启动倒计时 */
  useEffect(() => {
    if (phase !== "ended") { prevPendingRef.current = hasPending; return; }
    if (hasPending !== prevPendingRef.current) hoverHoldRef.current = false; /* 新一轮 */
    prevPendingRef.current = hasPending;
    if (!hasPending) return;
    if (hoverHoldRef.current) return; /* hover 保持手动 */
    if (panelHoverRef.current) return; /* 鼠标仍在结算面板内＝手动模式（2026-12-01 张老师定） */
    if (countdown !== null) return; /* 已在计时 */
    /* 倒计时窗口规则（2026-11-27 22:29 张老师定）：上一录像放完 ≤3s 内候选
       到达 → 照常 3 秒倒计时；>3s 才到 → 不再显示倒计时直接连播（观众等了
       半天，倒计时纯属折磨） */
    const endedAt = endedAtRef.current;
    if (endedAt !== null && Date.now() - endedAt >= 3000) { void playNext(); return; }
    setCountdown(3);
  }, [phase, hasPending, countdown, playNext]);
  /* 「数据统计关＝0.7s 自动连播」已撤（2026-11-30 00:17 张老师定结算面板恒显示
     后二者必居其一）：面板恒在 → 「下一局」按钮带 3 秒倒计时就在面板上，已覆盖
     「不看结算直接下一局」的需求；0.7s 抢跑会让面板刚出来就消失、按钮都看不到。
     连播节奏统一走上方倒计时效果（≤3s 到候选→倒计时 3 / >3s 到→直接连播），
     与数据统计开关无关 */
  // 结算标题级别名随语言（英文站缩写 Beg/Int/Exp，与练习页结算标题同口径）
  const lvName = isEn ? (LIVE_LV_EN[level] ?? level) : (LEVEL_NAMES as Record<string, string>)[level] ?? "";
  /* 比赛剩余时间括号（2026-11-27 21:25 张老师定）：色阶同比赛页——
     ≤10min 玫瑰红 #f92672 / ≤30min 黄 #e6c07b / 其余绿 #a6e22e；
     文案「x天x小时x分钟」；nowSec 未就绪（SSR 初帧）或心跳未带终点
     （旧心跳）不显示。归零显 0（同比赛页停表口径） */
  const compTail = (() => {
    if (!comp?.end || nowSec === null) return null;
    const remain = Math.max(comp.end - nowSec, 0);
    const d = Math.floor(remain / 86400);
    const h = Math.floor((remain % 86400) / 3600);
    const min = Math.floor((remain % 3600) / 60);
    const color = remain / 60 <= 10 ? "#f92672" : remain / 60 <= 30 ? "#e6c07b" : "#a6e22e";
    // ⚠️ 括号不进词典键（中文站 t() 会剥结尾的（…）语境后缀）：只把「剩余 / 天 / 小时 / 分钟」过词典，
    //    括号中文全角、英文半角。中文站输出逐字节不变
    const dur = isEn
      ? `${d > 0 ? `${d}${t("天")}` : ""}${h}${t("小时")}${min}${t("分钟")}`
      : `${d > 0 ? `${d}天` : ""}${h}小时${min}分钟`;
    return isEn
      ? <> (<span style={{ color }}>{dur}</span> {t("remaining")})</>
      : <>（{t("剩余")}<span style={{ color }}>{dur}</span>）</>;
  })();
  const completion = stats && stats.board3bv > 0 ? stats.solvedBv / stats.board3bv : 0;
  /* 胜局（2026-11-27 13:32 张老师报障）：用引擎重放终态（ReplayStats.won）
     ——EVF 头部 won 恒 false（观看用途导出），flags 推断在自动补旗不进
     事件流的场景恒判错（完成的局显示「未完成」+ 无评级根因） */
  const won = stats ? stats.won : false;

  /* 「玩家正在对局中」绿色气泡（2026-11-27 18:39 张老师定）：玩家在练但无
     录像可播时，屏幕正中弹全站通用 toast（loading 型＝绿底 + 文字后转圈）；
     带当前局完成百分比（19:21 张老师定）。toast 有 8s 兜底自动渐隐，7.5s
     续期重推保持常驻（重推时读 ref 最新值）；起播/停止/玩家离开即收。
     弹出时机：
       · waiting 态（空白地图）——原口径不变；
       · ended 态、玩家已开新局、无待播录像、**且结算面板不可见**（showEnd=false
         ——stats 为空的防御态：引擎 onStats 从未回调（极端：rep 解析后 0 事件）。
         2026-11-30 00:17 张老师定结算面板恒显示后，此条件在正常流程不再成立
         ——面板可见时**不弹**：面板按钮已是「对局中(xx%)」+转圈，再弹会盖住
         数据统计面板下半段且重复——居中气泡压面板的口径只定过空白等待态）。
       · 玩家停在上一局结算画面未开新局（curGameId==lastPlayedId）不弹 ended
         气泡——那是「等待玩家开始」，面板按钮已足够，不重复打扰。
     文案（2026-11-29 22:50 张老师报「玩家开局后又重新开始，旁观页会一直卡在
     之前的进度里」）：刚跳过/切断了玩家放弃的残局（skippedAbandoned）或 ended
     兜底 → 「玩家已重新开始，对局中（xx%）」；普通空白等待 → 「玩家正在对局中
     （已完成 xx%）」；玩家未开新局 → 「等待玩家开始」 */
  const newGameOnTip = curGameId !== null && curGameId !== lastPlayedId;
  const showInGameTip = !stopped && !denied && live
    && (phase === "waiting" || (phase === "ended" && !hasPending && newGameOnTip && !showEnd));
  const progressRef = useRef<number | null>(null);
  useEffect(() => { progressRef.current = progress; }, [progress]);
  useEffect(() => {
    if (!showInGameTip) return;
    // ⚠️ 本 effect 下方有块级 `const t = window.setInterval`，会遮蔽组件级 t → 翻译一律用别名 tr
    const tr: TFunction = makeT(isEn ? "en" : "zh");
    const tip = () => {
      /* 玩家已开新局（curGameId≠观众最近看完的局）才报进度；progress 是新局的 */
      const waitingNew = curGameIdRef.current !== null && curGameIdRef.current !== lastPlayedIdRef.current;
      if (!waitingNew) return tr("等待玩家开始");
      const p = progressRef.current;
      /* 括号留在代码里、不进词典键（2026-12-10 实测踩坑）：中文站的 t() 会把**结尾的（…）**
         当作语境后缀剥掉（core.ts CTX_SUFFIX_RE）——「玩家正在对局中（已完成 {p}%）」整句做键
         会被剥成「玩家正在对局中」。所以词典键只放不含尾括号的句子，括号按语言拼接：
         中文全角（逐字节不变）、英文半角。 */
      /* 「玩家已重新开始」：刚跳过/切断残局（skippedAbandoned）或 ended 兜底
         （观众刚看完一局、玩家已在下一局里且面板不在） */
      if (skippedAbandoned || phase === "ended") {
        return tr("玩家已重新开始，对局中") + (p !== null ? (isEn ? ` (${p}%)` : `（${p}%）`) : "");
      }
      if (p === null) return tr("玩家正在对局中");
      return isEn ? `${tr("玩家正在对局中")} (${tr("已完成 {p}%", { p })})` : `${tr("玩家正在对局中")}（${tr("已完成 {p}%", { p })}）`;
    };
    toastLoading(tip());
    const t = window.setInterval(() => toastLoading(tip()), 7500);
    return () => { window.clearInterval(t); toastLoadingDone(); };
    /* skippedAbandoned / phase 入依赖（2026-11-30 实测修）：起播闸在**同一轮
       effect 阶段**同步置 skippedAbandoned=true，本 effect 声明在其后、读 ref
       镜像拿到的还是本轮渲染的 false，而 showInGameTip（waiting 本就 true）
       不变 → effect 不重跑 → 文案卡在「玩家正在对局中」直到 7.5s 续期才换 */
  }, [showInGameTip, skippedAbandoned, phase]);

  /* 「下一局」按钮三态（2026-11-27 18:39 定 / 19:06 修）：
     · ended + 有未播录像 → 「下一局」金色可点（亮起倒计时不变）
     · 对局中（播放中，或 ended + 无未播 + 玩家在练）→ 「对局中」金色降
       亮度 + 转圈禁用（播放中面板整体隐藏，按钮随面板不可见；ended 态可见）
     · 玩家未开局（ended + 无未播 + !live）→ 「未开始下一局」禁用 */
  const busy = phase === "playing" || phase === "loading";
  const canNext = phase === "ended" && hasPending;
  const onDuty = busy || (phase === "ended" && live && !hasPending);
  /* 玩家已开新局（22:29 张老师定）：curGameId≠最近看完的局＝新局在局中；
     相同（或玩家端无 state）＝玩家停在上一局结算画面——按钮「等待玩家开始」、
     不显示旧局进度残留（progress 是上一局的）。与上方气泡的 newGameOnTip 同式 */
  const newGameOn = newGameOnTip;
  const waitingStart = onDuty && !newGameOn;
  const nextLabel = canNext ? t("下一局") : waitingStart ? t("等待玩家开始") : onDuty ? t("对局中") : t("未开始下一局");

  /* 结算面板快捷键（2026-12-01 张老师需求；2026-12-10 试玩改 T 键）：空格＝下一局
     （仅按钮为「下一局」可点态；其他文案态不响应）；T＝试玩本局；D＝下载录像
     （面板可见时生效）。
     输入控件聚焦不劫持；焦点在按钮上时空格＝浏览器原生点击，不再叠加一次。
     ⚠️ 本 effect 必须在 showEnd/canNext 声明之后（依赖数组渲染期即求值），
     又必须在 stopped 早退 return 之前（hooks 顺序稳定） */
  useEffect(() => {
    if (!(showEnd && stats)) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      /* 试玩弹层开着＝接管键盘：Esc 关层，其余快捷键（空格/T/D）不响应——
         防空格把底层旁观流切到下一局、T 重复开层 */
      if (tryPlay) {
        if (e.code === "Escape") closeTryPlay();
        return;
      }
      const t = e.target;
      if (t instanceof HTMLElement && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      if (e.code === "Space") {
        if (!canNext) return;
        if (document.activeElement instanceof HTMLButtonElement) return;
        e.preventDefault();
        onNextClick();
      } else if (e.code === "KeyT") {
        e.preventDefault();
        void onTryPlay();
      } else if (e.code === "KeyD") {
        e.preventDefault();
        void onDownloadRep();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showEnd, stats, canNext, onNextClick, onTryPlay, onDownloadRep, tryPlay, closeTryPlay]);

  /* 试玩弹层引擎装配（2026-12-01）：React 挂层（tbody/计数条/face 就位）后 rAF
     下一帧装配 runPlayGame——录像页 startPlay 同款「先 destroy 再建」防双引擎
     （笑脸重开 wpNonce / 重复按键都会重建）。LED 无需接线：runPlayGame 内部
     led() 按 boardHost.closest(".gwrap") 下的 #fs_led_mines / #fs_led_time
     use.d 直写，弹层计数条按同 id 提供即可；face 走 onFace 回调写 use href。
     StrictMode 双挂载安全：首遍 rAF 被 cleanup 取消，二遍的 rAF 完成装配 */
  const wpFaceUseRef = useRef<SVGUseElement | null>(null);
  const wpEngineRef = useRef<{ destroy: () => void } | null>(null);

  /* 像素风格开关即时生效（此前是死开关）：注入 cell-num-grid-*，重刷当前笑脸与
     主棋盘/试玩盘已画 <use>（按 td 语义类名映射，引擎运行中也安全） */
  const pixelStyle = settings?.pixelStyle ?? false;
  useEffect(() => {
    ensureGridNumSymbols(flopSvgRef.current);
    const map = pixelStyle ? FACE_MAP : FACE_HD_MAP;
    setFace(faceKindRef.current);
    const syncBoard = (board: HTMLElement | null, resolver: (cls: string) => string) => {
      if (!board) return;
      const tds = board.querySelectorAll("tbody td");
      const uses = board.querySelectorAll<SVGUseElement>("svg.vecboard > use");
      tds.forEach((td, i) => { uses[i]?.setAttribute("href", "#" + resolver(td.className || "bb")); });
    };
    syncBoard(wrapRef.current, symbolForMain);
    if (tryPlay !== null) {
      syncBoard(document.getElementById("wplay_board"), symbolForPlay);
      if (wpFaceUseRef.current) wpFaceUseRef.current.setAttribute("href", "#" + (map[wpFaceKindRef.current] ?? map.smile));
    }
  }, [pixelStyle, setFace, symbolForMain, symbolForPlay, tryPlay, stopped]);
  useEffect(() => {
    if (!tryPlay) return;
    let cancelled = false;
    const raf = requestAnimationFrame(() => {
      if (cancelled) return;
      const tbody = document.querySelector<HTMLTableSectionElement>("#wplay_tbody");
      /* boardHost 必须是 .board 的**父层**（引擎内部 boardHost.querySelector(".board")
         取盘面 div——录像页传的就是 .vprfs_board_wrap），传 .board 本身会 null 崩 */
      const host = document.querySelector<HTMLElement>("#wplay_wrap");
      if (!tbody || !host) return;
      const rows = tbody.rows.length;
      const cols = rows ? tbody.rows[0].cells.length : 0;
      if (!rows || !cols || rows !== tryPlay.data.h || cols !== tryPlay.data.w) return;
      /* 模式开关跟随练习页设置（NF/速旗 autoChord/连击/长按标雷）——录像页
         readInitModes 同源；引擎每事件入口现读，localStorage 读开销可忽略 */
      const readModes = () => {
        const d = { nf: false, quickFlag: false, combo: false, leftDbl: false, holdFlag: false, holdDelay: 150 };
        try {
          const s = JSON.parse(localStorage.getItem("online_play_settings") ?? "{}") as { nf?: boolean; combo?: boolean; autoChord?: boolean; holdFlag?: boolean; holdDelay?: number };
          if (typeof s.nf === "boolean") d.nf = s.nf;
          if (typeof s.combo === "boolean") d.combo = s.combo;
          if (typeof s.autoChord === "boolean") d.quickFlag = s.autoChord;
          if (typeof s.holdFlag === "boolean") d.holdFlag = s.holdFlag;
          if (typeof s.holdDelay === "number" && Number.isFinite(s.holdDelay)) d.holdDelay = Math.max(100, Math.min(400, Math.round(s.holdDelay)));
        } catch { /* 隐私模式/脏数据：默认全关 */ }
        return d;
      };
      /* 级别仅用于连击开局保护窗时长（初级 0/中级 250ms/高级 500ms）；自定义
         规格录像页同款 exp 兜底 */
      const wpLevel: VideoLevel = tryPlay.data.w === 8 && tryPlay.data.h === 8 ? "beg" : tryPlay.data.w === 16 && tryPlay.data.h === 16 ? "int" : "exp";
      wpEngineRef.current?.destroy();
      wpEngineRef.current = runPlayGame({
        boardHost: host,
        tbody,
        rows,
        cols,
        data: tryPlay.data,
        onFace: (k) => {
          if (k !== "press") wpFaceKindRef.current = k;
          const map = settingsRef.current?.pixelStyle ? FACE_MAP : FACE_HD_MAP;
          wpFaceUseRef.current?.setAttribute("href", "#" + (map[k] ?? map.smile));
        },
        onStats: () => {}, /* LED 由引擎直写（#fs_led_mines/#fs_led_time），弹层无数据面板 */
        onFinish: () => {}, /* 终局由 onFace（win/dead）呈现——纯娱乐局无评级面板 */
        getModes: readModes,
        level: wpLevel,
        symbolFor: symbolForPlay,
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      wpEngineRef.current?.destroy();
      wpEngineRef.current = null;
    };
  }, [tryPlay, wpNonce, symbolForPlay]);

  /* 试玩弹层滚轮缩放（2026-12-01 张老师需求）：上滚放大/下滚缩小，0.1 一档、
     [0.5, 3] 限界，滚动量 100px 一档累加——与旁观棋盘 wheelZoom 同口径。
     React 的 onWheel 挂根容器是被动监听、preventDefault 无效 → 原生监听
     { passive: false }。盖满视口的 mask 接管滚轮：旁观棋盘的 document 捕获
     缩放对 mask 内目标早退（target 不在 root），两条链路互不干扰 */
  const wpMaskRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!tryPlay) return;
    const mask = wpMaskRef.current;
    if (!mask) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      wpAccRef.current += e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1);
      const steps = Math.trunc(wpAccRef.current / 100);
      if (steps === 0) return;
      wpAccRef.current -= steps * 100;
      setWpZoom((z) => +Math.max(0.5, Math.min(3, z - steps * 0.1)).toFixed(2));
    };
    mask.addEventListener("wheel", onWheel, { passive: false });
    return () => mask.removeEventListener("wheel", onWheel);
  }, [tryPlay]);

  /* 中途被拉黑（2026-11-27 20:23 张老师定）：整页提示——与 SSR
     入口面板同文案「由于该玩家的隐私设置，你无法旁观」（feed 403 下发）；
     排在 stopped 引导页前——拒绝态下不显示「没有在练习」引导页 */
  if (stopped && denied) {
    return (
      <div className="op_root live_watch live_watch_stopped">
        <FlopSprites />
        <div className="live_gate">
          <div className="live_gate_title">
            <span className="live_gate_rest">{denied}</span>
          </div>
        </div>
      </div>
    );
  }

  /* 玩家离开（2026-11-27 13:01 张老师定）：曾旁观后转为停止——整页切换到
     「XXX没有在练习」引导页形态（左上角「旁观」黄 h1、姓名可点进主页、军衔徽章+
     大字号正确配色、关注按钮 + 通知文案）。
     15:11 张老师定：非终态——轮询照跑，玩家恢复旁观自动撤回观看页。
     2026-11-29：关注不再是旁观前提——关注按钮显示真实态（LiveGateAction 按 SSR
     following 初始化），文案对未关注者说「关注他，当他练习系统会自动通知你」 */
  if (stopped) {
    return (
      <div className="op_root live_watch live_watch_stopped">
        <FlopSprites />
        <div className="live_gate">
          <div className="live_gate_title">
            {host.isDefault
              ? <DefaultAvatar sex={host.sex} size="small" className="live_avatar" alt={host.name} />
              : <img className="live_avatar" src={host.avatar} alt={hostDispName} />}
            <Link href={`/user/${uid}`} className="live_gate_name" prefetch={false}>{hostDispName}</Link>
            <GenderMark sex={host.sex} />
            {/* 军衔名 hover 条件气泡（2026-12-01 张老师要求，首页 TitleBadge 同款文案；
                2026-12-09 气泡加称号全名并按对应色渲染，实元素 .tb_tip 同 TitleBadge）：
                data-tip 属性保留供宿主定位/灭泡规则使用；预备役等无条件文案的军衔不挂 */}
            <span className="live_gate_rank" data-tip={t(titleConditionText(host.title)) || undefined}>
              <RankBadge title={host.title} />
              <span className="live_gate_rank_name" style={{ color: host.titleColor }}>{hostDispTitle}</span>
              {titleConditionText(host.title) ? (
                <span className="tb_tip" aria-hidden="true">
                  <span style={{ color: host.titleColor }}>{t(host.title)}</span>
                  <span className="tb_sep">{t("：")}</span>
                  <span>{t(titleConditionText(host.title))}</span>
                </span>
              ) : null}
            </span>
            <span className="live_gate_rest">{t("没有在练习")}</span>
          </div>
          <LiveGateAction uid={uid} sex={host.sex} loggedIn={loggedIn} following={following} />
        </div>
      </div>
    );
  }

  return (
    <div className="op_root live_watch" ref={rootRef}>
      <FlopSprites innerRef={flopSvgRef} />
      {/* 标题行：「旁观」（黄 h1）+ 副标题「YYY正在练习X级」（头像/中文名/性别/
          军衔徽章+称号）+ 状态点紧靠「正在练习X级」右侧；右上 gicon 永远右对齐 */}
      <div className="news_head live_head">
        <h1>{t("旁观")}</h1>
        <div className="live_host">
          {host.isDefault
            ? <DefaultAvatar sex={host.sex} size="small" className="live_avatar" alt={host.name} />
            : <img className="live_avatar" src={host.avatar} alt={hostDispName} />}
          <Link href={`/user/${uid}`} className="live_host_name" prefetch={false}>{hostDispName}</Link>
          {/* 英文名不再显示（2026-11-27 21:12 张老师定）；英文站主名即英文名（2026-12-10） */}
          <GenderMark sex={host.sex} />
          {/* 军衔名 hover 条件气泡（2026-12-01 张老师要求，首页 TitleBadge 同款文案；
              2026-12-09 气泡加称号全名并按对应色渲染，实元素 .tb_tip 同 TitleBadge）：
              data-tip 属性保留供宿主定位/灭泡规则使用；预备役等无条件文案的军衔不挂 */}
          <span className="live_host_title" data-tip={t(titleConditionText(host.title)) || undefined}>
            <RankBadge title={host.title} />
            <span style={{ color: host.titleColor }}>{hostDispTitle}</span>
            {titleConditionText(host.title) ? (
              <span className="tb_tip" aria-hidden="true">
                <span style={{ color: host.titleColor }}>{t(host.title)}</span>
                <span className="tb_sep">{t("：")}</span>
                <span>{t(titleConditionText(host.title))}</span>
              </span>
            ) : null}
          </span>
          {/* 比赛模式（2026-11-27 20:30 张老师定）：「正在练习」换「正在参加
              {比赛全称}（剩余…）」——20:54 定：前缀「正在参加」是暗灰文字不是
              链接，链接只包比赛全称（新标签详情页）；21:12 定：比赛名前加空格；
              21:25 定：比赛名后括号剩余时间，色阶同比赛页（≤10min 玫瑰红 /
              ≤30min 黄 / 其余绿）。compName 空（心跳只落了 id）＝服务端查名
              失败，退回「正在比赛」无链接 */}
          {comp
            ? (comp.name
              ? <span className="live_host_playing">
                  {t("正在参加")} <a className="live_comp_link" href={`/tournaments/${comp.id}`} target="_blank" rel="noopener">{comp.name}</a>
                  {compTail}
                </span>
              : <span className="live_host_playing">{t("正在比赛")}</span>)
            /* 练习级别（22:15 张老师定带级别；22:27 定文案「正在练习X级」）：hostLevel 离线 null——
               此分支只在观看态渲染，但保险起见 null 退回不带级别的「正在练习」 */
            : <span className="live_host_playing">{hostLevel ? t("正在练习{level}", { level: isEn ? (LIVE_LV_EN[hostLevel] ?? hostLevel) : LEVEL_NAMES[hostLevel] }) : t("正在练习")}</span>}
          {/* 「已观看x分钟，活跃值+N」（2026-11-30 张老师定：紧跟「正在练习X级」之后，圆角矩形）；
              <1 分钟不渲染。「N人正在旁观」徽标在主板块右侧（LiveViewersBadge），两者各司其职 */}
          <LiveWatchedBadge watchedMin={watchedMin} actGained={actGained} capped={capReached} />
          {/* 「x人正在旁观」徽标已移出标题行（2026-11-30 张老师定「移到主板块右侧，和练习页
              显示的方式一致」）：现由 .op_root 直下的 LiveViewersBadge 承担，见文件末尾挂载处 */}
        </div>
        <div className="gicons">
          <button className="gicon" id="btn_settings" type="button" onClick={() => setSettingsOpen((v) => !v)}
            aria-expanded={settingsOpen} aria-haspopup="dialog">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="12" cy="12" r="3.2" fill="none" stroke="currentColor" strokeWidth="2" />
              <path fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
                d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.56 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.56-1.11 1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34h.09a1.7 1.7 0 0 0 1.03-1.56V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1.03 1.56 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v.09a1.7 1.7 0 0 0 1.56 1.03H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.56 1.03z" />
            </svg>
            <span className="tip">{t("设置")}</span>
          </button>
          <button className={`gicon${webFs || fsNative ? " active" : ""}`} id="btn_fs" type="button"
            onClick={onFsBtn}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
                d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3" />
            </svg>
            <span className="tip">{t("全屏")}</span>
          </button>
        </div>
        {settingsOpen && s && (
          <div className="gsettings open live_gsettings" role="dialog" aria-label={t("观看设置")}>
            <div className="gs_row">
              <span className="gs_name">{t("数据统计")}</span>
              <label className="gsw"><input type="checkbox" checked={s.stats} onChange={(e) => updateSettings({ stats: e.target.checked })} /><span className="track" /></label>
              <span className="tip">{t("录像播放结束后显示左侧数据统计面板（结算面板始终显示）")}</span>
            </div>
            <div className="gs_row">
              <span className="gs_name">{t("声音反馈")}</span>
              <label className="gsw"><input type="checkbox" checked={s.sndFb} onChange={(e) => updateSettings({ sndFb: e.target.checked })} /><span className="track" /></label>
              <span className="tip">{t("开空、标雷时播放声音反馈")}</span>
            </div>
            <div className="gs_row">
              <span className="gs_name">{t("像素风格")}</span>
              <label className="gsw"><input type="checkbox" checked={s.pixelStyle} onChange={(e) => updateSettings({ pixelStyle: e.target.checked })} /><span className="track" /></label>
              <span className="tip">{t("使用像素风格对数字进行渲染")}</span>
            </div>
            <div className="gs_row">
              <span className="gs_name">{t("网页全屏")}</span>
              <label className="gsw"><input type="checkbox" checked={s.webFullscreen} onChange={(e) => updateSettings({ webFullscreen: e.target.checked })} /><span className="track" /></label>
              <span className="tip">{t("全屏模式只在页面内最大化游戏界面，不独占屏幕")}</span>
            </div>
            <div className="gs_row">
              <span className="gs_name">{t("滚轮缩放")}</span>
              <label className="gsw"><input type="checkbox" checked={s.wheelZoom} onChange={(e) => updateSettings({ wheelZoom: e.target.checked })} /><span className="track" /></label>
              <span className="tip">{t("鼠标滚轮可调整显示比例")}</span>
            </div>
            <div className="gs_zoom">
              <span className="zlabel">{t("显示比例")}</span>
              <input type="range" min="0.5" max="2.5" step="0.05" value={zoom}
                onChange={(e) => onZoomRange(parseFloat(e.target.value))} />
              <span className="zval">{zoom.toFixed(2)}x</span>
            </div>
          </div>
        )}
      </div>

      {/* 游戏窗：练习页同款 game_area；终局面板悬浮在 gwrap 两侧（不挤占空间） */}
      <div className="live_game" id="game_area" ref={gameAreaRef}>
        <div className="gwrap" ref={gwrapRef}>
          <div className="gbar">
            <svg className="ledc" ref={ledMinesRef} viewBox="0 0 410 250" role="img" aria-label={t("剩余雷数")}>
              <use href="#top-counters" />
              <use className="d" href="#count-0" x="20" y="20" />
              <use className="d" href="#count-0" x="150" y="20" />
              <use className="d" href="#count-0" x="280" y="20" />
            </svg>
            <button className="face" type="button" aria-label={t("表情")}>
              <svg viewBox="0 0 260 260" width="26" height="26"><use ref={faceUseRef} href="#face-normal-hd" /></svg>
            </button>
            <svg className="ledc" ref={ledTimeRef} viewBox="0 0 410 250" role="img" aria-label={t("计时")}>
              <use href="#top-counters" />
              <use className="d" href="#count-0" x="20" y="20" />
              <use className="d" href="#count-0" x="150" y="20" />
              <use className="d" href="#count-0" x="280" y="20" />
            </svg>
          </div>
          <div className="gframe">
            <div className="gboard_wrap">
              {/* 与练习页 gboard 同构的单层 .board（原外层多套一层 .board 壳 + <Board>
                  内层再带 .board，边框/背景与光标偏移都隔了一层）：.vecboard 直挂
                  .board 下，boardVecUse(tbody) 与引擎光标偏移精确对应 */}
              <div className="board size16 game vec" ref={wrapRef}>
                <table cellPadding={0} cellSpacing={0}>
                  <tbody>
                    {Array.from({ length: boardWh.h }).map((_, y) => (
                      <tr key={y}>
                        {Array.from({ length: boardWh.w }).map((_, x) => (
                          <td key={x} className="bb" />
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
                <svg className="vecboard" viewBox={`0 0 ${boardWh.w * 16} ${boardWh.h * 16}`} preserveAspectRatio="none" aria-hidden="true">
                  <rect x="0" y="0" width="100%" height="100%" fill="#808080" />
                  {Array.from({ length: boardWh.w * boardWh.h }).map((_, i) => (
                    <use key={i} href="#cell-normal-solid" x={(i % boardWh.w) * 16} y={((i / boardWh.w) | 0) * 16} width={16} height={16} />
                  ))}
                </svg>
              </div>
            </div>
          </div>
        </div>
        {/* 左：数据统计面板（练习页 .greport 同构 DOM：gr_title「数据统计」+ td.gt
            + td.gv(width:72px) + span.tip 气泡 + 剔除 DOMS 行；ended 态显示，受
            「数据统计」开关控制——2026-11-30 00:17 张老师定） */}
        <div
          className={`greport live_report${showEnd && statRows && settings?.stats !== false ? " show" : ""}`}
          ref={reportRef}
          onMouseOver={(e) => {
            /* 练习页同款气泡越界翻转：底部行加 .tip-up 向上弹出 */
            const row = (e.target as HTMLElement).closest("tr") as HTMLTableRowElement | null;
            if (!row || !row.querySelector("td.gv .tip")) return;
            row.classList.toggle("tip-up", row.getBoundingClientRect().bottom + 34 > window.innerHeight);
          }}
        >
          {statRows && (
            <>
              <div className="gr_title">{t("数据统计")}</div>
              <table cellPadding={0} cellSpacing={0}>
                <tbody>
                  {statRows.map(([k, v, tip]) => (
                    <tr key={k}>
                      <td className="gt">{k}</td>
                      <td className="gv" style={{ width: 72 }}>{v}<span className="tip">{t(tip)}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </div>
        {/* 右：结算面板（练习页 .gresult 同款悬浮：标题评级 + 雷达 + 下一局按钮；
            仅 ended 态显示——播放中隐藏，19:06 张老师定）。
            鼠标在面板区域内主动移动即停倒计时（2026-12-01 张老师定：不止按钮，整块
            面板——本轮只手动；鼠标停留期间候选到达也不自动重启）。2026-12-04 修：
            面板在鼠标底下**冒出来**不算悬停（见 panelHoverRef 注释），只有真动过
            （位移 ≥ PANEL_HOVER_MOVE_PX）才进手动模式 */}
        <div
          className={`gresult live_result${showEnd && stats ? " show" : ""}`}
          ref={resultRef}
          onMouseMove={onPanelMove}
          onMouseLeave={onPanelLeave}
        >
          {showEnd && stats && (
            <>
              <div className="gr_title">
                <span className={`gr_lv${won ? "" : " fail"}`}>
                  {won
                    ? <>{lvName}<em className={`lv_${level}`}>{(stats.ms / 1000).toFixed(3)}</em>{t("秒")}</>
                    : <>{t("未完成")}{stats.solvedBv > 0
                      /* 括号与数字留在代码里（词典键不能以（…）结尾）；中文全角、英文半角 */
                      ? <span className="est">{isEn
                          ? <> ({t("预计")} {((stats.ms / 1000) * (stats.board3bv / stats.solvedBv)).toFixed(2)}{t("秒")})</>
                          : <>（{t("预计")} {((stats.ms / 1000) * (stats.board3bv / stats.solvedBv)).toFixed(2)}{t("秒")}）</>}</span>
                      : null}</>}
                </span>
                <span className="gr_rate">{t("评级：")}<b style={{ color: gradeColor(perfGrade) }}>{perfGrade === "?" ? "—" : perfGrade}</b></span>
              </div>
              <div className="gr_radar">
                {radarPts && <VideoAnalysisRadar data={radarPts} fill />}
              </div>
              {/* 下一局按钮三态（18:39/19:06 张老师定）：下一局（金色可点+
                  倒计时）/ 对局中（金降亮度+转圈禁用）/ 未开始下一局（灰禁用）。
                  「下一局」态文案前挂 [空格] 键帽（2026-12-01 张老师定，其他文案
                  不加）；按空格＝点下一局（键盘 effect） */}
              <button
                type="button"
                className={`grb grb_new_game${canNext || onDuty ? " grb_gold" : ""}${onDuty ? " grb_dim" : ""}`}
                disabled={!canNext}
                onClick={() => { if (canNext) onNextClick(); }}
              >
                {canNext && <kbd>{t("空格")}</kbd>}
                {/* 文字包 grb_txt：转圈图标 absolute 锚其右缘（20:54 张老师定）
                    ——图标不占 flex 流宽，「对局中」文字与无图标时完全同位居中 */}
                <span className="grb_txt">
                  {nextLabel}
                  {/* 进度只随「玩家已开新局」显示（22:29 张老师定）——waitingStart
                      （玩家停在上一局结算画面）时 progress 是旧局残留，不显示 */}
                  {!canNext && onDuty && newGameOn && progress !== null ? `(${progress}%)` : ""}
                  {canNext && countdown !== null && countdown > 0 ? `(${countdown})` : ""}
                  {onDuty && <span className="grb_spin" aria-hidden="true" />}
                </span>
              </button>
              {/* 试玩本局（T）/ 下载录像（D）按钮行（2026-12-01 张老师需求）：
                  主按钮下方一行两颗，复用练习页 .gr_btns 2 列 grid + .grb + 键帽
                  样式（键帽走既有 container query 宽度自适应）。试玩＝本页弹层
                  原地试玩（runPlayGame 引擎，见弹层 JSX 处注释）；下载＝保存
                  本局 rep 原始 EVF 文件 */}
              {lastGame && (
                <div className="gr_btns">
                  <button type="button" className="grb" onClick={() => void onTryPlay()}>{t("试玩本局")}<kbd>T</kbd></button>
                  <button type="button" className="grb" onClick={() => void onDownloadRep()}>{t("下载录像")}<kbd>D</kbd></button>
                </div>
              )}
            </>
          )}
        </div>
        {/* 底部状态行（「画面同步中…」等）已撤（2026-11-27 15:15 张老师定：
            该文案位置去掉——观看页底部不再显示状态字；连接异常静默重试） */}
      </div>
      {/* 「N人正在旁观」徽标（2026-11-30 张老师定「移到主板块右侧，和练习页显示的方式
          一致，hover 显示在线列表、有新人来显示『XXX来了』，全屏时移到右下角；直接复用
          练习页的组件」）：core 共享组件 LiveViewersBadge，挂 .op_root 直下（与练习页
          徽标同一宿主层）——absolute 定位祖先＝.op_root，与练习页 syncLiveBadge 同坐标系；
          原生全屏只渲染全屏元素（rootRef）子树，挂这里全屏态照样可见。
          非全屏＝贴主板块右外侧、底边与板块外底缘对齐（组件内按练习页 ① 档公式定位，
          右侧放不下回 ②/③ 档）；全屏三形态＝fixed 贴屏幕右下角。
          恒显「N人正在旁观」（2026-11-30 12:58 张老师定「已观看x分钟」挪到标题行
          「正在练习X级」之后——LiveWatchedBadge 承担，本徽标只管人数）；hover 名单/「xx来了」照常 */}
      {/* 试玩本局弹层（2026-12-01 张老师定「不要跳页面」）：录像页全屏层试玩引擎
          runPlayGame 原地复用——盘面锁死为本局布雷，纯娱乐局不录不传。
          DOM 结构镜像练习页 gwrap/gbar/gframe：计数条 id 沿用 #fs_led_*（引擎
          led() 直写目标）、boardHost=#wplay_wrap（closest(".gwrap") 命中弹层）。
          ⚠️ 必须 createPortal 到 body：Safari 下挂在 .op_root 子树里 fixed 弹层
          不相对视口定位（05:1x 实报「不居中」，被文档流祖先吃掉包含块）——
          portal 后 CSS 作用域同步去 .live_watch 前缀（globals.css .wplay_* 直挂）。
          倍率 wpZoom：默认＝当前旁观棋盘 zoom（1:1 复刻），mask 上滚轮可调 */}
      {tryPlay &&
        createPortal(
          (() => {
            const d = tryPlay.data;
            return (
          <div className="wplay_mask" role="dialog" aria-label={t("试玩本局")} ref={wpMaskRef}>
            <div className="wplay_box">
              <div className="wplay_head">
                <span className="wplay_title">{t("试玩本局")}</span>
                <button type="button" className="wplay_close" onClick={closeTryPlay} aria-label={t("关闭试玩")}>✕</button>
              </div>
              <div className="gwrap wplay_gwrap" style={{ zoom: wpZoom }}>
                <div className="gbar">
                  <svg className="ledc" id="fs_led_mines" viewBox="0 0 410 250" role="img" aria-label={t("剩余雷数")}>
                    <use href="#top-counters" />
                    <use className="d" href="#count-0" x="20" y="20" />
                    <use className="d" href="#count-0" x="150" y="20" />
                    <use className="d" href="#count-0" x="280" y="20" />
                  </svg>
                  {/* 笑脸＝重开本局（wpNonce 触发装配 effect 销毁重建引擎） */}
                  <button className="face" type="button" aria-label={t("重新开始")} onClick={() => setWpNonce((n) => n + 1)}>
                    <svg viewBox="0 0 260 260" width="26" height="26"><use ref={wpFaceUseRef} href="#face-normal-hd" /></svg>
                  </button>
                  <svg className="ledc" id="fs_led_time" viewBox="0 0 410 250" role="img" aria-label={t("计时")}>
                    <use href="#top-counters" />
                    <use className="d" href="#count-0" x="20" y="20" />
                    <use className="d" href="#count-0" x="150" y="20" />
                    <use className="d" href="#count-0" x="280" y="20" />
                  </svg>
                </div>
                <div className="gframe">
                  <div className="gboard_wrap" id="wplay_wrap">
                    <div className="board size16 vec" id="wplay_board">
                      <table cellPadding={0} cellSpacing={0}>
                        <tbody id="wplay_tbody">
                          {Array.from({ length: d.h }).map((_, y) => (
                            <tr key={y}>
                              {Array.from({ length: d.w }).map((_, x) => (
                                <td key={x} className="bb" />
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      {/* 矢量覆盖层（Board.tsx vec 同构）：td 只担布局/命中，视觉全走
                          这张 SVG——runPlayGame 的 paint/vecSet 按格序写 use href */}
                      <svg className="vecboard" viewBox={`0 0 ${d.w * 16} ${d.h * 16}`} preserveAspectRatio="none" aria-hidden="true">
                        <rect x="0" y="0" width="100%" height="100%" fill="#808080" />
                        {Array.from({ length: d.w * d.h }).map((_, i) => (
                          <use key={i} href="#cell-normal-solid" x={(i % d.w) * 16} y={((i / d.w) | 0) * 16} width={16} height={16} />
                        ))}
                      </svg>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
            );
          })(),
          document.body
        )}
      <LiveViewersBadge
        className="lvb"
        count={viewerCount}
        viewerList={viewerList}
        watchUid={uid}
        ownUid={viewerId}
        fullscreen={webFs || fsNative}
      />
      {/* 关注引导（2026-11-29 张老师需求）：看完三局且未关注 → 下一局起播时弹
          「是否关注XXX？」；「以后再说」24h 内不再弹。nextGameStarted＝playing
          （第 3 局看完后的下一次起播即满足；前 3 局 endedCount<3 闸住不弹） */}
      <LiveFollowPrompt
        uid={uid}
        name={hostDispName}
        title={host.title}
        titleAbbr={hostDispTitle}
        titleColor={host.titleColor}
        sex={host.sex}
        following={following}
        endedCount={endedCount}
        nextGameStarted={phase === "playing"}
        onFollowed={onFollowed}
      />
    </div>
  );
}
