// 头条比赛⑤行「将于…开始」文案窄宽降级（2026-12-30 张老师定）：
// 手机端宽度不够要折行时，先隐藏具体时间（「将于今天20:00开始」→「将于今天开始」）。
// 只在行内容真的超宽时切换，桌面宽行恒显完整时刻；与 NewsCellView 同一套离屏克隆量宽法
// （克隆 absolute+nowrap 不参与表格布局，避免牵动 table-layout:fixed 列宽抖动）。
"use client";

import { useEffect, useRef } from "react";

export function HeadlineWhen({ full, short }: { full: string; short?: string }) {
  const fullRef = useRef<HTMLSpanElement>(null);
  const shortRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const fullEl = fullRef.current;
    const shortEl = shortRef.current;
    if (!fullEl || !shortEl || short === undefined) return;
    const cell = fullEl.closest("td") as HTMLTableCellElement | null;
    if (!cell) return;

    const evaluate = () => {
      fullEl.style.display = "";
      shortEl.style.display = "none";
      const ghost = document.createElement("span");
      ghost.style.position = "absolute";
      ghost.style.visibility = "hidden";
      ghost.style.whiteSpace = "nowrap";
      for (const node of Array.from(cell.childNodes)) ghost.appendChild(node.cloneNode(true));
      cell.appendChild(ghost);
      const cs = getComputedStyle(cell);
      const avail = cell.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const overflow = ghost.offsetWidth > avail + 1;
      ghost.remove();
      if (overflow) {
        fullEl.style.display = "none";
        shortEl.style.display = "";
      }
    };

    evaluate();
    let raf = 0;
    const schedule = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        evaluate();
      });
    };
    const ro = new ResizeObserver(schedule);
    ro.observe(cell);
    document.fonts?.ready.then(schedule);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      ro.disconnect();
      fullEl.style.display = "";
      shortEl.style.display = "none";
    };
  }, [full, short]);

  return (
    <b className="comp_ev_official">
      <span ref={fullRef}>{full}</span>
      {short !== undefined && (
        <span ref={shortRef} style={{ display: "none" }}>
          {short}
        </span>
      )}
    </b>
  );
}
