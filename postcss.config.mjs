// 仅注册 @tailwindcss/postcss；legacy-2013.css 走 <link> 原样加载，不经 PostCSS（Tailwind v4 解析器
// 会对其中的 IE filter hack 报 Unterminated string，见 CLAUDE.md「样式」一节）。
const config = {
  plugins: {
    "@tailwindcss/postcss": {},
  },
};

export default config;
