import { maintenanceEnv } from "./maintenance-env";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { assertRetirable, inspectStoredFields } from "./field-inventory";
import { KID_PATTERN, parseKeyringJson } from "../../lib/security/crypto";
import { loadEnvFiles, upsertEnvFile } from "./env-file";

function getArg(prefix: string): string | undefined {
  const found = process.argv.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : undefined;
}

const args = new Set(process.argv.slice(2));
const stage = getArg("--stage=") ?? "prepare";
const targetKid = getArg("--kid=");
const apply = args.has("--apply");
const approve = args.has("--approve");
const repoRoot = process.cwd();
const envLocalPath = path.join(repoRoot, ".env.local");
const currentEnv = loadEnvFiles([path.join(repoRoot, ".env"), envLocalPath]);

async function run() {
  const env = maintenanceEnv(currentEnv, process.env, process.argv.slice(2));
  const rawKeyring = env.EXAMIFY_DATA_KEYRING_JSON;
  const activeKid = env.EXAMIFY_DATA_ACTIVE_KID;
  const parsed = parseKeyringJson(rawKeyring, activeKid, "EXAMIFY_DATA");
  const keyringObj = JSON.parse(rawKeyring!) as Record<string, string>;

  if (stage === "prepare") {
    const nextKid = targetKid ?? `v${parsed.keys.size + 1}`;
    if (!KID_PATTERN.test(nextKid)) {
      throw new Error(`Invalid key identifier: ${nextKid}`);
    }
    if (nextKid in keyringObj) {
      throw new Error(`Key identifier "${nextKid}" already exists. Never reuse an old key ID.`);
    }
    keyringObj[nextKid] = randomBytes(32).toString("base64");
    const updatedJson = JSON.stringify(keyringObj);

    // Re-validate the resulting keyring before writing.
    parseKeyringJson(updatedJson, parsed.activeKid, "EXAMIFY_DATA");

    if (apply) {
      upsertEnvFile(envLocalPath, new Map([["EXAMIFY_DATA_KEYRING_JSON", updatedJson]]), repoRoot);
    }
    console.log(
      JSON.stringify({
        ok: true,
        stage: "prepare",
        dryRun: !apply,
        activeKid: parsed.activeKid,
        addedKid: nextKid,
        totalKeys: Object.keys(keyringObj).length,
        nextStep:
          "Deploy all reader instances with the updated keyring before running --stage=activate --kid=" +
          nextKid +
          " --approve --apply.",
      }),
    );
  } else if (stage === "activate") {
    if (!targetKid || !KID_PATTERN.test(targetKid)) {
      throw new Error("--kid=<id> is required for --stage=activate.");
    }
    if (!Object.hasOwn(keyringObj, targetKid)) {
      throw new Error(`Target kid "${targetKid}" is not in EXAMIFY_DATA_KEYRING_JSON.`);
    }
    if (apply && !approve) {
      throw new Error("Activating a new encryption key requires --approve.");
    }
    if (apply) {
      upsertEnvFile(envLocalPath, new Map([["EXAMIFY_DATA_ACTIVE_KID", targetKid]]), repoRoot);
    }
    console.log(
      JSON.stringify({
        ok: true,
        stage: "activate",
        dryRun: !apply,
        previousActiveKid: parsed.activeKid,
        newActiveKid: targetKid,
        nextStep:
          "Run `npm run crypto:backfill -- --mode=reencrypt --apply` to re-encrypt historical rows.",
      }),
    );
  } else if (stage === "retire") {
    if (!targetKid || !KID_PATTERN.test(targetKid)) {
      throw new Error("--kid=<id> is required for --stage=retire.");
    }
    if (targetKid === parsed.activeKid) {
      throw new Error("Cannot retire the currently active encryption key.");
    }
    if (!Object.hasOwn(keyringObj, targetKid)) {
      throw new Error(`Key "${targetKid}" is not in EXAMIFY_DATA_KEYRING_JSON.`);
    }
    if (apply && !approve) {
      throw new Error("Retiring a historical key is irreversible and requires --approve.");
    }
    if (apply) {
      if (!currentEnv.get("NEXT_PUBLIC_SUPABASE_URL")) throw Error("Unbound local project.");
      assertRetirable(await inspectStoredFields(env), targetKid);
    }
    delete keyringObj[targetKid];
    const updatedJson = JSON.stringify(keyringObj);
    parseKeyringJson(updatedJson, parsed.activeKid, "EXAMIFY_DATA");

    if (apply) {
      upsertEnvFile(envLocalPath, new Map([["EXAMIFY_DATA_KEYRING_JSON", updatedJson]]), repoRoot);
    }
    console.log(
      JSON.stringify({
        ok: true,
        stage: "retire",
        dryRun: !apply,
        activeKid: parsed.activeKid,
        retiredKid: targetKid,
        remainingKids: Object.keys(keyringObj),
      }),
    );
  } else {
    throw new Error(`Unknown rotation stage "${stage}". Use prepare, activate, or retire.`);
  }
}
run().catch(() => {
  console.error(
    JSON.stringify({
      ok: false,
      error:
        "Rotation refused. Check stage, approvals, key configuration and verified database references.",
    }),
  );
  process.exitCode = 1;
});
