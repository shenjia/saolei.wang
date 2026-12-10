"use client";

// 全局快捷搜索浮窗（2026-11-30 张老师需求）：任意页面按 / 弹出半透明遮罩 +
// 居中搜索框，可搜玩家、录像、帖子、比赛；条目前带类型徽标「玩家/录像/帖子/比赛」。
// · / → 全量搜索；# → 只搜玩家（Placeholder「按ID/姓名搜索玩家」，2026-11-30 二轮）
//   两键都只在焦点不在输入类元素时生效（输入框里打 / 或 # 是正常输入）
// · 汉字 → 玩家 / 帖子标题 / 比赛名；纯数字 → 用户ID + 录像ID（玩家永远在前，API 序保证）
// · 带小数点的数字 → 按时间成绩搜录像（2026-11-30 张老师需求，口径与 /video 列表
//   时间搜索同源；行内成绩 scoreTime 3 位小数精确毫秒显示）
// · 行内身份（2026-11-30 二轮）：玩家=#ID 中文名（英文名）+性别标记+军衔（称号）；
//   录像=#ID 级别 成绩 NF +上传者姓名+性别+军衔；帖子=标题 +右侧作者姓名+性别+军衔。
//   称号对 {m,c} 由 TitleBadge 按观看者体系渲染，与全站行内口径一致
// · 防抖 250ms 调 /api/global-search（与排行/录像搜索下拉同节奏）
// · ↑↓ 选择、Enter 打开、Esc/点遮罩关闭；输入框聚焦时按 / 正常输入不触发本浮窗
// · 底部操作提示只在输入了内容开始搜索后显示（2026-11-30 二轮）
// · # 玩家搜索无结果 → 「没有找到符合条件的玩家，试试全局搜索？」（金色可点，
//   点击切回全量模式用相同关键字重查，2026-11-30 张老师需求）
// · 登录闸（2026-12-01 张老师需求）：仅登录可用——未登录时按 / 或 #、点导航搜索
//   图标/移动菜单项，一律转弹全局登录浮窗（派发 app:login，LoginModal 未登录时
//   恒挂根布局，与感言赞/踩、比赛报名同口径）；loggedIn 由根布局 RSC 传入，
//   登录成功 LoginModal router.refresh() 后自动翻转为 true。浮窗打开后服务端
//   401（会话过期等）兜底同样转弹登录浮窗
// · 搜索落盘（2026-12-01 张老师需求）：每次搜索动作收敛为一行 search_log——
//   settle 防抖 1.5s（输入停止 1.5s 才落行，连续输入「173」只统计 173，中间态
//   1/17 等不到 settle 不落）；点击结果跳转时回填 target（已落行 updateMany 补
//   target / 未落行直接带 target 插入）；关闭浮窗时未落行的词补落（无跳转）。
//   查询防抖（250ms）照旧打 /api/global-search，与落盘互不影响
// · 空间不够隐藏军衔文字（2026-12-01 张老师需求）：行内主文本折叠出省略号
//   （scrollWidth > clientWidth）即判空间不够，给该行挂 .gs_tight——CSS 隐藏
//   军衔/称号文字只留徽章图标（旧体系彩字整枚隐藏）；窗口 resize 重测
// · 样式复用登录浮窗的暗玻璃语言（Monokai 色 #272822/#49483e/#f8f8f2）

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { LEVEL_NAMES } from "@/lib/config";
import { scoreTime } from "@/lib/format";
import { TitleBadge } from "./TitleBadge";
import { useT as useTR, useLocale } from "./LocaleProvider";

type TitlePair = { m: string; c: { name: string; color: string } | null };

type GsResult =
  | {
      type: "player";
      id: number;
      name: string;
      englishName: string | null;
      sex: number;
      title: TitlePair;
    }
  | {
      type: "video";
      id: number;
      level: string;
      realTime: number | null;
      nf: boolean;
      uname: string;
      usex: number;
      title: TitlePair;
    }
  | {
      type: "post";
      id: number;
      title: string;
      uname: string;
      usex: number;
      atitle: TitlePair;
    }
  | { type: "tour"; id: number; name: string; start: number; end: number }
  /** 术语（2026-11-30 张老师需求）：无跳转，点击/Enter 展开全文 */
  | { type: "term"; name: string; def: string };

/* 反作弊自家节点注册表（2026-12-02 张老师报误判「【整页覆盖层】gsearch_overlay」）：
   本组件恒挂根布局 body 直子层、.op_root **之外**——练习页排行局中按 / 弹出时，
   fixed 全屏遮罩盖住棋盘，被 OnlinePlay 全树普查/body 观察器判「外来覆盖层」。
   与 Toast/LiveNotifyHost/OnlineWatchBar 同模式：遮罩根元素 ref 回调入册
   （WeakSet 对象身份），OnlinePlay.isOwnNode 沿祖先链命中即放行整棵子树。
   绝不按 class 放行（class 会被攻击者模仿） */
const ownGsearchNodes = new WeakSet<Element>();

/** 该元素是否为本组件渲染的真实搜索浮层（含历史元素，卸载由 WeakSet 自动回收） */
export function isRegisteredGlobalSearch(el: Element): boolean {
  return ownGsearchNodes.has(el);
}

/** 类型徽标文案键（2026-12-10 i18n）：用**作用域键**而非通用词——词典里「玩家→players」
 *  「录像→Videos」「比赛→Tournaments」是别处按各自语境定的译法（大小写/单复数不一），
 *  直接复用会让徽标形态参差；徽标要的是同形态的单个名词。键带括号注释，中英文都在词典显式给值
 *  （zh 的 t() 缺键回落键本身，带注释的键不能靠缺键回退）。 */
const TYPE_LABELS: Record<GsResult["type"], string> = {
  player: "玩家（全局搜索类型徽标）",
  video: "录像（全局搜索类型徽标）",
  post: "帖子（全局搜索类型徽标）",
  tour: "比赛（全局搜索类型徽标）",
  term: "术语（全局搜索类型徽标）",
};

/** 外部打开入口（2026-11-30 张老师需求）：桌面导航搜索图标与移动版菜单项派发，
 *  GlobalSearch 内部监听后弹出对应模式（免再引一层 context，组件恒挂根布局） */
export function openGlobalSearch(mode: "all" | "user" = "all") {
  window.dispatchEvent(new CustomEvent("gsearch:open", { detail: { mode } }));
}

function tourStatus(start: number, end: number): string {
  const now = Date.now() / 1000;
  // 2026-12-10 i18n：返回作用域键，调用处过词典（「进行中」「已结束」别处可能有不同语境译法）
  if (now < start) return "未开始（全局搜索比赛状态）";
  if (now <= end) return "进行中（全局搜索比赛状态）";
  return "已结束（全局搜索比赛状态）";
}

/** 性别标记（全站 .gender 精灵图：legacy-2013.css 14x14） */
function Gender({ sex }: { sex: number }) {
                                           const tr = useTR();
  return <span className={`gender ${sex ? "male" : "female"}`} aria-label={sex ? tr("男") : tr("女")} />;
}

/** 军衔（称号）徽章：TitleBadge 按观看者体系渲染军衔制/旧版称号 */
function Rank({ pair }: { pair: TitlePair }) {
  return <TitleBadge title={pair.m} classic={pair.c} badgeSize={16} />;
}

function rowHref(r: GsResult): string {
  switch (r.type) {
    case "player":
      return `/user/${r.id}`;
    case "video":
      return `/video/${r.id}`;
    case "post":
      return `/bbs/${r.id}`;
    case "tour":
      return `/tournaments/${r.id}`;
    case "term":
      return "/page/help/word"; // 术语不跳转（走 activateTerm 展开全文），仅兜底
  }
}

function RowMain({ r }: { r: GsResult }) {
  const tr = useTR();
  const locale = useLocale();
  switch (r.type) {
    case "player":
      // #ID（暗灰） 中文名 + 性别标记 + 军衔（称号）；英文名最右侧暗灰
      return (
        <>
          {/* 英文站（2026-12-10 张老师定）：与个人主页同口径——英文名在前、中文名放括号
              （<h1>Zhang Shen Jia</h1><h2>(张砷镓)</h2>），括号名灰字小一号紧跟主名，右侧不再
              重复挂英文名；无英文名的玩家回落中文主名。中文站形态不变。 */}
          <span className="gsearch_main">
            <span className="gs_id">#{r.id}</span>{" "}
            {locale === "en" && r.englishName ? (
              <>
                {r.englishName}
                <span className="gs_cn">({r.name})</span>
              </>
            ) : (
              r.name
            )}
          </span>
          <Gender sex={r.sex} />
          <Rank pair={r.title} />
          {locale === "en" && r.englishName ? null : (
            <>
              <span className="gsearch_spacer" />
              {r.englishName && <span className="gs_en">{r.englishName}</span>}
            </>
          )}
        </>
      );
    case "video": {
      // #ID（暗灰） 级别（绿橙金） 成绩（亮灰加粗，scoreTime 3 位小数） NF（金色）+右侧上传者身份
      const lvKey = ["beg", "int", "exp"].includes(r.level) ? r.level : "";
      const lv = LEVEL_NAMES[r.level as keyof typeof LEVEL_NAMES] ?? r.level;
      return (
        <>
          <span className="gsearch_main">
            <span className="gs_id">#{r.id}</span>{" "}
            <span className={lvKey ? `gs_lv gs_lv_${lvKey}` : undefined}>{lv}</span>
            {r.realTime != null && <span className="gs_time"> {scoreTime(r.realTime)}</span>}
            {r.nf && <span className="gs_nf"> NF</span>}
          </span>
          <span className="gsearch_spacer" />
          <span className="gsearch_author">{r.uname}</span>
          <Gender sex={r.usex} />
          <Rank pair={r.title} />
        </>
      );
    }
    case "post":
      // 标题 + 右侧作者身份（玩家姓名、性别标记、军衔（称号））
      return (
        <>
          <span className="gsearch_main">{r.title}</span>
          <span className="gsearch_spacer" />
          <span className="gsearch_sub">
            {r.uname}
            <Gender sex={r.usex} />
            <Rank pair={r.atitle} />
          </span>
        </>
      );
    case "tour":
      return (
        <>
          <span className="gsearch_main">{r.name}</span>
          <span className="gsearch_spacer" />
          <span className="gsearch_sub">{tr(tourStatus(r.start, r.end))}</span>
        </>
      );
    case "term":
      // 术语：名称 + 定义（默认单行省略号；.gs_term_open 展开为全文，见 CSS）
      return (
        <span className="gs_term_body">
          {/* 术语名与解释随语言（2026-12-10 张老师要求「搜索所有术语的解释也应该有翻译」）：
              ms-terms.ts 保持中文为词典键，解释 75 条全量入英文词典 */}
          <span className="gsearch_main">{tr(r.name)}</span>
          <span className="gs_def">{tr(r.def)}</span>
        </span>
      );
  }
}

export function GlobalSearch({ loggedIn }: { loggedIn: boolean }) {
                                                                   const tr = useTR();
  const [open, setOpen] = useState(false);
  /** all=全量（/ 键）；user=只搜玩家（# 键，API scope=user） */
  const [mode, setMode] = useState<"all" | "user">("all");
  const [q, setQ] = useState("");
  const [results, setResults] = useState<GsResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [active, setActive] = useState(0);
  /** 展开状态的术语行下标（2026-11-30 张老师：点击/Enter 术语 → 清空其他项并展开全文） */
  const [termOpen, setTermOpen] = useState<number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  /** 结果列表 DOM（空间不够检测：逐行测 .gsearch_main 是否溢出） */
  const listRef = useRef<HTMLUListElement>(null);
  const router = useRouter();

  // ---------- 搜索落盘（2026-12-01，口径见文件头注） ----------
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 当前关键词已落行的 id（settle 落行后才有；跳转时据此回填 target） */
  const logIdRef = useRef<number | null>(null);
  /** go() 已自行落盘并跳转，随后的 close() 不再 flush（防同词落两行） */
  const skipFlushRef = useRef(false);

  function clearSettle() {
    if (settleTimerRef.current) {
      clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  }

  /** settle 落行：输入停止 1.5s 后记一次搜索（连续输入只统计最后一次） */
  function scheduleLog(kw: string, m: "all" | "user") {
    settleTimerRef.current = setTimeout(() => {
      settleTimerRef.current = null;
      fetch("/api/search-log", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ q: kw, scope: m }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d?.id) logIdRef.current = d.id;
        })
        .catch(() => {});
    }, 1500);
  }

  /** 关键词/模式变化：重置落盘状态，重新等 settle */
  useEffect(() => {
    if (!open) return;
    logIdRef.current = null;
    clearSettle();
    const kw = q.trim();
    if (kw) scheduleLog(kw, mode);
    return clearSettle; // q/mode 再变或组件卸载时撤销未触发的落行
  }, [q, open, mode]);

  /** 关浮窗 flush：未 settle 的词补落一行（无跳转）；已落行/空词/跳转路径不动 */
  function flushPendingLog() {
    clearSettle();
    if (skipFlushRef.current) {
      skipFlushRef.current = false;
      return;
    }
    const kw = q.trim();
    if (!kw || logIdRef.current != null) return;
    fetch("/api/search-log", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ q: kw, scope: mode }),
      keepalive: true,
    }).catch(() => {});
  }

  // 全站监听 / 与 #：焦点不在输入类元素时按下才弹出（输入框里打 / 或 # 是正常输入）。
  // 登录闸（2026-12-01 张老师需求）：未登录一律转弹登录浮窗，不打搜索接口
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.key !== "/" && e.key !== "#") || e.ctrlKey || e.metaKey || e.altKey || e.isComposing)
        return;
      const t = e.target as HTMLElement | null;
      if (
        t &&
        t.closest(
          "input, textarea, select, [contenteditable='true'], [contenteditable='plaintext-only']"
        )
      )
        return;
      e.preventDefault();
      if (!loggedIn) {
        window.dispatchEvent(new CustomEvent("app:login"));
        return;
      }
      setMode(e.key === "#" ? "user" : "all");
      setOpen(true);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [loggedIn]);

  // 导航图标/移动菜单点击打开（HeaderSearchButton / MobileNav 派发 openGlobalSearch）。
  // 未登录同样转弹登录浮窗
  useEffect(() => {
    function onOpen(e: Event) {
      if (!loggedIn) {
        window.dispatchEvent(new CustomEvent("app:login"));
        return;
      }
      const m = (e as CustomEvent<{ mode?: "all" | "user" }>).detail?.mode;
      setMode(m === "user" ? "user" : "all");
      setOpen(true);
    }
    window.addEventListener("gsearch:open", onOpen);
    return () => window.removeEventListener("gsearch:open", onOpen);
  }, [loggedIn]);

  // 打开时锁页面滚动 + 聚焦输入框
  useEffect(() => {
    if (!open) return;
    // 锁滚防平移：overflow:hidden 摘掉竖向滚动条，视口内容区瞬间变宽 15px。
    // ① 流内容：把滚动条宽度补成 body 的 padding-right，内容区宽度不变；
    // ② fixed 元素相对视口定位、不吃 body padding——页头 #header（left:0;right:0）
    //    与右下通知堆 .live_notify_stack（right:20px）逐个把滚动条宽度补进 right。
    // 覆盖式滚动条系统（macOS 默认）滚动条不占布局宽度，sbw=0，无需任何补偿
    const sbw = window.innerWidth - document.documentElement.clientWidth;
    const fixedEls: HTMLElement[] = [];
    if (sbw > 0) {
      document.body.style.paddingRight = `${sbw}px`;
      for (const sel of ["#header", ".live_notify_stack"]) {
        const el = document.querySelector<HTMLElement>(sel);
        if (el) {
          const base = parseFloat(getComputedStyle(el).right) || 0;
          el.style.right = `${base + sbw}px`;
          fixedEls.push(el);
        }
      }
    }
    document.body.style.overflow = "hidden";
    // 弹出动画同帧聚焦会偶发失效，下一帧再聚焦
    const raf = requestAnimationFrame(() => inputRef.current?.focus());
    return () => {
      document.body.style.overflow = "";
      document.body.style.paddingRight = "";
      for (const el of fixedEls) el.style.right = "";
      cancelAnimationFrame(raf);
    };
  }, [open]);

  // 关闭时清空状态，下次打开是干净面板；关前 flush 未落行的搜索（无跳转）
  function close() {
    flushPendingLog();
    setOpen(false);
    setQ("");
    setResults([]);
    setActive(0);
    setLoading(false);
    setMode("all");
    setTermOpen(null);
  }

  // 输入防抖 250ms 查询
  useEffect(() => {
    if (!open) return;
    const kw = q.trim();
    if (!kw) {
      setResults([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    const ctl = new AbortController();
    const timer = setTimeout(() => {
      const scope = mode === "user" ? "&scope=user" : "";
      fetch(`/api/global-search?q=${encodeURIComponent(kw)}${scope}`, { signal: ctl.signal })
        .then((res) => {
          // 服务端 401（未登录兜底/会话过期）：关浮窗转弹登录浮窗（2026-12-01 登录闸）
          if (res.status === 401) {
            close();
            window.dispatchEvent(new CustomEvent("app:login"));
            return null;
          }
          return res.json();
        })
        .then((data) => {
          if (!data) return;
          setResults((data.results ?? []) as GsResult[]);
          setLoading(false);
        })
        .catch(() => {
          if (!ctl.signal.aborted) setLoading(false);
        });
    }, 250);
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
  }, [q, open, mode]);

  // 结果变化重置选中项与术语展开态
  useEffect(() => {
    setActive(0);
    setTermOpen(null);
  }, [results]);

  // 空间不够隐藏军衔文字（2026-12-01 张老师需求，口径见文件头注）：
  // 每次结果/术语展开态/面板宽度变化后逐行测 .gsearch_main 是否溢出
  // （scrollWidth > clientWidth = 已折叠出省略号）→ 挂 .gs_tight 隐藏军衔文字。
  // 测量前先摘掉旧标记（军衔文字回位后再测，宽度才真实）；挂上后本次展示期内
  // 不回退——若回退，文字回位又会把名字挤折叠，死循环
  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => {
      const list = listRef.current;
      if (!list) return;
      for (const li of Array.from(list.children) as HTMLElement[]) {
        li.classList.remove("gs_tight");
        const main = li.querySelector<HTMLElement>(".gsearch_main");
        if (main && main.scrollWidth > main.clientWidth) li.classList.add("gs_tight");
      }
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [open, results, termOpen]);

  /** 术语行激活：清空其他搜索项，展开该行全文（再次激活收起回列表） */
  function activateTerm(i: number) {
    setTermOpen((cur) => (cur === i ? null : i));
  }

  function go(r: GsResult, i: number) {
    if (r.type === "term") {
      activateTerm(i);
      return;
    }
    // 跳转落盘（2026-12-01）：把 target 回填到本次搜索行——已 settle 落行 →
    // updateMany 补 target；未 settle → 直接带 target 插入。keepalive 防
    // router.push 导航打断请求。落完置 skipFlush，close() 不再重复补行
    const kw = q.trim();
    const target = rowHref(r);
    clearSettle();
    if (kw) {
      const body =
        logIdRef.current != null
          ? { id: logIdRef.current, target }
          : { q: kw, scope: mode, target };
      logIdRef.current = null;
      skipFlushRef.current = true;
      fetch("/api/search-log", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        keepalive: true,
      }).catch(() => {});
    }
    close();
    router.push(target);
  }

  // 浮窗内键盘导航（挂在输入框上，面板开着时必然聚焦于此）
  function onPanelKey(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => (results.length ? Math.min(i + 1, results.length - 1) : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const r = results[active];
      if (r) go(r, active);
    }
  }

  if (!open) return null;

  const hasQuery = q.trim().length > 0;

  return (
    <div
      className="gsearch_overlay"
      ref={(el) => { if (el) ownGsearchNodes.add(el); }}
      onMouseDown={close}
    >
      <div className="gsearch_panel" onMouseDown={(e) => e.stopPropagation()}>
        <div className="gsearch_head">
          <span className="gsearch_icon">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <circle cx="11" cy="11" r="7" />
              <path d="M21 21l-4.35-4.35" />
            </svg>
          </span>
          {/* 输入框外层相对容器：Esc 提示绝对定位贴输入框内部右侧，不占 flex 空间 */}
          <div className="gsearch_field">
            <input
              ref={inputRef}
              className="gsearch_input"
              type="text"
              value={q}
              maxLength={12}
              placeholder={mode === "user" ? tr("按ID/姓名搜索玩家") : tr("搜索玩家、录像、帖子、比赛、术语……")}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={onPanelKey}
            />
            {/* 恒显 Esc 提示（2026-11-30 张老师需求）：深灰，与 placeholder 同灰阶 */}
            <span className="gsearch_esc">{tr("按Esc关闭")}</span>
          </div>
          {loading && <span className="gsearch_loading">{tr("搜索中…")}</span>}
        </div>
        {hasQuery && !loading && results.length === 0 && (
          // # 玩家搜索空态（2026-11-30 张老师需求）：引导切到全局搜索（金色可点），
          // 关键字保留原样——mode 变化触发同一个查询 effect，自动带相同关键字重查
          mode === "user" ? (
            <div className="gsearch_empty">
              {tr("没有找到符合条件的玩家，试试")}<button
                type="button"
                className="gs_empty_switch"
                onClick={() => setMode("all")}
              >
                {tr("全局搜索")}</button>
              ？
            </div>
          ) : (
            <div className="gsearch_empty">{tr("无匹配结果")}</div>
          )
        )}
        {results.length > 0 && (
          <ul className="gsearch_list" ref={listRef}>
            {/* 术语展开态：清空其他搜索项，只渲染该术语行并展开全文（2026-11-30 张老师） */}
            {(termOpen != null ? [results[termOpen]] : results).map((r, i) => {
              const realIdx = termOpen != null ? termOpen : i;
              const isTerm = r.type === "term";
              return (
                <li
                  key={`${r.type}-${r.type === "term" ? r.name : r.id}`}
                  className={`gsearch_row${realIdx === active ? " on" : ""}${isTerm && termOpen != null ? " gs_term_open" : ""}`}
                  onMouseEnter={() => setActive(realIdx)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    go(r, realIdx);
                  }}
                >
                  <span className={`gsearch_badge gs_b_${r.type}`}>{tr(TYPE_LABELS[r.type])}</span>
                  <RowMain r={r} />
                </li>
              );
            })}
          </ul>
        )}
        {hasQuery && (
          <div className="gsearch_foot">
            <span>{tr("↑↓ 选择 · Enter 打开")}</span>
            <span>{tr("Esc 关闭")}</span>
          </div>
        )}
      </div>
    </div>
  );
}
