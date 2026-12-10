"use client";

// 宽度自适应军衔徽章（2026-12-10 03:35 张老师定）：行宽放得下就显示军衔名，
// 放不下（会挤得玩家名显示不全）才整段隐藏、只留徽章。
//
// 测量手法（08:27 首页动态第4页折行实证后重构）：逐子项克隆进 absolute
// max-content 探针量**自然单行宽**——直接读 rect 在内容已折行时拿到的是
// 折行宽（长文案折行后 em rect 变窄 → need ≈ clientWidth 永不触发 tight，
// 军衔名不隐藏），折行态的 rect 宽一律不可信。
// · 玩家名 .avatar_link 同样克隆量（ellipsis 压缩后的 rect 不算数）；
// · 行宽基准 = 行的可用宽（clientWidth 减去 padding）；
// · ResizeObserver + fonts.ready 重测，窗口缩放/换页自适应。
//
// 适用于排行榜 li、录像表 td.name、动态表 tr 等含 .avatar_link + 徽章的行。

import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { TitleBadge } from "./TitleBadge";

/** 元素自然宽（单行不折形态）：克隆进 absolute max-content 探针量。
 *  探针挂在行内（继承字体等样式），位置钉 0,0 不影响布局。 */
function naturalWidth(el: Element): number {
  const ghost = el.cloneNode(true) as HTMLElement;
  ghost.style.cssText =
    "position:absolute;visibility:hidden;width:max-content;max-width:none;white-space:nowrap;pointer-events:none;margin:0;top:0;left:0;";
  const host = el.parentElement ?? document.body;
  host.appendChild(ghost);
  const w = ghost.getBoundingClientRect().width;
  ghost.remove();
  return w;
}

/** 行「全部完整显示」所需宽：玩家名 + 其余子项（军衔徽章等）各自自然宽累加 */
function neededWidth(row: HTMLElement): number {
  let need = 0;
  const link = row.querySelector<HTMLElement>(".avatar_link");
  if (link) need += naturalWidth(link);
  for (const c of Array.from(row.children)) {
    if (c === link) continue;
    const m = getComputedStyle(c);
    need += naturalWidth(c) + parseFloat(m.marginLeft) + parseFloat(m.marginRight);
  }
  const rm = getComputedStyle(row);
  need += parseFloat(rm.paddingLeft) + parseFloat(rm.paddingRight);
  return need;
}

const setTight = (row: HTMLElement, over: boolean) => row.classList.toggle("fit_badge_tight", over);

export function FitBadge(props: ComponentProps<typeof TitleBadge>) {
  const ref = useRef<HTMLSpanElement>(null);
  const [, setTightState] = useState(false);
  const tightRef = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // ⚠️ 不含 tr：动态表 closest 命中 tr 时 clientWidth 是整表宽，
    // 实际宽度约束在 td（08:27 实证 need 71 < tr 522 永不 tight）
    const row = el.closest<HTMLElement>("li, td");
    if (!row) return;
    const measure = () => {
      const was = tightRef.current;
      // 先按完整形态量：临时摘掉 tight 类，让军衔名参与宽度计算
      if (was) row.classList.remove("fit_badge_tight");
      // 基准用 rect.width（真实可视宽）——table 布局下 td.clientWidth 可能是均分宽，
      // 大于可视宽（08:27 实证：rect 276 vs clientWidth 424 → 永不 tight）
      const over = neededWidth(row) > row.getBoundingClientRect().width + 1;
      setTight(row, over);
      tightRef.current = over;
      if (over !== was) setTightState(over);
    };
    measure();
    const ro = new ResizeObserver(() => measure());
    ro.observe(row);
    if (document.fonts?.ready) document.fonts.ready.then(measure).catch(() => {});
    return () => {
      ro.disconnect();
      setTight(row, false);
    };
  }, []);

  return (
    <span ref={ref} className="fit_badge">
      <TitleBadge {...props} />
    </span>
  );
}

/** 作用域批量自适应：容器内全部含 .avatar_link + .title 的行逐个测量（录像表用——
 *  行数多、TitleBadge 在共用组件 VideoRows 内不便逐行替换） */
export function FitNamesScope({
  children,
  selector = "td.name, li",
}: {
  children: ReactNode;
  selector?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const rows = Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(
      (r) => r.querySelector(".avatar_link") && r.querySelector(".title")
    );
    const cleanups: (() => void)[] = [];
    const tightMap = new WeakMap<HTMLElement, boolean>();
    const measureRow = (row: HTMLElement) => {
      const was = tightMap.get(row) ?? false;
      if (was) row.classList.remove("fit_badge_tight");
      const over = neededWidth(row) > row.getBoundingClientRect().width + 1;
      setTight(row, over);
      tightMap.set(row, over);
    };
    for (const row of rows) {
      measureRow(row);
      const ro = new ResizeObserver(() => measureRow(row));
      ro.observe(row);
      cleanups.push(() => {
        ro.disconnect();
        setTight(row, false);
      });
    }
    if (document.fonts?.ready) document.fonts.ready.then(() => rows.forEach(measureRow)).catch(() => {});
    return () => cleanups.forEach((fn) => fn());
  }, [selector]);
  return <div ref={ref}>{children}</div>;
}
