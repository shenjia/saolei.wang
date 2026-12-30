// 头条比赛⑤行「将于…开始」文案窄宽降级（2026-12-30 张老师定）：
// 手机端宽度不够要折行时，先隐藏具体时间（「将于今天20:00开始」→「将于今天开始」）。
// 按真实渲染行数判定（countRenderedLines）：完整文案在真实 td 里折成 2 行即切短文案，
// 不再用克隆 offsetWidth 估算（手机浏览器子像素行宽下会漏判窄超宽折行）。
"use client";

import { useEffect, useRef } from "react";
import { countRenderedLines } from "@/lib/domLines";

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
      if (countRenderedLines(cell) > 1) {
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
    const timer = window.setTimeout(schedule, 300);
    return () => {
      window.clearTimeout(timer);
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
