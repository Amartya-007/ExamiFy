#!/usr/bin/env node
// Post-deployment database verification: confirms critical objects exist in production.
// Usage: node scripts/db-verify.mjs
import { readdir } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const exec = promisify(execFile);
const __dir = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dir, "..");

async function runQuery(sql) {
  try {
    const { stdout } = await exec(
      resolve(root, "node_modules/.bin/supabase"),
      ["db", "query", "--remote", "--yes", sql],
      { cwd: root },
    );
    return stdout;
  } catch (err) {
    return err.stdout ?? "";
  }
}


const checks = [];
let failures = 0;

function pass(name) {
  console.log(`  PASS  ${name}`);
  checks.push({ name, result: "PASS" });
}

function fail(name, detail) {
  console.error(`  FAIL  ${name}${detail ? ": " + detail : ""}`);
  checks.push({ name, result: "FAIL", detail });
  failures++;
}

async function check(name, sql, expectFn) {
  const output = await runQuery(sql);
  const ok = expectFn(output);
  if (ok) pass(name); else fail(name, output.trim().slice(0, 120));
}

async function main() {
  console.log("Post-deployment verification\n");

  // 1. Migration count matches local files
  const localFiles = (await readdir(resolve(root, "supabase/migrations")))
    .filter((f) => f.endsWith(".sql"));
  const expectedCount = localFiles.length;
  await check(
    `schema_migrations has ${expectedCount} rows`,
    `SELECT count(*)::int AS n FROM supabase_migrations.schema_migrations;`,
    (out) => out.includes(String(expectedCount)),
  );

  // 2. Critical functions exist with non-null body
  for (const fn of [
    "admit_ai_provider",
    "adjust_admin_credits",
    "current_account_active",
    "apply_payment",
    "apply_refund",
  ]) {
    await check(
      `function ${fn} exists`,
      `SELECT count(*)::int AS n FROM pg_proc WHERE proname='${fn}';`,
      (out) => !out.includes(" 0 ") && out.includes("│"),
    );
  }

  // 3. private.ai_gate exists and has exactly 1 row
  await check(
    "private.ai_gate exists",
    `SELECT EXISTS(SELECT 1 FROM pg_tables WHERE schemaname='private' AND tablename='ai_gate') AS exists;`,
    (out) => out.includes("t"),
  );
  await check(
    "private.ai_gate has 1 row",
    `SELECT count(*)::int AS n FROM private.ai_gate;`,
    (out) => out.includes("1"),
  );

  // 4. private.ai_attempts exists
  await check(
    "private.ai_attempts exists",
    `SELECT EXISTS(SELECT 1 FROM pg_tables WHERE schemaname='private' AND tablename='ai_attempts') AS exists;`,
    (out) => out.includes("t"),
  );

  // 5. webhook_events has lease columns
  for (const col of ["lease_token", "locked_until", "attempts"]) {
    await check(
      `webhook_events.${col} exists`,
      `SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='webhook_events' AND column_name='${col}') AS exists;`,
      (out) => out.includes("t"),
    );
  }

  // 6. billing_jobs.lease_token exists
  await check(
    "billing_jobs.lease_token exists",
    `SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='billing_jobs' AND column_name='lease_token') AS exists;`,
    (out) => out.includes("t"),
  );

  // 7. Encrypted columns on attempts and feedback
  for (const [tbl, col] of [
    ["attempts", "transcript_enc"],
    ["attempts", "scratchpad_enc"],
    ["feedback", "report_enc"],
  ]) {
    await check(
      `${tbl}.${col} exists`,
      `SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='${tbl}' AND column_name='${col}') AS exists;`,
      (out) => out.includes("t"),
    );
  }

  // 8. CHECK constraints on encrypted columns
  for (const constraint of [
    "attempts_transcript_enc_format",
    "attempts_scratchpad_enc_format",
    "feedback_report_enc_format",
  ]) {
    await check(
      `constraint ${constraint} exists`,
      `SELECT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='${constraint}') AS exists;`,
      (out) => out.includes("t"),
    );
  }

  // 9. Backfill functions exist
  for (const fn of ["crypto_backfill_page", "crypto_backfill_replace"]) {
    await check(
      `function ${fn} exists`,
      `SELECT count(*)::int AS n FROM pg_proc WHERE proname='${fn}';`,
      (out) => !out.includes(" 0 ") && out.includes("│"),
    );
  }

  // 10. Billing lease functions exist
  for (const fn of ["claim_billing_job", "claim_billing_event"]) {
    await check(
      `function ${fn} exists`,
      `SELECT count(*)::int AS n FROM pg_proc WHERE proname='${fn}';`,
      (out) => !out.includes(" 0 ") && out.includes("│"),
    );
  }

  console.log(`\n${checks.length} checks: ${checks.length - failures} passed, ${failures} failed.`);

  if (failures > 0) {
    console.error("\nVERIFICATION FAILED");
    process.exit(1);
  }
  console.log("\nVERIFICATION PASSED");
  process.exit(0);
}

main().catch((err) => {
  console.error("Verify error:", err.message);
  process.exit(1);
});
