"use client";

// 每日一星名字行（2026-12-09 19:07 张老师定，英文版）：人名单行显示全，性别标记紧随其后；
// 放不下时缩小人名字号（张老师：「必要时可缩小字体」）。
//
// 行内只有两件：[人名 a.avatar_link ─ 可缩] [性别 .gender ─ 8px 固定图标]。
// 气泡按钮与军衔在下一行（.star_title），不在这里——右栏仅 93px（侧栏内容宽 210 − 头像 105 −
// 间距 12），五件套塞一行时人名只剩 ~10px，英文站实测人名溢出压在图标上重叠成团。
//
// 为什么是 JS 测量：CSS 无法在「放不放得下」之后才决定缩几号。挂载/尺寸变化时量一次：
// 人名自然宽 + 性别图标宽 > 行宽 → 逐 px 缩人名字号（下限 10px），人名仍完整显示不换行。
// 英文站人名普遍比中文长（Qian Xu Cheng 58px / 钱旭程 48px），是主要受益方；中文站放得下
// 时量出来就是样式表字号，形态与改造前一致。
//
// ⚠️ 测量口径（2026-12-09 两版实证踩坑，第三版才对）：
//   · 行的 scrollWidth 不行——人名链接内嵌 absolute 的 hover 气泡 .pt_bubble（宽 140+）会被
//     计入，行永远「放不下」，人名被一路压到下限成碎片；
//   · 直接读人名的 rect 不行——它是可收缩的 flex 项，读到的是被压缩后的宽，永远「放得下」；
//   · 量尺放进链接里但 width:auto 不行——absolute 子元素会 shrink-to-fit 到只有 8px 宽的
//     包含块，读数同样被污染。
// 正确做法：隐藏量尺 **width:max-content**（脱离 flex 流、不占位、不可见、继承人名字号），
// 读「文字在当前字号下的自然宽」；性别图标是固定项读 margin-box。

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

const MIN_NAME_PX = 10;

export function StarNameRow({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLParagraphElement>(null);
  // null = 样式表字号即可放下；数字 = 需要把人名压到该字号
  const [namePx, setNamePx] = useState<number | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const link = el.querySelector<HTMLElement>(".avatar_link");
      if (!link) return;
      const text = link.firstChild?.nodeType === Node.TEXT_NODE ? link.firstChild.textContent : "";
      if (!text) return;
      const probe = document.createElement("span");
      probe.setAttribute("aria-hidden", "true");
      probe.style.cssText =
        "position:absolute;visibility:hidden;width:max-content;white-space:nowrap;pointer-events:none;";
      probe.textContent = text;
      link.appendChild(probe);
      const textW = () => probe.getBoundingClientRect().width;
      // 固定项宽：性别标记已绝对定位（21:41 张老师定）不占文字流——只算
      // 仍在文档流内的兄弟元素 margin-box
      const fixedW = () => {
        let w = 0;
        for (const c of el.children) {
          if (c === link) continue;
          if (getComputedStyle(c).position === "absolute") continue;
          const m = getComputedStyle(c);
          w += c.getBoundingClientRect().width + parseFloat(m.marginLeft) + parseFloat(m.marginRight);
        }
        return w;
      };
      try {
        // 量测在「基准字号」下一次完成（probe 独立量尺，不随 --star-name-px 变化），
        // 目标字号按比例推算后向下取整，再单独复核一次（字体非线缩放误差兜底）。
        // ⚠️ 不走 React state：重渲染会整包替换 style，实测 state 链路被清空
        // （style 属性恒 none），直接命令式写 DOM 才可靠。
        el.style.removeProperty("--star-name-px");
        const base = parseFloat(getComputedStyle(link).fontSize) || 14;
        const natural = textW();
        // 可用宽 = 行宽 − 右 padding（性别图标预留）− 文档流内其他固定项
        const cs = getComputedStyle(el);
        const avail = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - fixedW();
        let size = base;
        if (natural + 0 > avail + 0.5) {
          size = Math.floor(Math.max(MIN_NAME_PX, (base * avail) / Math.max(natural, 1)));
          if (size < MIN_NAME_PX) size = MIN_NAME_PX;
        }
        el.style.setProperty("--star-name-px", `${size}px`);
        // 复核：按比例推算可能偏小一档，若仍放不下再逐 px 收
        let guard = 0;
        while (size > MIN_NAME_PX && textW() + fixedW() > el.clientWidth + 0.5 && guard++ < 6) {
          size -= 1;
          el.style.setProperty("--star-name-px", `${size}px`);
        }
      } finally {
        probe.remove();
      }
    };
    measure();
    // 首帧量测可能跑在字体加载/布局稳定前（实测 en 站人名溢出 14px 压到性别图标，
    // --star-name-px 却未设置——首帧 clientWidth/字形宽不准），延一帧再校一次
    const raf = requestAnimationFrame(measure);
    const ro = new ResizeObserver(() => measure());
    ro.observe(el);
    if (document.fonts?.ready) document.fonts.ready.then(measure).catch(() => {});
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);

  const style: CSSProperties | undefined =
    namePx !== null ? ({ "--star-name-px": `${namePx}px` } as CSSProperties) : undefined;

  return (
    <p ref={ref} className="star_name" style={style}>
      {children}
    </p>
  );
}
