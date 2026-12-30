// 统计真实 DOM 渲染后的行数（2026-12-30 头条窄宽降级改用真实行框判折行）：
// 离屏克隆 + offsetWidth 量宽在部分手机浏览器受子像素行宽/inline-block margin/整数取整影响，
// 会出现「真实已折行但克隆量宽判定未超宽」的漏判。改为直接用 Range.getClientRects()
// 读真实排版后的行框 top 聚类，浏览器自己报几行就是几行。
// 跳过 display:none 子树与 position:absolute 气泡（.pt_bubble/.topn_tag_tip 等，防止干扰行数）。

export function countRenderedLines(el: HTMLElement): number {
  const tops: number[] = [];
  const collect = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent;
      if (!text || !text.trim()) return;
      const range = document.createRange();
      range.selectNodeContents(node);
      const rects = range.getClientRects();
      for (let i = 0; i < rects.length; i++) {
        const r = rects[i];
        if (r.width > 0 && r.height > 0) tops.push(r.top);
      }
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const e = node as HTMLElement;
    if (e.tagName === "SCRIPT" || e.tagName === "STYLE" || e.tagName === "SVG") return;
    const cs = getComputedStyle(e);
    if (cs.display === "none" || cs.position === "absolute") return;
    for (let i = 0; i < e.childNodes.length; i++) collect(e.childNodes[i]);
  };
  collect(el);
  if (tops.length === 0) return 1;
  tops.sort((a, b) => a - b);
  let lines = 1;
  let anchor = tops[0];
  for (let i = 1; i < tops.length; i++) {
    // 同一行内不同字号文本 rect.top 最多差 3~4px；不同行间距 >=18px，8px 阈值安全分簇
    if (tops[i] - anchor > 8) {
      lines++;
      anchor = tops[i];
    }
  }
  return lines;
}
