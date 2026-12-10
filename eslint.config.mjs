import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// 两个预设的规则集互不重叠：core-web-vitals 提供 react / react-hooks / @next / jsx-a11y 规则，
// typescript 提供 @typescript-eslint 规则及 no-undef、no-unused-vars 等 TS 下的基础规则。
// globalIgnores 覆盖 eslint-config-next 的默认忽略集，改这里等于整体替换，增删需整组过目。
const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
