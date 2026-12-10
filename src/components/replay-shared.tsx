"use client";

/* 回放共享底层（2026-12-10 拆包）：录像详情页首屏只 hydrate 轻壳——
   音效开关单例/共享类型/Context 等页面态必需的小件留在本文件（eager），
   解析器与回放/试玩引擎拆到 replay-engine.ts（懒 chunk，点播放/试玩才拉），
   全屏层与页面态回放配件拆到 VideoReplayFullscreen.tsx（懒 chunk）。
   本文件被 VideoReplay.tsx 静态引入（详情页/后台对局回看首屏），
   也被 replay-engine / VideoReplayFullscreen / LiveWatch 引用取类型与 Context。 */

import { createContext, useContext } from "react";
import { sfxPlay, sfxPrefetch } from "@/lib/sfx";

/* ---- 回放音效（2026-11-10 张老师需求：控制条声音开关，全屏钮左侧，默认开）----
   出声口径＝练习模式定稿（2026-10-30 张老师定，2026-11-06 含排行复核）：
   开空＝pop1..7 循环（开一片同走循环）、插旗一声 flag（仅插上时，拔旗不播）、
   chord 有效开格收尾一声 chord；踩雷/胜局不播音效。
   移动端禁声（2026-11-13 张老师定）：Web Audio 改造后移动端实测仍卡
   （媒体管线延迟无法彻底消除），产品口径＝移动端默认不开声音且不显示
   声音开关——UA 判定（与 layout.tsx 内联脚本同口径 Mobi/Android/iPhone），
   命中则 readSndPref 恒 false（忽略 localStorage 存档，防止出声却关不掉）、
   开关不渲染、预取不发起（省流量）。SSR 无 navigator 恒 false＝桌面形态
   首帧，客户端挂载后模块级变量生效（站内既有 SSR→客户端校准模式）。
   开关落模块级单例 replaySndOn：页面态引擎/全屏层/后台审核 standalone 三处
   引擎共用同一开关（同一时刻只有一处回放在跑）；播放出口 playSnd 走
   src/lib/sfx.ts 的 Web Audio（2026-11-13 移动端开声音卡顿修复：旧
   HTMLAudioElement retrigger 在移动端 WebKit 重触发走媒体管线 seek+重启
   → 主线程停顿掉帧；Web Audio 一次性解码缓存 + BufferSource 近零开销，
   快速连发同 src stop 上一条，无叠加爆音，不可用自动回退旧元素路径），
   play() 被拒（自动播放策略）时静默。sndPopIdx 模块级循环（不落盘，
   每次进页从 pop1 起步）。
   持久化（2026-11-10 张老师需求：开关存 localStorage，每个录像都生效）：
   全局一份 video_replay_snd（与 video_replay_fs_zoom 同风格），初始读、切换写；
   SSR（localStorage 不存在）/隐私模式/脏值一律回退默认开 */
const SND_MOBILE_RE = /Mobi|Android|iPhone|iPad|iPod/i;
const sndHidden =
  typeof navigator !== "undefined" && SND_MOBILE_RE.test(navigator.userAgent);
const SND_LS_KEY = "video_replay_snd";
function readSndPref(): boolean {
  if (sndHidden) return false; /* 移动端：恒关（忽略存档） */
  if (typeof localStorage === "undefined") return true;
  try {
    return localStorage.getItem(SND_LS_KEY) !== "0";
  } catch {
    return true; /* 隐私模式等：默认开 */
  }
}
function writeSndPref(v: boolean) {
  replaySndOn = v;
  try {
    localStorage.setItem(SND_LS_KEY, v ? "1" : "0");
  } catch {
    /* 隐私模式/超限：内存态仍生效，仅不持久化 */
  }
}
let replaySndOn = readSndPref();
let sndPopIdx = 0;
/** pop 循环推进（引擎每开一片调一次）：cycle 1..7 后回 1 */
export function nextSndPop(): number {
  sndPopIdx = (sndPopIdx % 7) + 1;
  return sndPopIdx;
}
/* 旁观观看页（2026-11-27）的独立声音开关：观看页设置与录像页的
   video_replay_snd 各存各的（默认继承练习页 sndFb），引擎读同一模块单例
   replaySndOn——进观看页时把独立值写入单例（离场随组件卸载即止，
   不回写 video_replay_snd），出声口径与本页开关即时一致 */
export function setReplaySndForLive(v: boolean) {
  replaySndOn = v;
}
/* ---- 播放出口（2026-11-13 移动端开声音卡顿修复）----
   旧实现 HTMLAudioElement retrigger（currentTime=0 + play()）在移动端 WebKit
   每次重触发都要走媒体管线 seek+重启，主线程停顿 → 回放 rAF 掉帧「一顿一顿」
   （桌面媒体管线便宜无感）。改 Web Audio（sfx.ts）：一次性解码缓存 +
   BufferSource 播放，近零开销；Web Audio 不可用/未就绪自动回退旧元素路径 */
function playSnd(src: string) {
  if (!replaySndOn) return;
  sfxPlay(src);
}
/* 解锁后预取解码全部回放音效（首个 pop 前就绪；全套 <50KB）；移动端不出声
   也不预取（省 50KB 流量） */
if (!sndHidden) {
  sfxPrefetch([
  "/sounds/pop1.mp3",
  "/sounds/pop2.mp3",
  "/sounds/pop3.mp3",
  "/sounds/pop4.mp3",
  "/sounds/pop5.mp3",
  "/sounds/pop6.mp3",
  "/sounds/pop7.mp3",
  "/sounds/flag.mp3",
  "/sounds/chord.mp3",
  ]);
}

/* RawVF 事件行 → 紧凑事件（csec 统一百分秒；px/py 为 16px/格 像素坐标） */
interface ReplayEv {
  csec: number;
  /** 事件绝对毫秒时间戳（2026-11-12 张老师「升吧」）：RawVF 行本身 toFixed(3)
   *  有完整毫秒，旧实现 round(s*100) 在入口就压上 10ms 网格。ms 只供按键记录
   *  面板（hold 时长/时间列）露出毫秒位；回放时钟/事件分发/seek 仍走 csec 域，
   *  10ms 内的相邻事件同拍应用，回放观感零变化。csec 恒由 ms 派生
   *  （round(ms/10)，与旧算法差 ≤1csec 的双重舍入），保证两域排序一致。 */
  ms: number;
  ev: string;
  px: number;
  py: number;
}

export interface ReplayData {
  w: number;
  h: number;
  /** renderBoard 后的整盘串（'*'=雷，其余=数字），与页面 Board 同源格式 */
  board: string;
  evs: ReplayEv[];
  totalCsec: number;
  /** 回放总长（毫秒）：与 totalCsec 同源（同一取大逻辑），毫秒域不丢精度——
   *  数据面板 RTime/Est 由引擎 ms 时钟直供（2026-11-14 367056 案：EVF 末事件
   *  7.815s，百分秒域 round(781.5)=782 → 面板 7.820 与标题 7.815 差 5ms） */
  totalMs: number;
  /** 问号开关（toggleLabel 的旗→问号分支依赖） */
  marks: boolean;
}

/* ---- 实时统计快照（九期：数据面板行值，口径＝练习页 statsReport 的输入面） ---- */
export interface ReplayStats {
  /** 当前回放时钟（百分秒）——进度条/LED/试玩结算仍走此域 */
  csec: number;
  /** 当前回放时钟（毫秒）——数据面板 RTime/Est 直供，百分秒 round 会丢 5ms
   *  （2026-11-14 367056 案：面板 7.820 vs 标题 7.815） */
  ms: number;
  totalCsec: number;
  /** 回放总长（毫秒，data.totalMs 透传）——面板 Est 折算基数 */
  totalMs: number;
  board3bv: number;
  /** 全盘雷数（十七期：全屏计数条 LED 雷数＝totalMines − flags） */
  totalMines: number;
  solvedBv: number;
  solvedOps: number;
  totalOps: number;
  solvedIsls: number;
  totalIsls: number;
  clLeft: number;
  clRight: number;
  clDouble: number;
  ce: number;
  /** 鼠标行程（像素） */
  path: number;
  /** 跨格次数（2026-10-29 起：「我的评级」路线规划「完成3BV/Crossings」分母，与录像引擎 crossings 同口径） */
  cp: number;
  /** 当前盘面旗数 */
  flags: number;
  /** DOMS 精确最少点击数（2026-12-02 替换 ZiNi 估计，数据面板 Ops 行上方）——
   *  服务端求解落库（video_info.min_clicks）由页面下发，盘面属性与回放进度无关；
   *  缺省/非法（≤0）显示 "*" */
  minClicks: number;
  /** 胜局（2026-11-27 旁观观看页消费）：引擎重放终态——全部非雷格开出
   *  即胜（EVF 头部 won 恒 false 导出时，观看页以此为准判「完成/未完成」） */
  won: boolean;
}

/* ---- 回放引擎（结构对齐练习页 OnlinePlay.startInPlaceReplay）---- */

interface Engine {
  restart: () => void;
  /** 停止回放。keepFinal＝true 时**不恢复静态封面**——定格当前终局盘面
   *  （2026-11-27 旁观观看页：踩雷局保留已标旗+bmb 炸雷标记、胜局保留
   *  自动补旗，与练习页终局观感一致；详情页退出回放仍走默认恢复封面） */
  stop: (keepFinal?: boolean) => void;
  /** 暂停（定格当前盘面与统计） */
  pause: () => void;
  /** 继续播放（已在终点则从头重播） */
  resume: () => void;
  /** 跳转：重置盘面后快进到目标时刻（counters 随 applyEv 重建） */
  seek: (csec: number) => void;
  /** 播放倍速（2026-11-05 张老师需求）：0.01–16 即时生效；回放时钟仍是权威时间域，
   *  只是 dt 按倍速缩放——事件应用/插值/统计口径全部不变 */
  setSpeed: (v: number) => void;
  /** 当前播放时刻距最近已应用事件的间隔（百分秒）——旁观观看页「玩家 AFK」
   *  判定（2026-11-27 21:03 张老师定）：玩家开局后中途离开，录像又长又没操作；
   *  播放中该值持续增长，≥500（5 秒无任何事件）且有新局时直接切局 */
  idleCsec: () => number;
}

/** 笑脸状态（十七期：练习页同款语义——按下 ooh / 松开 smile / 终局 win·dead）。
 *  2026-10-22 导出：后台审核播放器（AdminVideoPlayer standalone 模式）的
 *  engineFace prop 需要。 */
export type FaceKind = "smile" | "ooh" | "win" | "dead";
/* 2026-10-22 导出 Status：后台审核播放器（AdminVideoPlayer）standalone 模式
 *  需要以同一状态机驱动 ReplayFullscreen 的控制条 */
export type Status = "idle" | "loading" | "playing" | "paused" | "ended";

interface ReplayCtxValue {
  status: Status;
  /** 矢量鼠标的即时按键态与 hover 事件流（不经过统计节流） */
  leftPressed: boolean;
  rightPressed: boolean;
  replayData: ReplayData | null;
  fullscreen: boolean;
  play: () => void;
  /** 一键全屏试玩（二十一期）：等价于「点全屏按钮 + 点笑脸」两步 */
  playGame: () => void;
  /** 弹旧版（flop）播放器播放本录像（2026-10-21 张老师需求：大按钮 hover 气泡入口） */
  playLegacy: () => void;
  stop: () => void;
  pause: () => void;
  resume: () => void;
  /** 播放/暂停切换（控制条按钮）；ended 态＝从头重播 */
  togglePlay: () => void;
  /** 跳转到指定百分秒（引擎重置盘面后快进，统计随发） */
  seek: (csec: number) => void;
  /** 播放倍速（2026-11-05 张老师需求）：控制条「1x」钮；stop 后复位 1x（默认永远为 1x） */
  speed: number;
  setSpeed: (v: number) => void;
  /** 进入/退出全屏回放层 */
  setFullscreen: (v: boolean) => void;
  /** 鼠标轨迹层开关（2026-11-05 张老师需求）：控制条轨迹钮切换；
 *  打开后页面态/全屏层棋盘上蒙 25% 黑遮罩并绘制轨迹与三色点击圆点 */
  traj: boolean;
  toggleTraj: () => void;
  /** 回放音效开关（2026-11-10 张老师需求）：控制条声音钮切换，默认开；
 *  开着时回放按练习口径出声（开空 pop 循环/插旗/双开）。写模块级
 *  replaySndOn（引擎读），页面态与全屏层共用同一份 */
  snd: boolean;
  toggleSnd: () => void;
}

/* 统计快照单独一个 context（2026-11-14 掉帧优化）：回放中 stats 每 ~100ms
   变一次，混在主 ctx 里会拖整棵 Provider 子树（含 480 td Board）跟着重渲染
   diff。拆出后只有真正消费 stats 的薄组件（数据面板/控制条/轨迹层/全屏层
   顶部）随 tick 重渲，Board 与页面骨架零牵连。 */
interface ReplayStatsCtxValue {
  stats: ReplayStats | null;
}
const ReplayCtx = createContext<ReplayCtxValue | null>(null);
const ReplayStatsCtx = createContext<ReplayStatsCtxValue | null>(null);
/** 消费高频 stats 的组件用这个 hook（替代 useContext(ReplayCtx).stats） */
function useReplayStats() {
  return useContext(ReplayStatsCtx)?.stats ?? null;
}

/* fetch 非 2xx（404/5xx 等）专用错误：拉不到文件时 flop 播放器拉同一 URL
   也必失败，不再走 flop 兜底，改气泡提示（见 play() catch 分支） */
class FetchError extends Error {
  status: number;
  constructor(status: number) {
    super(`fetch ${status}`);
    this.status = status;
  }
}


export {
  playSnd,
  replaySndOn,
  sndHidden,
  writeSndPref,
  FetchError,
  ReplayCtx,
  ReplayStatsCtx,
  useReplayStats,
};
export type { ReplayEv, Engine, ReplayCtxValue, ReplayStatsCtxValue };
