"use client";

// 全局快捷搜索浮窗（2026-11-30 张老师需求）：任意页面按 / 弹出半透明遮罩 +
// 居中搜索框，可搜玩家、录像、帖子、比赛；条目前带类型徽标「玩家/录像/帖子/比赛」。
// · 汉字 → 玩家 / 帖子标题 / 比赛名；纯数字 → 用户ID + 录像ID（玩家永远在前，API 序保证）
// · 防抖 250ms 调 /api/global-search（与排行/录像搜索下拉同节奏）
// · ↑↓ 选择、Enter 打开、Esc/点遮罩关闭；输入框聚焦时按 / 正常输入不触发本浮窗
// · 样式复用登录浮窗的暗玻璃语言（Monokai 色 #272822/#49483e/#f8f8f2）

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { LEVEL_NAMES } from "@/lib/config";

type GsResult =
  | { type: "player"; id: number; name: string; englishName: string | null }
  | { type: "video"; id: number; name: string; level: string; realTime: number | null }
  | { type: "post"; id: number; title: string }
  | { type: "tour"; id: number; name: string; start: number; end: number };

const TYPE_LABELS: Record<GsResult["type"], string> = {
  player: "玩家",
  video: "录像",
  post: "帖子",
  tour: "比赛",
};

function tourStatus(start: number, end: number): string {
  const now = Date.now() / 1000;
  if (now < start) return "未开始";
  if (now <= end) return "进行中";
  return "已结束";
}

function rowSub(r: GsResult): string {
  switch (r.type) {
    case "player":
      return r.englishName ? `#${r.id} ${r.englishName}` : `#${r.id}`;
    case "video": {
      const lv = LEVEL_NAMES[r.level as keyof typeof LEVEL_NAMES] ?? r.level;
      const t = r.realTime != null ? `${(r.realTime / 1000).toFixed(2)}秒` : "";
      return [lv, t, r.name].filter(Boolean).join(" · ");
    }
    case "post":
      return "";
    case "tour":
      return tourStatus(r.start, r.end);
  }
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
  }
}

export function GlobalSearch() {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<GsResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const router = useRouter();

  // 全站监听 /：焦点不在输入类元素时按下才弹出（输入框里打 / 是正常输入）
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
      const t = e.target as HTMLElement | null;
      if (
        t &&
        t.closest(
          "input, textarea, select, [contenteditable='true'], [contenteditable='plaintext-only']"
        )
      )
        return;
      e.preventDefault();
      setOpen(true);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // 打开时锁页面滚动 + 聚焦输入框
  useEffect(() => {
    if (!open) return;
    document.body.style.overflow = "hidden";
    // 弹出动画同帧聚焦会偶发失效，下一帧再聚焦
    const raf = requestAnimationFrame(() => inputRef.current?.focus());
    return () => {
      document.body.style.overflow = "";
      cancelAnimationFrame(raf);
    };
  }, [open]);

  // 关闭时清空状态，下次打开是干净面板
  function close() {
    setOpen(false);
    setQ("");
    setResults([]);
    setActive(0);
    setLoading(false);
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
      fetch(`/api/global-search?q=${encodeURIComponent(kw)}`, { signal: ctl.signal })
        .then((res) => res.json())
        .then((data) => {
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
  }, [q, open]);

  // 结果变化重置选中项
  useEffect(() => setActive(0), [results]);

  function go(r: GsResult) {
    close();
    router.push(rowHref(r));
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
      if (r) go(r);
    }
  }

  if (!open) return null;

  const hasQuery = q.trim().length > 0;

  return (
    <div className="gsearch_overlay" onMouseDown={close}>
      <div className="gsearch_panel" onMouseDown={(e) => e.stopPropagation()}>
        <div className="gsearch_head">
          <span className="gsearch_icon">⌕</span>
          <input
            ref={inputRef}
            className="gsearch_input"
            type="text"
            value={q}
            maxLength={12}
            placeholder="搜索玩家、录像、帖子、比赛…"
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={onPanelKey}
          />
          {loading && <span className="gsearch_loading">搜索中…</span>}
        </div>
        {hasQuery && !loading && results.length === 0 && (
          <div className="gsearch_empty">无匹配结果</div>
        )}
        {!hasQuery && (
          <div className="gsearch_empty">
            输入汉字搜玩家、帖子、比赛；输入数字 ID 直达玩家 / 录像
          </div>
        )}
        {results.length > 0 && (
          <ul className="gsearch_list">
            {results.map((r, i) => (
              <li
                key={`${r.type}-${r.id}`}
                className={`gsearch_row${i === active ? " on" : ""}`}
                onMouseEnter={() => setActive(i)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  go(r);
                }}
              >
                <span className={`gsearch_badge gs_b_${r.type}`}>{TYPE_LABELS[r.type]}</span>
                <span className="gsearch_main">{r.type === "post" ? r.title : r.name}</span>
                {rowSub(r) && <span className="gsearch_sub">{rowSub(r)}</span>}
              </li>
            ))}
          </ul>
        )}
        <div className="gsearch_foot">
          <span>↑↓ 选择 · Enter 打开</span>
          <span>Esc 关闭</span>
        </div>
      </div>
    </div>
  );
}
