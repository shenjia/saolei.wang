"use client";

// VS 卡片名字行（2026-12-09，张老师定「军衔名显示不下就隐藏，放图标就行」）
//
// 作用：把「玩家名 + 军衔徽章 + 军衔名」排成一行，并在**整体放不下**时把军衔名整段隐藏、
// 只留徽章——是「全有或全无」，不是把军衔名截成半截（纯 CSS overflow 只会裁成「Ma…」，
// 2026-12-09 实测）。名字本身永远完整显示（过长时断行）。
//
// 为什么要 JS 测量：卡片的宽度由内容决定（width:auto），CSS 无法在没有既定宽度的情况下
// 判断「放不放得下」；容器查询也行不通——尺寸容器不把内容计入固有宽度，会把卡片塌成 0。
// 所以这里在挂载/尺寸变化时量一次：把名字行的 scrollWidth 与它被允许的宽度比，
// 超出就加 .vs_name_tight。
//
// 之前出问题的原因：英文站「英文名 + 徽章 + Marshal」并排不可断，最小内容宽到 270，
// 把卡片撑宽 72px，三栏放不下 → 右卡片折行、整页横向溢出。

import { useEffect, useRef, useState, type ReactNode } from "react";

/** 名字行「全部完整显示」所需的最小宽度（不含 hover 气泡）。
 *  ⚠️ 不能用行的 scrollWidth（2026-12-09 19:3x 实测踩坑）：人名链接与军衔链接里各嵌一个
 *  absolute 定位的 hover 气泡（.pt_bubble / .tb_tip，宽 140+），会被计入 → 明明放得下的
 *  短名（Huang Qi：内容 99px / 行宽 145px）也被误判成 tight，军衔名白隐藏。
 *  也不能直接累加子项 rect（同日踩坑）：对决页名字行是 flex，人名 flex:0 1 auto 可收缩，
 *  读到的是被压缩后的宽 → 永远「放得下」，长名被压成碎片。
 *  口径：人名文字用隐藏量尺量**自然宽**（width:max-content，脱离 flex 流、不含气泡）；
 *  其余子项（性别 / 军衔）都是不收缩的固定项，按 margin-box 累加。 */
function neededWidth(row: HTMLElement): number {
  const link = row.querySelector<HTMLElement>(".avatar_link");
  if (!link) return row.scrollWidth;
  const text = link.firstChild?.nodeType === Node.TEXT_NODE ? link.firstChild.textContent : "";
  const probe = document.createElement("span");
  probe.setAttribute("aria-hidden", "true");
  probe.style.cssText =
    "position:absolute;visibility:hidden;width:max-content;white-space:nowrap;pointer-events:none;";
  probe.textContent = text;
  link.appendChild(probe);
  try {
    let w = probe.getBoundingClientRect().width;
    for (const c of row.children) {
      if (c === link) continue;
      const m = getComputedStyle(c);
      w += c.getBoundingClientRect().width + parseFloat(m.marginLeft) + parseFloat(m.marginRight);
    }
    // 军衔链接里的徽章 SVG 是 inline（width=1em）；其自身 rect 在 tight 态为 0，上面已按当前态计入
    return w;
  } finally {
    probe.remove();
  }
}

export function VsNameRow({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [tight, setTight] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      // 先按「完整显示」量：临时去掉 tight 类，让军衔名参与宽度计算
      const was = el.classList.contains("vs_name_tight");
      if (was) el.classList.remove("vs_name_tight");
      const over = neededWidth(el) > el.clientWidth + 1;
      if (was !== over) setTight(over);
      else if (over) el.classList.add("vs_name_tight");
    };
    measure();
    // 字体加载完成/窗口缩放/容器尺寸变化都会改变可用宽度
    const ro = new ResizeObserver(() => measure());
    ro.observe(el);
    if (document.fonts?.ready) document.fonts.ready.then(measure).catch(() => {});
    return () => ro.disconnect();
  }, []);

  return (
    <p ref={ref} className={"ucd_name" + (tight ? " vs_name_tight" : "")}>
      {children}
    </p>
  );
}
