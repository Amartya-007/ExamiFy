import { randomBytes } from "node:crypto";
import path from "node:path";
import { loadEnvFiles, upsertEnvFile } from "./env-file";

const args = new Set(process.argv.slice(2));
const dryRun = args.has("--dry-run");
const forceProduction = args.has("--allow-production");

if (
  !forceProduction &&
  (process.env.VERCEL_ENV === "production" || process.env.NODE_ENV === "production")
) {
  console.error(
    JSON.stringify({
      ok: false,
      error: "secrets:init refuses to run in production environments.",
    }),
  );
  process.exit(1);
}

const repoRoot = process.cwd();
const webEnvLocal = path.join(repoRoot, ".env.local");
const workerEnvLocal = path.join(repoRoot, "agent", ".env.local");

const webCurrent = loadEnvFiles([path.join(repoRoot, ".env"), webEnvLocal]);
const workerCurrent = loadEnvFiles([path.join(repoRoot, "agent", ".env"), workerEnvLocal]);

const webUpdates = new Map<string, string>();
const workerUpdates = new Map<string, string>();
const created: string[] = [];
const preserved: string[] = [];
const warnings: string[] = [];

function ensureSecret(
  map: Map<string, string>,
  updates: Map<string, string>,
  name: string,
  generator: () => string,
  scope: "web" | "worker",
) {
  const existing = map.get(name)?.trim();
  if (existing) {
    preserved.push(`${scope}:${name}`);
    return existing;
  }
  const value = generator();
  updates.set(name, value);
  created.push(`${scope}:${name}`);
  return value;
}

// 1. Web data encryption keyring
if (!webCurrent.get("EXAMIFY_CRYPTO_PROVIDER")?.trim()) {
  webUpdates.set("EXAMIFY_CRYPTO_PROVIDER", "env");
  created.push("web:EXAMIFY_CRYPTO_PROVIDER");
} else {
  preserved.push("web:EXAMIFY_CRYPTO_PROVIDER");
}

const dataKid = ensureSecret(webCurrent, webUpdates, "EXAMIFY_DATA_ACTIVE_KID", () => "v1", "web");
ensureSecret(
  webCurrent,
  webUpdates,
  "EXAMIFY_DATA_KEYRING_JSON",
  () => JSON.stringify({ [dataKid]: randomBytes(32).toString("base64") }),
  "web",
);

// 2. Web blind index keyring (strictly independent key material)
const blindKid = ensureSecret(
  webCurrent,
  webUpdates,
  "EXAMIFY_BLIND_INDEX_ACTIVE_KID",
  () => "b1",
  "web",
);
ensureSecret(
  webCurrent,
  webUpdates,
  "EXAMIFY_BLIND_INDEX_KEYRING_JSON",
  () => JSON.stringify({ [blindKid]: randomBytes(32).toString("base64") }),
  "web",
);

// 3. Application-owned bearer secrets
ensureSecret(webCurrent, webUpdates, "CRON_SECRET", () => randomBytes(32).toString("base64url"), "web");
ensureSecret(
  webCurrent,
  webUpdates,
  "READINESS_SECRET",
  () => randomBytes(32).toString("base64url"),
  "web",
);

// 4. Shared AGENT_CALLBACK_SECRET with mismatch detection
const webCallback = webCurrent.get("AGENT_CALLBACK_SECRET")?.trim();
const workerCallback = workerCurrent.get("AGENT_CALLBACK_SECRET")?.trim();

if (webCallback && workerCallback) {
  preserved.push("web:AGENT_CALLBACK_SECRET", "worker:AGENT_CALLBACK_SECRET");
  if (webCallback !== workerCallback) {
    warnings.push(
      "MISMATCH: AGENT_CALLBACK_SECRET differs between web and worker env files. Preserving both without overwriting.",
    );
  }
} else if (webCallback && !workerCallback) {
  preserved.push("web:AGENT_CALLBACK_SECRET");
  workerUpdates.set("AGENT_CALLBACK_SECRET", webCallback);
  created.push("worker:AGENT_CALLBACK_SECRET");
} else if (!webCallback && workerCallback) {
  preserved.push("worker:AGENT_CALLBACK_SECRET");
  webUpdates.set("AGENT_CALLBACK_SECRET", workerCallback);
  created.push("web:AGENT_CALLBACK_SECRET");
} else {
  const shared = randomBytes(32).toString("base64url");
  webUpdates.set("AGENT_CALLBACK_SECRET", shared);
  workerUpdates.set("AGENT_CALLBACK_SECRET", shared);
  created.push("web:AGENT_CALLBACK_SECRET", "worker:AGENT_CALLBACK_SECRET");
}

if (!dryRun) {
  if (webUpdates.size > 0) upsertEnvFile(webEnvLocal, webUpdates, repoRoot);
  if (workerUpdates.size > 0) upsertEnvFile(workerEnvLocal, workerUpdates, repoRoot);
}

console.log(
  JSON.stringify(
    {
      ok: warnings.length === 0,
      dryRun,
      created,
      preserved,
      warnings,
    },
    null,
    2,
  ),
);
