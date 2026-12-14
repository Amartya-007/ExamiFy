import path from "node:path";
import { cryptoReadiness } from "../../lib/security/crypto";
import { loadEnvFiles } from "./env-file";

const repoRoot = process.cwd();
const webEnv = loadEnvFiles([path.join(repoRoot, ".env"), path.join(repoRoot, ".env.local")]);
const merged: NodeJS.ProcessEnv = { ...process.env };
for (const [k, v] of webEnv.entries()) {
  if (!merged[k]) merged[k] = v;
}

console.log(JSON.stringify(cryptoReadiness(merged), null, 2));
