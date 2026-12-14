#!/usr/bin/env node
// Post-deployment database verification: confirms critical objects exist in production.
// Usage: node scripts/db-verify.mjs
//
// Supabase CLI v3.4+ uses `supabase db query --remote --yes <sql>` and renders
// results with box-drawing borders (┌┐└┘│). Booleans render as "true"/"false",
// integers as bare digits. This script parses those formats explicitly.

import { readdir } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const exec = promisify(execFile);
const __dir = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dir, "..");
// On Windows the .bin/supabase shim is a bash script that Node cannot spawn.
// Invoke the JS entry-point directly via the current node executable instead.
const SUPABASE_BIN = resolve(root, "node_modules/supabase/dist/supabase.js");

async function runQuery(sql) {
  try {
    const { stdout, stderr } = await exec(
      process.execPath,
      [SUPABASE_BIN, "db", "query", "--remote", "--yes", sql],
      { cwd: root },
    );
    // Table output is on stdout when invoked via node; stderr carries status/update notices
    return stdout || stderr;
  } catch (err) {
    return (err.stdout ?? "") || (err.stderr ?? "");
  }
}

// Extract the first data-cell value from a box-drawing table rendered by supabase db query.
// Table structure: ┌─┐ (top border) │ header │ ├─┤ (separator) │ value │ └─┘ (bottom border)
// We skip border rows (contain ┌┐└┘├┤─) and also skip the first non-border row (the header).
function firstCell(output) {
  let headerSeen = false;
  for (const line of (output ?? "").split("\n")) {
    if (!line.includes("│")) continue;
    if (/[┌┐└┘├┤─]/.test(line)) continue;
    // First non-border │ row is the column header names — skip it
    if (!headerSeen) { headerSeen = true; continue; }
    const cell = line.split("│")[1]?.trim();
    if (cell !== undefined && cell !== "") return cell;
  }
  return null;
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

// Assert that the first cell equals "true" (boolean EXISTS query)
async function checkExists(name, sql) {
  const output = await runQuery(sql);
  const cell = firstCell(output);
  if (cell === "true") pass(name);
  else fail(name, `got: ${cell ?? "(no output)"}`);
}

// Assert that the first cell is a positive integer (count query)
async function checkCount(name, sql, expected) {
  const output = await runQuery(sql);
  const cell = firstCell(output);
  const n = parseInt(cell ?? "", 10);
  if (expected !== undefined ? n === expected : n > 0) pass(name);
  else fail(name, `got: ${cell ?? "(no output)"}${expected !== undefined ? `, expected: ${expected}` : ", expected: > 0"}`);
}

async function main() {
  console.log("Post-deployment verification\n");

  // 1. Migration count matches local files
  const localFiles = (await readdir(resolve(root, "supabase/migrations")))
    .filter((f) => f.endsWith(".sql"));
  const expectedCount = localFiles.length;
  await checkCount(
    `schema_migrations has ${expectedCount} rows`,
    `SELECT count(*)::int AS n FROM supabase_migrations.schema_migrations;`,
    expectedCount,
  );

  // 2. Critical functions exist
  for (const fn of [
    "admit_ai_provider",
    "adjust_admin_credits",
    "current_account_active",
    "apply_payment",
    "apply_refund",
  ]) {
    await checkCount(
      `function ${fn} exists`,
      `SELECT count(*)::int AS n FROM pg_proc WHERE proname = '${fn}';`,
    );
  }

  // 3. private.ai_gate exists and has exactly 1 row
  await checkExists(
    "private.ai_gate exists",
    `SELECT EXISTS(SELECT 1 FROM pg_tables WHERE schemaname='private' AND tablename='ai_gate') AS exists;`,
  );
  await checkCount(
    "private.ai_gate has 1 row",
    `SELECT count(*)::int AS n FROM private.ai_gate;`,
    1,
  );

  // 4. private.ai_attempts exists
  await checkExists(
    "private.ai_attempts exists",
    `SELECT EXISTS(SELECT 1 FROM pg_tables WHERE schemaname='private' AND tablename='ai_attempts') AS exists;`,
  );

  // 5. webhook_events has lease columns
  for (const col of ["lease_token", "locked_until", "attempts"]) {
    await checkExists(
      `webhook_events.${col} exists`,
      `SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='webhook_events' AND column_name='${col}') AS exists;`,
    );
  }

  // 6. billing_jobs.lease_token exists
  await checkExists(
    "billing_jobs.lease_token exists",
    `SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='billing_jobs' AND column_name='lease_token') AS exists;`,
  );

  // 7. Encrypted columns on attempts and feedback
  for (const [tbl, col] of [
    ["attempts", "transcript_enc"],
    ["attempts", "scratchpad_enc"],
    ["feedback", "report_enc"],
  ]) {
    await checkExists(
      `${tbl}.${col} exists`,
      `SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='${tbl}' AND column_name='${col}') AS exists;`,
    );
  }

  // 8. CHECK constraints on encrypted columns
  for (const constraint of [
    "attempts_transcript_enc_format",
    "attempts_scratchpad_enc_format",
    "feedback_report_enc_format",
  ]) {
    await checkExists(
      `constraint ${constraint} exists`,
      `SELECT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='${constraint}') AS exists;`,
    );
  }

  // 9. Backfill functions exist
  for (const fn of ["crypto_backfill_page", "crypto_backfill_replace"]) {
    await checkCount(
      `function ${fn} exists`,
      `SELECT count(*)::int AS n FROM pg_proc WHERE proname = '${fn}';`,
    );
  }

  // 10. Billing lease functions exist
  for (const fn of ["claim_billing_job", "claim_billing_event"]) {
    await checkCount(
      `function ${fn} exists`,
      `SELECT count(*)::int AS n FROM pg_proc WHERE proname = '${fn}';`,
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
