// 列表页码滑条（2026-10-14 张老师需求，设计稿 design/page-slider-v1.html；当晚二轮改版）：
// 排行 / BV 榜 / 进步榜 / 录像 / 论坛 / 用户主页动态·录像 共用。整行合一布局：
//   [···加载更多(三圆点)] [◀] [━━━━━━━滑轨] [▶] [第 n / N 页]
// · 加载更多按钮只显示三个圆点（···），放滑条左侧（有更多才显示；全部加载后隐藏）
// · 滑块前方 = 暗金色粗条（已浏览进度），其余轨道暗灰
// · 拖拽松手立即加载（无防抖，张老师 2026-10-14 定），在途请求由 Feed 侧序号门槛作废
// · 交互：拖轨道 / ◀▶ ±1 页 / 键盘 ←→ Home End。
//   点击轨道（含 ≤4px 死区内微拖，2026-12-10 张老师需求）不再直接跳页，而是
//   在滑块处浮现「第 __ 页 [跳转]」输入气泡（ps_jump，ps_bubble 加长版），
//   输入页码后点「跳转」/ 回车跳页；Esc / 点气泡外关闭；拖出死区即视为拖拽。
//   在途请求期间拖拽仍可预览（2026-10-15 修复）：松手目标页暂存，请求落地自动补发，
//   不再吞手势（原实现在途按下整段手势被吞，「拖回第 1 页没反应」的根因）
// · 无 JS 降级：整行隐藏（列表仍可浏览首屏）

"use client";

import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { useT } from "./LocaleProvider";

/** 点击死区（px）：轨道上位移 ≤ 此值的按按视为「点击」弹跳页气泡，超过才算拖拽 */
const DEAD_ZONE_PX = 4;

export function PageSlider({
  page,
  pages,
  loading,
  onGoto,
  hasMore,
  onMore,
}: {
  /** 当前浏览页 */
  page: number;
  /** 总页数 */
  pages: number;
  loading: boolean;
  /** 换页请求（Feed 保证严格一页语义；loading 在途时不会再触发） */
  onGoto: (page: number) => void;
  /** 是否还有更多（控制左侧 ··· 按钮；false 时隐藏） */
  hasMore: boolean;
  /** 加载更多请求（递增批量由 Feed 侧 nextBatchSize 决定） */
  onMore: () => void;
}) {
  const railRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const t = useT();
  const [dragPage, setDragPage] = useState<number | null>(null); // 拖动中的预览页码
  // 跳页输入气泡（2026-12-10 张老师需求）：点击轨道（死区内）弹出，输入页码跳转
  const [jumpOpen, setJumpOpen] = useState(false);
  const [jumpVal, setJumpVal] = useState("");
  const jumpOpenRef = useRef(false);
  useEffect(() => {
    jumpOpenRef.current = jumpOpen;
  });
  // 点击 vs 拖拽判定：按下记起点 X，位移超出死区才激活拖拽；未激活的松手=点击
  const pressXRef = useRef<number | null>(null);
  const activatedRef = useRef(false);

  // 拖动中停顿即加载（2026-10-14 三轮，张老师要求）：滑块停留在某页 ≥500ms 触发加载，
  // 不必等松手；停顿期间继续拖动（页码变化）则重置计时。全部走 ref（事件回调用），
  // 不在渲染期读写（react-hooks/refs）。
  const dwellTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastDwellPage = useRef<number | null>(null);
  const dragPageRef = useRef<number | null>(null);
  const onGotoRef = useRef(onGoto);
  const pageRef = useRef(page);
  const loadingRef = useRef(loading);
  // 松手/停顿目标页暂存（2026-10-15 修复「拖回第 1 页没反应」）：在途请求（loading）期间
  // 松手的翻页意图不再被丢弃——暂存目标页，等 loading 变 false 的瞬间自动补发。
  const queuedGoto = useRef<number | null>(null);
  useEffect(() => {
    onGotoRef.current = onGoto;
    pageRef.current = page;
    loadingRef.current = loading;
  });
  // loading 一落地立即补发暂存的翻页意图（onGoto 内部自带 if (loading) return 兜底）
  useEffect(() => {
    if (!loading && queuedGoto.current !== null) {
      const p = queuedGoto.current;
      queuedGoto.current = null;
      if (p !== pageRef.current) onGotoRef.current(p);
    }
  }, [loading]);

  function armDwell(p: number) {
    if (dwellTimer.current) clearTimeout(dwellTimer.current);
    if (loadingRef.current) return; // 加载中不排队 dwell（松手/停止后再说）
    if (p !== lastDwellPage.current) {
      lastDwellPage.current = p;
      dwellTimer.current = setTimeout(() => {
        dwellTimer.current = null;
        if (dragPageRef.current === p && p !== pageRef.current && !loadingRef.current) {
          onGotoRef.current(p);
        }
      }, 500);
    }
  }
  function disarmDwell() {
    if (dwellTimer.current) {
      clearTimeout(dwellTimer.current);
      dwellTimer.current = null;
    }
    lastDwellPage.current = null;
  }
  // 卸载清计时器
  useEffect(() => () => disarmDwell(), []);

  // 单页也渲染整行（2026-10-15 张老师要求：翻页控件只有一页时显示但全部灰色不可点）——
  // single 态：无 ··· 按钮、◀▶ 禁用、滑块停左端（pct 恒 0%，与正常态第 1 页同位）、
  // 进度条空、页码「第 1 / 1 页」（同日二轮：张老师要求滑块在左侧而非右侧）
  const single = pages <= 1;

  const pct = (p: number) => (single ? 0 : ((p - 1) / (pages - 1)) * 100);
  const pageFromX = (clientX: number) => {
    const rect = railRef.current!.getBoundingClientRect();
    // 像素→页码映射必须对齐滑块的视觉行程 [7px, W-7px]（14px 滑块两端各缩 7px，
    // 与 ps_track left/right:7px 一致）：拖到视觉最左端=第 1 页、最右端=第 N 页。
    // （2026-10-15 修复：原实现按全宽 [0,W] 映射，拖到左端只能到约第 7/W×N+1 页，
    // 榜单页数多时永远拖不回第 1 页——369 页差 6 页、2 万页差两百多页）
    const t = Math.min(1, Math.max(0, (clientX - rect.left - 7) / Math.max(1, rect.width - 14)));
    return Math.min(pages, Math.max(1, Math.round(t * (pages - 1)) + 1));
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    // 在途请求（loading）也允许拖拽预览（2026-10-15 修复）：原实现在途时按下直接 return，
    // 整段手势被吞——拖到后面触发加载后的几百 ms~几秒内再拖（典型：立刻拖回第 1 页）
    // 完全无响应，松手意图也被丢弃。现在按下始终建立拖拽，松手时若仍在途则暂存目标页。
    if (single) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pressXRef.current = e.clientX;
    activatedRef.current = false; // 先不进拖拽：位移出死区才激活（点按只弹跳页气泡）
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (pressXRef.current === null) return;
    if (!activatedRef.current) {
      // 死区（2026-12-10）：位移 ≤4px 仍算点击，不进拖拽、不预览
      if (Math.abs(e.clientX - pressXRef.current) <= DEAD_ZONE_PX) return;
      activatedRef.current = true;
      if (jumpOpenRef.current) {
        jumpOpenRef.current = false;
        setJumpOpen(false); // 开始真拖拽 → 收起跳页气泡
      }
    }
    const p = pageFromX(e.clientX);
    if (p !== dragPageRef.current) {
      dragPageRef.current = p;
      setDragPage(p);
      armDwell(p); // 页码变了 → 重置 500ms 计时
    }
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (pressXRef.current === null) return;
    const wasDrag = activatedRef.current;
    pressXRef.current = null;
    activatedRef.current = false;
    if (!wasDrag) {
      // 点击（死区内不拖）：不跳页，在滑块处弹「第 __ 页 [跳转]」输入气泡
      if (!jumpOpenRef.current) setJumpVal(""); // 重复点击轨道保留已输入内容
      jumpOpenRef.current = true;
      setJumpOpen(true);
      return;
    }
    // 目标 = 拖动中最后预览的页码（dragPageRef）。不用 pageFromX(e.clientX) 重算——
    // 停顿加载后 ps_label 文字变宽（「第 1」→「第 185」）会挤窄轨道，同一 clientX
    // 会映射到偏后的页（2026-10-14 三轮实测 185→189 误跳）
    const target = dragPageRef.current ?? pageFromX(e.clientX);
    disarmDwell();
    dragPageRef.current = null;
    setDragPage(null);
    if (target !== page) {
      if (loading) queuedGoto.current = target; // 在途：暂存，loading 落地自动补发
      else onGoto(target); // 松手立即加载（无防抖）
    }
  };
  const onPointerCancel = () => {
    disarmDwell();
    pressXRef.current = null;
    activatedRef.current = false;
    dragPageRef.current = null;
    setDragPage(null);
  };

  function closeJump() {
    jumpOpenRef.current = false;
    setJumpOpen(false);
  }
  // 气泡开着时，点滑条以外任意处关闭（capture 先于页内其它 handler，判定干净）
  useEffect(() => {
    if (!jumpOpen) return;
    const onDocPointerDown = (e: PointerEvent) => {
      if (rootRef.current && e.target instanceof Node && !rootRef.current.contains(e.target)) {
        jumpOpenRef.current = false;
        setJumpOpen(false);
      }
    };
    document.addEventListener("pointerdown", onDocPointerDown, true);
    return () => document.removeEventListener("pointerdown", onDocPointerDown, true);
  }, [jumpOpen]);

  function submitJump() {
    const n = parseInt(jumpVal, 10);
    if (Number.isNaN(n)) return; // 空 / 非数字：不跳不关，等用户改
    const target = Math.min(pages, Math.max(1, n)); // 越界钳回 [1, pages]
    closeJump();
    if (target !== pageRef.current) {
      if (loadingRef.current) queuedGoto.current = target; // 在途：暂存，loading 落地自动补发
      else onGotoRef.current(target);
    }
  }

  const showPage = dragPage ?? page;
  const dragging = dragPage !== null;

  return (
    <div
      ref={rootRef}
      className={"page_slider" + (dragging ? " dragging" : "") + (loading ? " pending" : "") + (single ? " single" : "")}
      role="slider"
      tabIndex={single ? -1 : 0}
      aria-label={t("页码")}
      aria-valuemin={1}
      aria-valuemax={pages}
      aria-valuenow={showPage}
      onKeyDown={(e) => {
        if (loading || single) return;
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          if (page > 1) onGoto(page - 1);
        } else if (e.key === "ArrowRight") {
          e.preventDefault();
          if (page < pages) onGoto(page + 1);
        } else if (e.key === "Home") {
          e.preventDefault();
          if (page !== 1) onGoto(1);
        } else if (e.key === "End") {
          e.preventDefault();
          if (page !== pages) onGoto(pages);
        }
      }}
    >
      {hasMore && (
        <button
          type="button"
          className="ps_more"
          disabled={loading}
          onMouseDown={noFocus}
          onClick={onMore}
          aria-label="加载更多"
          data-tip={t("加载更多")}
        >
          <i />
          <i />
          <i />
        </button>
      )}
      <button
        type="button"
        className="ps_btn prev"
        disabled={loading || single || page <= 1}
        onMouseDown={noFocus}
        onClick={() => onGoto(page - 1)}
        aria-label={t("上一页")}
      >
        ◀
      </button>
      <div
        ref={railRef}
        className="ps_rail"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
      >
        <div className="ps_track">
          {/* 滑块前方 = 暗金粗条（已浏览进度）；后方轨道暗灰 */}
          <div className="ps_fill" style={{ width: `${pct(showPage)}%` }} />
        </div>
        <div className="ps_thumb" style={{ left: `calc(7px + (100% - 14px) * ${pct(showPage) / 100})` }} />
        {!jumpOpen && (
          <div className="ps_bubble" style={{ left: `calc(7px + (100% - 14px) * ${pct(showPage) / 100})` }}>
            {t("第")} {showPage} {t("页")}
          </div>
        )}
        {jumpOpen && (
          <div
            className="ps_bubble ps_jump"
            style={{ left: `calc(7px + (100% - 14px) * ${pct(showPage) / 100})` }}
            onPointerDown={(e) => e.stopPropagation()} // 气泡内点按不进滑轨手势（否则 capture 吞掉输入框/按钮点击）
            onKeyDown={(e) => e.stopPropagation()} // 输入框按键（含 ←→）不进 slider 键盘翻页
          >
            {t("第")}
            <input
              className="ps_jump_input"
              value={jumpVal}
              inputMode="numeric"
              autoComplete="off"
              maxLength={7}
              autoFocus
              aria-label={t("输入页码")}
              // 宽度 = 最大页码位数 + 1 位预留（2026-12-10 张老师：固定 64px 太宽）
              style={{ width: `calc(${String(pages).length + 1}ch + 14px)` }}
              onChange={(e) => setJumpVal(e.target.value.replace(/\D/g, ""))}
              onKeyDown={(e) => {
                if (e.key === "Enter") submitJump();
                else if (e.key === "Escape") closeJump();
              }}
            />
            {t("页")}
            <button type="button" className="ps_jump_btn" onMouseDown={noFocus} onClick={submitJump}>
              {t("跳转")}
            </button>
          </div>
        )}
      </div>
      <button
        type="button"
        className="ps_btn next"
        disabled={loading || single || page >= pages}
        onMouseDown={noFocus}
        onClick={() => onGoto(page + 1)}
        aria-label={t("下一页")}
      >
        ▶
      </button>
      <span className="ps_label">
        {t("第")} <b>{showPage}</b> / {pages} {t("页")}
      </span>
    </div>
  );
}

const noFocus = (e: ReactMouseEvent<HTMLButtonElement>) => e.preventDefault();

/** 递增批量序列（2026-10-14 张老师需求：加载更多每次批量翻倍、100 封顶）：
 *  首击 = 一页（与首屏语义衔接），之后按整页倍数翻倍，封顶 100 条。
 *  必须取整页数（Math.ceil），否则页码语义错位。 */
export function nextBatchSize(step: number, basePageSize: number): number {
  if (step <= 0) return basePageSize;
  const n = basePageSize * 2 ** step;
  return Math.min(n, 100);
}

/** 最近翻过页的 LRU 缓存（≤30 页，回跳零请求） */
export class PageCache<T> {
  private map = new Map<number, T>();
  touch(p: number) {
    const v = this.map.get(p);
    this.map.delete(p);
    if (v !== undefined) this.map.set(p, v);
  }
  set(p: number, v: T) {
    this.map.delete(p);
    this.map.set(p, v);
    if (this.map.size > 30) this.map.delete(this.map.keys().next().value as number);
  }
  get(p: number): T | undefined {
    const v = this.map.get(p);
    if (v !== undefined) this.touch(p); // 命中即提前（LRU）
    return v;
  }
  has(p: number) {
    return this.map.has(p);
  }
}
