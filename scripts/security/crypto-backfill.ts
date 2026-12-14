import { maintenanceEnv } from "./maintenance-env";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { getDataKeyProvider } from "../../lib/security/crypto";
import { backfillRows } from "./backfill-rows";
import { loadEnvFiles } from "./env-file";

function getArg(prefix: string): string | undefined {
  return process.argv
    .slice(2)
    .find((a) => a.startsWith(prefix))
    ?.slice(prefix.length);
}

async function run() {
  const apply = process.argv.slice(2).includes("--apply");
  const mode = z.enum(["backfill", "reencrypt"]).parse(getArg("--mode=") ?? "backfill");
  const batchSize = z.coerce
    .number()
    .int()
    .min(1)
    .max(200)
    .parse(getArg("--batch-size=") ?? 50);
  const delayMs = z.coerce
    .number()
    .int()
    .min(0)
    .max(5000)
    .parse(getArg("--delay-ms=") ?? 25);
  const checkpointPath = getArg("--checkpoint-file=");
  const root = process.cwd();
  const env = maintenanceEnv(
    loadEnvFiles([path.join(root, ".env"), path.join(root, ".env.local")]),
    process.env,
    process.argv.slice(2),
  );
  for (const [name, value] of Object.entries(env))
    if (value !== undefined && process.env[name] === undefined) process.env[name] = value;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!url || !secret) throw new Error("Missing configuration");
  const origin = new URL(url);
  if (
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash ||
    (origin.protocol !== "https:" &&
      !(
        origin.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname)
      ))
  )
    throw new Error("Invalid project origin");
  const checkpointSchema = z.strictObject({
    mode: z.literal(mode),
    origin: z.literal(origin.origin),
    activeKid: z.literal(getDataKeyProvider().activeKid()),
    attemptsCursor: z.uuid().nullable(),
    feedbackCursor: z.uuid().nullable(),
  });
  const target = { mode, origin: origin.origin, activeKid: getDataKeyProvider().activeKid() };
  const checkpoint =
    checkpointPath && existsSync(checkpointPath)
      ? checkpointSchema.parse(JSON.parse(readFileSync(checkpointPath, "utf8")))
      : { ...target, attemptsCursor: null, feedbackCursor: null };
  const db = createClient(origin.origin, secret, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: (input, init) =>
        fetch(input, { ...init, redirect: "error", signal: AbortSignal.timeout(30000) }),
    },
  });
  const stats = await backfillRows(db, {
    mode,
    apply,
    batchSize,
    delayMs,
    checkpoint,
    save: (cp) => {
      if (checkpointPath)
        writeFileSync(checkpointPath, JSON.stringify({ ...target, ...cp }, null, 2), {
          encoding: "utf8",
          mode: 0o600,
        });
    },
  });
  const ok = stats.errors === 0 && stats.conflicts === 0;
  console.log(JSON.stringify({ ok, stats }, null, 2));
  if (!ok) process.exitCode = 1;
}

run().catch(() => {
  console.error(
    JSON.stringify({
      ok: false,
      error: "Backfill unavailable. Check configuration, checkpoint scope and schema.",
    }),
  );
  process.exitCode = 1;
});
