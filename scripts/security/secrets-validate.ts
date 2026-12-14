import path from "node:path";
import { cryptoReadiness } from "../../lib/security/crypto";
import { WORKER_FORBIDDEN_SECRETS } from "../../lib/security/secret-inventory";
import { loadEnvFiles } from "./env-file";

const repoRoot = process.cwd();
const webEnv = loadEnvFiles([path.join(repoRoot, ".env"), path.join(repoRoot, ".env.local")]);
const workerEnv = loadEnvFiles([
  path.join(repoRoot, "agent", ".env"),
  path.join(repoRoot, "agent", ".env.local"),
]);

const mergedWeb: NodeJS.ProcessEnv = { ...process.env };
for (const [k, v] of webEnv.entries()) {
  if (!mergedWeb[k]) mergedWeb[k] = v;
}

const errors: string[] = [];
const warnings: string[] = [];

const readiness = cryptoReadiness(mergedWeb);
if (!readiness.data.configured) {
  errors.push(`Web data encryption not configured (${readiness.data.errorCode ?? "MISSING_KEY"}).`);
}
if (!readiness.blindIndex.configured) {
  warnings.push(
    `Blind index keyring not configured (${readiness.blindIndex.errorCode ?? "MISSING_KEY"}).`,
  );
}

// Check worker isolation: worker must never receive web-only secrets.
for (const forbidden of WORKER_FORBIDDEN_SECRETS) {
  if (workerEnv.get(forbidden)?.trim()) {
    errors.push(`Worker environment contains forbidden web-only secret: ${forbidden}`);
  }
}

// Check callback secret pairing when both files define it.
const webCb = mergedWeb.AGENT_CALLBACK_SECRET?.trim();
const workerCb = workerEnv.get("AGENT_CALLBACK_SECRET")?.trim();
if (webCb && workerCb && webCb !== workerCb) {
  errors.push("AGENT_CALLBACK_SECRET mismatch between web and worker configurations.");
}

console.log(
  JSON.stringify(
    {
      ok: errors.length === 0,
      crypto: readiness,
      errors,
      warnings,
    },
    null,
    2,
  ),
);

if (errors.length > 0) {
  process.exit(1);
}
