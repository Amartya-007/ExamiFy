import { maintenanceEnv } from "./maintenance-env";
import path from "node:path";
import { loadEnvFiles } from "./env-file";
import { inspectStoredFields } from "./field-inventory";

async function run() {
  const files = loadEnvFiles([path.resolve(".env"), path.resolve(".env.local")]);
  const result = await inspectStoredFields(maintenanceEnv(files, process.env, []));
  console.log(JSON.stringify({ ok: result.failed === 0, ...result }));
  if (result.failed) process.exitCode = 1;
}
run().catch(() => {
  console.error(
    JSON.stringify({ ok: false, error: "Full database verification could not be completed." }),
  );
  process.exitCode = 1;
});
