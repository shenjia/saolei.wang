"use client";

// 录像详情页原地回放（2026-10-15 张老师需求：点播放后棋盘原地进行回放，
// 复用在线练习自研回放的引擎口径——事件重演 + 光标插值 + 进即自动播完（固定 1x）。
//
// 数据：avf/mvf/rmv 解析器（与上传页浏览器端同一套，Uint8Array 入参，不碰 Buffer；
// ⚠️ rmv.ts 的 getNum 走 Uint8Array 直读不依赖 Buffer，浏览器端可用）；
// 解析失败 / 尺寸不符 → 兜底懒挂 flop 播放器（playFlop 全屏播放）。
//
// 事件应用口径（2026-10-16 四轮修正：flop 官方引擎源码 1:1 移植——已在 Node 原真运行
// flop webpack 模块作 gold standard 逐事件对照，26 判例全对齐；此前二/三轮的
// 「3x3 邻域 chord / 孤 lr＝首击 / 尾部 lc 补记」均为错误补偿——337484 误杀、
// 335360/335652 假败局皆由补丁制造——全部移除）：
//   lc → 仅置位（视觉按压，无游戏效果）；lr → 右/shift 按住＝单格 chord（仅光标下那格
//   opened 且 数字=0或=周围旗数 才开 3x3），否则以松开坐标开单格；复位 lp/lv/rv/sv 不动 rp；
//   rc → 左键按住仅视觉（不插旗）；否则 toggleLabel（旗→问号(marks)/摘旗、问号→清、未标→旗）；
//   rr → 左键按住＝单格 chord；复位 rp/lv/rv/sv 不动 lp；mc/mr 中键（mr 松开时单格 chord）；
//   sc → 置位 shift，chord 在其后的 lr 生效；mt → 切问号开关；
//   开格：opened/flagged 跳过、questioned 可开、0 号泛洪、踩雷 Blast 即时揭示。
//   按下视觉（2026-11-05 补齐 flop 同款）：lc/mc 按住期间光标下未开格下沉（b0），
//   双键/shift/中键 chord 预备时 3x3 邻域一起下沉，mv 跟随，松开先撤按压再落子。
//
// 九期（2026-10-16 张老师需求）：回放时左侧弹「数据统计」面板（复用练习页 greport
// 形态与口径，随回放实时刷新）+ 棋盘下方控制条（暂停/播放按钮 + 可拖拽进度条，
// 翻页控件卡片风格）。统计计数与 lib/videoradar.ts replayEvents 同一 flop 口径
// （Left/Right/Double/wasted 细项、Ce=Cl−wasted、Path 按事件像素欧氏累加）；
// solvedBv/Ops/Isls 与练习页 compute3BV/statsReport 同法（regions/singles/islands）。


/* 2026-12-10 拆包（张老师指令：详情页轻量化，低端移动端 hydration 减负）：
   本文件首屏只保留 Provider 壳 + 静态棋盘 + 按钮组；重件全部懒挂——
   解析器/引擎 → replay-engine.ts（点播放/试玩时动态 import），
   全屏层与页面态配件 → VideoReplayFullscreen.tsx（next/dynamic），
   flop 兜底播放器 → ./FlopPlayer（next/dynamic，原静态 import 同步拆除）。 */

import { Suspense, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { useT } from "./LocaleProvider";
import { Board } from "./Board";
import { FlopSprites } from "./FlopSprites";
import { isReplayMouseLive } from "./ReplayMouse";
import type { MetricKey, VideoAnalysisPoint } from "@/lib/videoscore";
import type { VideoLevel } from "@/lib/config";
import {
  FetchError,
  ReplayCtx,
  ReplayStatsCtx,
  replaySndOn,
  writeSndPref,
  type Engine,
  type FaceKind,
  type ReplayData,
  type ReplayStats,
  type Status,
} from "./replay-shared";

const FlopPlayer = dynamic(() => import("./FlopPlayer").then((m) => m.FlopPlayer));
const ReplayFullscreen = dynamic(() => import("./VideoReplayFullscreen").then((m) => m.ReplayFullscreen));
const BoardExtrasLazy = dynamic(() => import("./VideoReplayFullscreen").then((m) => m.BoardExtras));

/* ⚠️ 懒挂组件必须挂在本边界之下（2026-12-11 dev 回放点击无反应修复，权威口径）：
   上面的 dynamic 组件在 chunk 未就绪时渲染会 suspend，向上冒泡到最近的 Suspense
   边界（Next 段级边界＝整页内容）。React 对「已展示内容重新 suspend」的处理是
   隐藏子树＋**销毁全部 effect**、chunk 就绪后再恢复重挂——dev StrictMode 下恢复
   时 effect 会走 setup→cleanup→setup 模拟卸载，cleanup（本文件卸载清理 effect）
   会把**已起播的引擎 stop 掉**：表现为状态机停在 "playing"（state 保留）、光标
   被移除、rAF 停转、控制条冻结在 0.00，且控制台零报错。竞态窗口＝起播链
   （import+fetch ~50-100ms）先于 BoardExtras chunk 就绪完成——chunk 冷（首次
   编译/网络慢）必中，chunk 热则可能幸免；生产无 StrictMode（恢复只 setup 不
   cleanup）不受影响，故线上一直正常。
   两层防线：①本文件所有懒挂渲染点都包 Suspense fallback={null}（边界在 Provider
   子树内部，suspend 只隐藏懒组件本身，永不触及 Provider 的 effect）；②startEngine
   起播时并行预取 VideoReplayFullscreen chunk（BoardExtras/ReplayFullscreen 同文件），
   常规路径杜绝首渲染 suspend（顺带消除控制条闪现）。 */

/* 旁观观看页仍从这里取声音开关写入口与共享类型（实现在 replay-shared） */
export { setReplaySndForLive } from "./replay-shared";
export type { ReplayData, ReplayStats, Status, FaceKind } from "./replay-shared";

/* ---- React 外壳：Provider（引擎/缓存/flop 兜底）+ Board + Panel + Bar + Button ---- */

export function VideoReplayProvider({
  boardId,
  filepath,
  fileVer,
  realTimeMs,
  videoId,
  radarPoints,
  radarOverall,
  radarDists,
  radarPoolDesc,
  radarBppBucketPrefix,
  level,
  noflag,
  boardStr,
  minClicks,
  srcUrl,
  children,
}: {
  /** Board 组件渲染的 id="board_{boardId}"，play() 时据此定位棋盘 DOM */
  boardId: number;
  /** 文件路径（/videos 之后的相对路径）。决定解析器扩展名（avf/mvf/rmv/evf）；
   *  传了 srcUrl 时只取其扩展名，路径本身不再参与取数 */
  filepath: string;
  /** 数据源 URL 覆写（2026-12-04 后台对局回看）：缺省按 `/videos${filepath}` 取
   *  静态文件（详情页/旁观页口径不变）；传入时数据拉取改打此 URL——用于**非静态
   *  库文件**的鉴权下发（后台 /api/admin/ranked-replay 按 gameId 现取权威快照转 EVF，
   *  no-store，绝不进 CDN）。⚠️ 覆写时 flop 兜底播放器（站内解析失败/尺寸不符时）
   *  拿到的也是这个 URL：flop 按 URL 末段猜格式、**带查询串会解析失败**——调用方
   *  须用纯路径形式（如 /api/admin/ranked-replay/<uid>/<gameId>）。本站权威快照
   *  导出恒为 EVF、站内解析器确定可读，设计上不落 flop */
  srcUrl?: string;
  /** 文件版本号（video_info.update_time）：文件被服务端重写（统计回填类）后据此绕开 CDN 缓存 */
  fileVer?: number;
  /** 库内权威用时（毫秒，video_info.real_time）：进度条总长与播放终点以库为准 */
  realTimeMs?: number;
  /** 录像 id（2026-11-10 观看活跃值上报用；缺省不挂观看计时） */
  videoId?: number;
  /** 服务端算好的本局五轴雷达数据（详情页右栏同源）——全屏层右侧「录像评级」用
   *  （十九期恢复，2026-10-16 张老师定） */
  radarPoints?: VideoAnalysisPoint[];
  /** 综合评级字母（analysis.overall，同右栏口径） */
  radarOverall?: string;
  /** 组内分位基准（2026-10-31 定稿全轴组内比：time/bvs/stnb/thrp/ces/cps 整组行 +
   *  bpp 3BV 三桶行）——全屏试玩结束时的「我的评级」用同一组给玩家本局打分（二十期） */
  radarDists?: Partial<Record<MetricKey, number[]>>;
  /** 气泡池描述（如「高级NF玩家」，2026-10-31）：客户端「我的评级」气泡同源 */
  radarPoolDesc?: string;
  /** 路线规划桶描述（如「高级小图上的NF玩家」；null=整组回退）——客户端同源 */
  radarBppBucketPrefix?: string | null;
  /** 打法（2026-10-31 起：池描述按 NF/FL 拼词用） */
  noflag?: boolean;
  /** 级别与整盘串——全屏层重画 Board 用。
   *  2026-10-31 含旗编码：DB 落库串可能带 F（雷+旗）/X（非雷+旗）编码，
   *  静态封面与 stop() 恢复都按含旗版渲染（coverBoard 同源传引擎） */
  level?: VideoLevel;
  boardStr?: string;
  /** DOMS 精确最少点击数（2026-12-02 替换 ZiNi）：详情页服务端随 video_info
   *  下发，透传回放/试玩引擎数据面板；缺省（旁观页等）面板显示 "*" */
  minClicks?: number | null;
  children: ReactNode;
}) {
  const [status, setStatus] = useState<Status>("idle");
  const [stats, setStats] = useState<ReplayStats | null>(null);
  const [mouseButtons, setMouseButtons] = useState({ left: false, right: false });
  const [fullscreen, setFullscreen] = useState(false);
  /* 鼠标轨迹层开关（2026-11-05 张老师需求）：控制条轨迹钮切换；退出回放不重置
     （再播同一盘直接恢复上次的开关状态，与倍速跨次保留同思路，但倍速有铁律
     要复位而轨迹只是观图辅助——保留更顺手） */
  const [traj, setTraj] = useState(false);
  const toggleTraj = useCallback(() => setTraj((v) => !v), []);
  /* 回放音效开关（2026-11-10 张老师需求）：默认开；初始读模块级 replaySndOn
     （首挂载即 localStorage 值——全局一份开关，每个录像都生效，同会话软导航
     重挂也保留上次选择）；切换即写模块变量+localStorage（跨录像跨会话持久），
     引擎事件入口现读即时生效。消费侧（ReplayBar 按钮）只在回放中
     渲染（用户交互后），SSR 水印无差 */
  const [snd, setSnd] = useState(replaySndOn);
  const toggleSnd = useCallback(() => {
    /* 模块变量在 updater 外同步写：回放引擎 rAF 帧随时可能出声，setState 的
       updater 要等 React 调度，竞态窗口会漏一声（实测关声音瞬间多播一次旗声） */
    writeSndPref(!replaySndOn);
    setSnd(replaySndOn);
  }, []);
  /* 笑脸状态（十七期）：回放引擎 onFace 直通——全屏层计数条消费；
     页面态无消费者不渲染，state 变更开销可忽略（每事件至多一次） */
  const [face, setFace] = useState<FaceKind>("smile");
  /* 解析产物镜像（十七期）：dataRef 的渲染期可读副本——全屏层试玩引擎数据源 */
  const [replayData, setReplayData] = useState<ReplayData | null>(null);
  /* 播放失败气泡（2026-10-16）：文件 404/网络失败等场景，棋盘中央红字提示，
     3.5s 自动消失；再点播放重试（dataRef 已置 null 会重新 fetch） */
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimer = useRef<number | null>(null);
  const notify = useCallback((msg: string) => {
    setNotice(msg);
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 3500);
  }, []);
  useEffect(
    () => () => {
      if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    },
    []
  );
  /* 移动端横屏贴合（2026-10-28 张老师需求）：本页切到横屏时滚动屏幕让棋盘贴顶
     （站头已在 CSS 改随页滚走，globals.css 移动横屏 :has(#video_view) 组）。
     2026-11-01 张老师需求更新：对齐目标从棋盘 .play_board 改为银框 .pb_frame
     外缘——「边框顶部和屏幕顶部对齐」（两者静态几何相同，真机上 zoom/工具栏
     收敛期间可能瞬态漂移，以框为目标语义最直接）。
     旋转后布局/页级 zoom 异步收敛，rAF + 350ms/900ms 兜底各滚一次（收敛重滚
     幂等：已贴顶时差值 0 不再滚），横竖屏来回切只有进横屏才动作 */
  useEffect(() => {
    const mq = window.matchMedia("(pointer: coarse) and (orientation: landscape)");
    const onLs = () => {
      if (!mq.matches) return;
      const scrollFlush = () => {
        const frame = document.querySelector<HTMLElement>("#video_view .play_board .pb_frame");
        if (!frame) return;
        const top = frame.getBoundingClientRect().top;
        if (top > 1) window.scrollBy(0, top);
      };
      requestAnimationFrame(scrollFlush);
      window.setTimeout(scrollFlush, 350);
      window.setTimeout(scrollFlush, 900);
    };
    mq.addEventListener("change", onLs);
    return () => mq.removeEventListener("change", onLs);
  }, []);
  /* flop 兜底（rmv / 解析失败）：FlopPlayer 懒挂，挂上后再 playFlop。
     子组件 effect 先于本组件 effect 执行 → 届时 window.flop 已建好；
     播放器 iframe 未就绪时 playFlop 的 pendingUri 队列自动兜底 */
  const [flopUri, setFlopUri] = useState<string | null>(null);
  /* undefined＝未加载；null＝试过但失败（后续直接走 flop，不重复拉取） */
  const dataRef = useRef<ReplayData | null | undefined>(undefined);
  const engineRef = useRef<Engine | null>(null);
  /* 起播请求在途标记（二十一期：startEngine 防抖，见其注释） */
  const loadingRef = useRef(false);

  const uri = srcUrl || `/videos${filepath}`;
  /* 数据拉取专用缓存破坏参数（2026-11-02，353011 案）：文件被服务端重写（统计回填类）后
     ESA 边缘缓存（/videos/ expires 30d）会长时间供旧文件，站内统计面板跟着错——
     带 video_info.update_time 作版本参数精准绕开；flop 兜底播放器 uri 保持不带查询串
     （铁律：flop 播放 URL 绝不能带查询串，拼进扩展名直接报错） */
  const dataUri = fileVer ? `${uri}?v=${fileVer}` : uri;

  useEffect(() => {
    if (flopUri && window.flop) void import("./FlopPlayer").then((m) => m.playFlop(flopUri));
  }, [flopUri]);

  /* 起播核心（二十一期从 play() 抽出，play/playGame 共用）：完成 fetch+parse+
     页面回放引擎启动。返回 true＝引擎就绪（试玩数据源 replayData 已落 state）；
     false＝flop 兜底或加载失败（播放失败气泡 / flop 播放器由本函数内部负责，
     调用方按返回值决定后续，勿再自动进全屏）。 */
  const startEngine = useCallback(async (): Promise<boolean> => {
    /* 回放中/已结束再点＝从头重播（练习页六期口径） */
    if (engineRef.current) {
      engineRef.current.restart();
      setStatus("playing");
      return true;
    }
    /* 请求在途防抖（按钮 disabled 是渲染层，双击同拍竞态在此兜底：
       连续两次 runReplay 会双挂光标 div、双份 rAF——必须挡住） */
    if (loadingRef.current) return false;
    const boardEl = document.getElementById(`board_${boardId}`);
    const wrap = (boardEl?.closest(".play_board") as HTMLElement | null) ?? null;
    const tbody = boardEl?.querySelector("tbody");
    if (!wrap || !tbody) return false;
    const rows = (tbody as HTMLTableSectionElement).rows.length;
    const cols = rows ? (tbody as HTMLTableSectionElement).rows[0].cells.length : 0;
    if (!rows || !cols) return false;
    const ext = (filepath.split(".").pop() || "").toLowerCase();
    if (ext !== "avf" && ext !== "mvf" && ext !== "rmv" && ext !== "evf") {
      // rmf 等站内无解析器的格式 → flop 播放器兜底
      setFlopUri(uri);
      return false;
    }
    loadingRef.current = true;
    setStatus("loading");
    try {
      /* 拆包（2026-12-10）：解析器/引擎在懒 chunk，点播放/试玩才拉（首屏不载）。
         并行预取 VideoReplayFullscreen chunk（BoardExtras/ReplayFullscreen 同文件）：
         「loading」态一提交 React 就会首渲染 BoardExtrasLazy，若彼时 chunk 未就绪
         会 suspend → 触发整页 effect 销毁/恢复周期，dev StrictMode 恢复时会把已
         起播的引擎模拟卸载掉（见文件头 2026-12-11 修复注释）；预取让常规路径
         首渲染时 chunk 已就绪，杜绝 suspend（万一仍慢，Suspense 边界兜底） */
      const [engMod] = await Promise.all([import("./replay-engine"), import("./VideoReplayFullscreen")]);
      if (dataRef.current === undefined) {
        const res = await fetch(dataUri);
        if (!res.ok) throw new FetchError(res.status);
        dataRef.current = engMod.parseReplayData(
          new Uint8Array(await res.arrayBuffer()),
          ext,
          realTimeMs ? Math.round(realTimeMs / 10) : undefined,
          /* 毫秒权威值直传（2026-11-14 367056 案）：csec 域 round(57535/10)=5754
             再 ×10=57540 会丢 5ms——totalMs 必须从 realTimeMs 原值取 */
          realTimeMs
        );
      }
      const data = dataRef.current;
      /* 尺寸不符（盘面与文件对不上，理论不至）或解析失败 → flop 兜底 */
      if (!data || data.w !== cols || data.h !== rows) {
        dataRef.current = null;
        setStatus("idle");
        setFlopUri(uri);
        return false;
      }
      /* 极端并发（加载完成与用户二次点击同拍）：已有引擎就重播，不双开。
         ⚠️ as 断言不可省：顶部 guard 后 TS 把 engineRef.current 收窄为 null
         且跨 await 不失效（TS 不跟踪异步交错），此处真值分支会被推成 never */
      const eng = engineRef.current as Engine | null;
      if (eng) {
        eng.restart();
        setStatus("playing");
        return true;
      }
      engineRef.current = engMod.runReplay({
        wrap,
        tbody: tbody as HTMLTableSectionElement,
        rows,
        cols,
        data,
        onEnd: () => setStatus("ended"),
        onStats: setStats,
        onFace: setFace,
        /* 小鼠标实时态闸门（2026-11-14 张老师定）：按键记录面板关闭时按键态
           更新不进 React——每事件一次的 setState 会让 Provider 整树重渲染
           （含 480 格 Board），掉帧帮凶之一；面板打开后才恢复实时亮灭。 */
        onButtons: (left, right) => {
          if (!isReplayMouseLive()) return;
          setMouseButtons((old) => old.left === left && old.right === right ? old : { left, right });
        },
        /* 静态封面恢复用 DB 含旗串（2026-10-31）：与页面封面同源 */
        coverBoard: boardStr,
        /* DOMS 精确最少点击数（2026-12-02）：详情页下发，数据面板 DOMS 行 */
        minClicks,
      });
      /* 解析产物留 state 一份：全屏层试玩引擎的布雷数据源（渲染期可读） */
      setReplayData(data);
      setStatus("playing");
      return true;
    } catch (e) {
      dataRef.current = null;
      /* 文件拉不到（404/5xx/网络断）：flop 播放器拉同一 URL 也必失败——
         不再弹全屏播放器，改棋盘中央红色气泡提示（2026-10-16 张老师需求：
         录像文件缺失可能是历史屏蔽误删，改判后可恢复，播放失败要能看懂原因） */
      if (e instanceof FetchError) {
        setStatus("idle");
        notify(`录像文件加载失败（${e.status || "网络错误"}），无法播放`);
        return false;
      }
      setStatus("idle");
      setFlopUri(uri);
      return false;
    } finally {
      loadingRef.current = false;
    }
  }, [boardId, filepath, realTimeMs, uri, notify]);

  const play = useCallback(() => {
    void startEngine();
  }, [startEngine]);

  const stop = useCallback(() => {
    engineRef.current?.stop();
    engineRef.current = null;
    setStats(null);
    setMouseButtons({ left: false, right: false });
    setStatus("idle");
    setFace("smile");
    setReplayData(null);
    setSpeedState(1); // 倍速复位（默认永远为 1x，下次起播不残留）
  }, []);

  /* 一键全屏试玩（二十一期，2026-10-21 张老师需求）：等价于依次点
     「播放→全屏→笑脸」三步直达。起播核心 await 成功后进全屏 + 置 autoPlay
     flag（ReplayFullscreen 挂载后自动「点笑脸」进试玩，见其 autoEnterPlay
     effect）；失败（fetch 404 / flop 兜底）不自开全屏——播放失败气泡与
     flop 播放器由 startEngine 内部负责，本函数只按返回值决定后续。 */
  const [autoPlay, setAutoPlay] = useState(false);
  const statusRef = useRef<Status>("idle");
  useEffect(() => {
    statusRef.current = status;
  }, [status]);
  const playGame = useCallback(() => {
    if (statusRef.current === "loading") return; // 加载中重复点：忽略（防双 fetch）
    /* 预检：不支持原地解析的格式（rmv / rmf 等）没有锁盘试玩能力（走 flop
       播放器兜底，无布雷数据）——直接提示，不进全屏 */
    const ext = (filepath.split(".").pop() || "").toLowerCase();
    if (ext !== "avf" && ext !== "mvf" && ext !== "evf") {
      notify("该录像格式不支持试玩（仅 avf / mvf / evf）");
      return;
    }
    void (async () => {
      if (!(await startEngine())) return;
      setFullscreen(true);
      setAutoPlay(true);
    })();
  }, [startEngine, filepath, notify]);

  /* 旧版播放器（2026-10-21 张老师需求）：大播放按钮 hover 气泡里的入口——
     复用 Provider 现成的 flop 懒挂链路（rmv 兜底同款）：setFlopUri(uri) 挂
     FlopPlayer iframe，挂上后 effect 调 playFlop 弹全屏 flop 播放器；
     播放器未就绪时 playFlop 的 pendingUri 队列自动补播，多次点击幂等 */
  const playLegacy = useCallback(() => {
    // 已挂载的播放器必须每次都直接起播：flopUri 不变时 setState 不会触发
    // 上面的 effect，否则同一录像关闭后无法再次进入。
    if (window.flop) void import("./FlopPlayer").then((m) => m.playFlop(uri));
    else setFlopUri(uri);
  }, [uri]);

  const pause = useCallback(() => {
    engineRef.current?.pause();
    setStatus("paused");
  }, []);

  const resume = useCallback(() => {
    if (!engineRef.current) return;
    engineRef.current.resume();
    setStatus("playing");
  }, []);

  const togglePlay = useCallback(() => {
    if (status === "playing") pause();
    else if (status === "paused" || status === "ended") resume();
  }, [status, pause, resume]);

  /* 播放倍速（2026-11-05 张老师需求）：state 驱动控制条钮文案，引擎即时 setSpeed；
     默认永远为 1x——stop（退出回放）即复位，下次起播回到 1x（不落盘不记忆） */
  const [speed, setSpeedState] = useState(1);
  const setSpeed = useCallback((v: number) => {
    setSpeedState(v);
    engineRef.current?.setSpeed(v);
  }, []);

  /* stats 的 ref 镜像：seek 闭包[]化后取总长用（先声明后用；渲染期不写
     ref——同步收进 effect） */
  const statsRef = useRef<ReplayStats | null>(null);
  useEffect(() => {
    statsRef.current = stats;
  }, [stats]);

  const seek = useCallback(
    (csec: number) => {
      const engine = engineRef.current;
      const st = statsRef.current;
      if (!engine || !st) return;
      engine.seek(csec);
      /* 拖到终点＝ended 态（定格终局，播放按钮语义与自然播完一致＝重播） */
      setStatus(csec >= st.totalCsec ? "ended" : "paused");
    },
    []
  );

  /* Esc（练习页同款出口之一）：全屏态 Esc＝只退出全屏（回放继续）；
     页面态 Esc＝退出回放。fullscreenRef 供 stop 前读取最新值（回调闭包新鲜化） */
  const fullscreenRef = useRef(false);
  useEffect(() => {
    fullscreenRef.current = fullscreen;
  }, [fullscreen]);
  useEffect(() => {
    if (status === "idle") return;
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (fullscreenRef.current) setFullscreen(false);
      else stop();
    };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [status, stop]);

  /* 退出回放时同步收起全屏层（stop 全路径出口：Esc/点棋盘/重播按钮均安全） */
  const stopAll = useCallback(() => {
    setFullscreen(false);
    stop();
  }, [stop]);

  /* 一键试玩 flag 回收（二十一期）：stabilized 回调，供 ReplayFullscreen
     的一次性触发 effect 引用 */
  const autoEnterDone = useCallback(() => setAutoPlay(false), []);

  /* 卸载清理（软导航离开页面时停引擎、恢复/释放 DOM） */
  useEffect(
    () => () => {
      engineRef.current?.stop();
      engineRef.current = null;
    },
    []
  );

  /* 观看时长上报（2026-11-10 张老师定：每累计观看 1 分钟记 1 点活跃值）。
     计时口径＝原地回放引擎 playing 且页面前台可见（visibilitychange 切后台
     不计，与 TrackPageView dwell 同款）；暂停/结束/停止不计。上报时机＝
     状态离开 playing、页面隐藏、路由卸载——累计值一次性 beacon（服务端累加）。
     仅登录态有效：接口侧 getSession 判定，未登录静默忽略。
     ⚠️ videoId 缺省不传时不挂计时（Provider 也被非录像页场景复用兜底）。 */
  useEffect(() => {
    if (!videoId) return;
    if (status !== "playing") return;
    let visibleSince = document.visibilityState === "visible" ? performance.now() : 0;
    let visibleMs = 0;
    let flushed = false;
    const currentMs = () => (visibleSince ? visibleMs + (performance.now() - visibleSince) : visibleMs);
    const report = () => {
      if (flushed) return;
      flushed = true;
      const ms = Math.round(currentMs());
      if (ms < 1000) return; // 不足 1 秒不上报（误点/瞬开不计）
      const payload = JSON.stringify({ videoId, watchMs: ms });
      if (navigator.sendBeacon) {
        navigator.sendBeacon("/api/track/watch", new Blob([payload], { type: "text/plain;charset=UTF-8" }));
      } else {
        fetch("/api/track/watch", {
          method: "POST",
          headers: { "Content-Type": "text/plain" },
          body: payload,
          keepalive: true,
        }).catch(() => {});
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        if (visibleSince) {
          visibleMs += performance.now() - visibleSince;
          visibleSince = 0;
        }
        report(); // 切后台即上报已看部分（防关标签页丢失）
      } else if (document.visibilityState === "visible" && !visibleSince) {
        visibleSince = performance.now();
        flushed = false; // 回前台继续累计，允许再次上报
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      report(); // 暂停/结束/停止/卸载（effect cleanup）= 本段观看结束
    };
  }, [status, videoId]);

  return (
    <ReplayCtx.Provider
      value={{
        status,
        leftPressed: mouseButtons.left,
        rightPressed: mouseButtons.right,
        replayData,
        fullscreen,
        play,
        playGame,
        playLegacy,
        stop: stopAll,
        pause,
        resume,
        togglePlay,
        seek,
        speed,
        setSpeed,
        setFullscreen,
        traj,
        toggleTraj,
        snd,
        toggleSnd,
      }}
    >
      <ReplayStatsCtx.Provider value={{ stats }}>
        {children}
        {/* 光标贴图定义（隐藏 svg defs，含 #cursor-arrow） */}
        <FlopSprites />
        <Suspense fallback={null}>{flopUri && <FlopPlayer />}</Suspense>
        {/* 播放失败提示（2026-10-16）：棋盘中央红色气泡（文件 404 等场景，
            flop 播放器拉同一 URL 也必失败，不再弹全屏播放器） */}
        {notice && <div className="replay_notice" role="alert">{notice}</div>}
        {/* 全屏回放层（十期）：遮罩 + 自适应布局，点遮罩退出。
            十七期：复用练习页游戏界面（银框+计数条+笑脸），撤右栏评级；
            引擎启动时若已全屏，直接以全屏棋盘为宿主 */}
        {fullscreen && level && boardStr && (
          <Suspense fallback={null}>
            <ReplayFullscreen
              level={level}
              boardId={boardId}
              boardStr={boardStr}
              minClicks={minClicks}
              status={status}
              replayData={replayData}
              leftPressed={mouseButtons.left}
              rightPressed={mouseButtons.right}
              engineFace={face}
              radarPoints={radarPoints}
              radarOverall={radarOverall}
              radarDists={radarDists}
              radarPoolDesc={radarPoolDesc}
              radarBppBucketPrefix={radarBppBucketPrefix}
              noflag={noflag}
              autoEnterPlay={autoPlay}
              onAutoEnterDone={autoEnterDone}
              onToggle={togglePlay}
              onPause={pause}
              onSeek={seek}
              onResume={resume}
              speed={speed}
              onSpeed={setSpeed}
              onExit={() => setFullscreen(false)}
            />
          </Suspense>
        )}
      </ReplayStatsCtx.Provider>
    </ReplayCtx.Provider>
  );
}

export function VideoReplayBoard({
  id,
  level,
  board,
}: {
  id: number;
  level: VideoLevel;
  board: string;
}) {
  const t = useT(); // 播放按钮 title/aria 随语言（2026-12-09）；须在 useContext 判空之前——Hook 不可条件调用
  const ctx = useContext(ReplayCtx);
  if (!ctx) return null;
  const replaying = ctx.status !== "idle";
  /* 十期（2026-10-16 张老师需求）：高级盘充分使用左栏版图宽度；
     中级 1.5 倍（2026-11-05 张老师定：1.25 嫌不够再加，放大逻辑同初级）、初级 2.6 倍（十七期）。
     比例口径与依据见 globals.css .zoom_* 注释 */
  const zoomCls = level === "exp" ? "zoom_exp" : level === "int" ? "zoom_int" : "zoom_beg";
  return (
    <div className="playable">
      {/* 结构沿用原 BoardPlay：.play_board 浮动收缩盒＝棋盘本体，回放光标挂这里。
          引擎定位走 board_{id}（Provider 传 boardId），此处无需 ref */}
      {/* 九期：回放中在棋盘左侧弹数据面板（十期 portal 挂 body，摆脱盒裁剪）；
          全屏层打开时页面态面板收起（全屏层自带面板） */}
      <div
        className={`play_board ${zoomCls}`}
        title={replaying ? t("点击退出回放") : t("点击播放在线录像")}
        onDragStart={(e) => e.preventDefault()} /* 游戏容器禁拖放（2026-10-24）：防原生拖拽 🚫 光标 */
        onClick={() => {
          if (ctx.status === "idle") ctx.play();
          else if (ctx.status !== "loading") ctx.stop();
        }}
      >
        {/* 地图银框（2026-10-21 张老师需求：像练习页那样加边框，但不要计时器
            和笑脸）——复刻 #online_play .gwrap 的凸起银框形态，计数条不加；
            框在版图 zoom 域内随盘同缩（练习页 zoom 挂 gwrap 同款）。回放引擎
            光标定位按运行时量取 table 相对 wrap 偏移，加框自动适应 */}
        <div className="pb_frame">
          <Board id={id} level={level} board={board} size={16} vec />
        </div>
        {/* 掉帧优化（2026-11-14）：面板/控制条/轨迹层/小鼠标全部拆进 BoardExtras
            （单独订阅高频 stats context）——回放中每 100ms 的 stats tick 不再
            重渲染本组件与 480 格 Board 的虚拟 DOM */}
        {replaying && !ctx.fullscreen && (
          <Suspense fallback={null}>
            <BoardExtrasLazy id={id} level={level} />
          </Suspense>
        )}
        {!replaying && (
          <button
            type="button"
            className="play_overlay"
            aria-label={t("播放在线录像")}
            onClick={(e) => {
              e.stopPropagation();
              ctx.play();
            }}
          >
            {/* 三角路径包围盒精确居中（2026-10-16 十三期：bbox x∈[5.85,18.15]、
                y∈[4.11,19.89]，中心 (12,12)＝viewBox 中心）——旧路径 bbox 偏右 2.15
                再叠 CSS margin 补偿，初级高倍 zoom 下明显偏右（张老师报） */}
            <svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor" aria-hidden="true">
              <path d="M5.85 5.14v13.72c0 .96 1.05 1.54 1.86 1.03l10.44-6.86a1.22 1.22 0 0 0 0-2.06L7.71 4.11C6.9 3.6 5.85 4.18 5.85 5.14z" />
            </svg>
          </button>
        )}
      </div>
    </div>
  );
}

/** 「播放」「试玩」按钮（2026-11-14 张老师定口径变更）：
 *  播放——**固定调用 flop 播放器**（playLegacy）播放本录像；点游戏画面
 *  （VideoReplayBoard 的 .play_board / 播放浮层）才是站内原地回放。
 *  原 hover「使用Flop Player播放」气泡与按钮本职重合，撤除。
 *  加载中禁用。
 *  试玩（二十一期）——一键直达全屏试玩（等价点全屏按钮后再点笑脸），
 *  锁定本录像布雷不可更改；首点自动 fetch+起播再进全屏。
 *  图标＝手柄（游戏手柄＝亲手玩一盘的语义，与播放三角/下载箭头区分）。 */
export function VideoReplayButton() {
  const ctx = useContext(ReplayCtx);
  // ⚠️ t 必须在任何 early-return 之前取（Hooks 规则），不能放在 if (!ctx) 之后
  const t = useT();
  if (!ctx) return null;
  const { status } = ctx;
  const label = status === "loading" ? t("加载中…") : t("播放");
  return (
    <>
      <button type="button" onClick={ctx.playLegacy} disabled={status === "loading"}>
        <svg className="btn_icon" viewBox="0 0 18 18" width="18" height="18" fill="currentColor" aria-hidden="true">
          <path d="M4.5 3v12c0 .85.93 1.36 1.64.91l9.2-6a1.07 1.07 0 0 0 0-1.82l-9.2-6A1.07 1.07 0 0 0 4.5 3z" />
        </svg>
        {label}
      </button>
      <button
        type="button"
        onClick={ctx.playGame}
        disabled={status === "loading"}
        title={t("全屏试玩本局盘面（锁定本录像布雷，不计成绩不上传）")}
      >
        <svg className="btn_icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          {/* 手柄主体 + 叉键 + 两键——「亲手玩」语义 */}
          <path d="M7.5 7h9a5.5 5.5 0 0 1 5.35 4.25l.9 4.2a2.6 2.6 0 0 1-4.62 2.2l-1.42-1.9a1.5 1.5 0 0 0-1.2-.6H8.49a1.5 1.5 0 0 0-1.2.6l-1.42 1.9a2.6 2.6 0 0 1-4.62-2.2l.9-4.2A5.5 5.5 0 0 1 7.5 7z" />
          <path d="M8 10.2v3.6M6.2 12h3.6" />
          <path d="M15.8 11.2h.01M18 13.4h.01" />
        </svg>
        {t("试玩")}
      </button>
    </>
  );
}

