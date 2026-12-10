// 名次句里的数字提亮（2026-12-09 张老师定：VS 卡片「No.2 in Shaanxi」数字金色）。
// 整句翻译（模板键带 {n}）后无法直接用 <em> 包住数字——在译出的字符串里定位数字
// 拆成 前缀/<em>数字</em>/后缀 三段。lastIndexOf：数字不会出现在区域名里，取最后
// 一次出现防误切。纯展示组件，服务端/客户端通用（无 hooks）。
export function RankNum({ text, n }: { text: string; n: number }) {
  const s = String(n);
  const i = text.lastIndexOf(s);
  if (i < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, i)}
      <em>{s}</em>
      {text.slice(i + s.length)}
    </>
  );
}
