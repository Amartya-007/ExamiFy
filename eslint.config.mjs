import { defineConfig, globalIgnores } from "eslint/config";
import next from "eslint-config-next/core-web-vitals";
import nextTypeScript from "eslint-config-next/typescript";

export default defineConfig([
  ...next,
  ...nextTypeScript,
  globalIgnores([
    "agent/dist/**",
    "agent/node_modules/**",
    "next-env.d.ts",
    ".agents/**",
    ".claude/**",
    ".junie/**",
    ".kiro/**",
    ".qodo/**",
    "skills/**",
  ]),
]);
