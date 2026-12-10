import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// 顺序即优先级：core-web-vitals 先、typescript 后（后者只补类型相关规则，不覆盖前者的告警级别）。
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
