#!/usr/bin/env node
// Pre-deployment database preflight: identifies pending migrations and dependency issues.
// Usage: node scripts/db-preflight.mjs
//
// On Windows the .bin/supabase shim is a bash script that Node cannot spawn.
// We invoke node_modules/supabase/dist/supabase.js via the current node executable.
// Table output from `supabase db query` is on stdout when invoked this way.
import { readdir, readFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const exec = promisify(execFile);
const __dir = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dir, "..");
const SUPABASE_BIN = resolve(root, "node_modules/supabase/dist/supabase.js");

async function runSupabase(...args) {
  try {
    const { stdout, stderr } = await exec(process.execPath, [SUPABASE_BIN, ...args], { cwd: root });
    return { stdout, stderr, ok: true };
  } catch (err) {
    return { stdout: err.stdout ?? "", stderr: err.stderr ?? "", ok: false, err };
  }
}

async function query(sql) {
  const { stdout, ok } = await runSupabase("db", "query", "--remote", "--yes", sql);
  if (!ok) return null;
  return stdout;
}

async function getProjectRef() {
  try {
    const ref = (await readFile(resolve(root, "supabase/.temp/project-ref"), "utf8")).trim();
    if (ref) return ref;
  } catch {}
  const env = process.env.SUPABASE_PROJECT_ID?.trim();
  if (env) return env;
  throw new Error("No linked project found. Run `supabase link` first or set SUPABASE_PROJECT_ID.");
}

// Extract the first data-cell value from a box-drawing table rendered by supabase db query.
// Table structure: ┌─┐ (top border) │ header │ ├─┤ (separator) │ value │ └─┘ (bottom border)
// We skip border rows (contain ┌┐└┘├┤─) and also skip the first non-border row (the header).
function firstCell(output) {
  let headerSeen = false;
  for (const line of (output ?? "").split("\n")) {
    if (!line.includes("│")) continue;
    if (/[┌┐└┘├┤─]/.test(line)) continue;
    if (!headerSeen) { headerSeen = true; continue; }
    const cell = line.split("│")[1]?.trim();
    if (cell !== undefined && cell !== "") return cell;
  }
  return null;
}

async function main() {
  const projectRef = await getProjectRef();

  // Guard: reject local instance refs (they are not 16–26 lowercase alphanumeric chars)
  if (!/^[a-z][a-z0-9]{15,25}$/.test(projectRef)) {
    console.error(`ERROR: Project ref "${projectRef}" does not look like a hosted Supabase project.`);
    console.error("       Refusing to run preflight against a potential local instance.");
    process.exit(1);
  }

  console.log(`Preflight: project ${projectRef}`);

  // List local migration files
  const migrationDir = resolve(root, "supabase/migrations");
  const localFiles = (await readdir(migrationDir))
    .filter((f) => f.endsWith(".sql"))
    .sort();

  // Get remote migration list
  const { stdout: listOut, ok: listOk } = await runSupabase("migration", "list", "--remote");
  if (!listOk) {
    console.error("ERROR: Could not retrieve remote migration list.");
    process.exit(1);
  }

  // Parse applied versions. The CLI (invoked via node supabase.js) renders a pipe-separated
  // table with backtick-quoted versions:
  //   Local            | Remote           | Time (UTC)
  //   `20261126114350` | `20261126114350` | `2026-11-26 11:43:50`
  //   `20261129150000` |                  |   ← pending (remote column empty)
  // A migration is applied remotely when the remote column (cols[1]) contains a version.
  const appliedVersions = new Set();
  for (const line of listOut.split("\n")) {
    const cols = line.split("|").map((s) => s.trim());
    if (cols.length < 2) continue;
    // Extract version from backtick-quoted remote column
    const remoteMatch = cols[1].match(/`(\d{14})`/);
    if (remoteMatch) appliedVersions.add(remoteMatch[1]);
  }

  const pending = localFiles.filter((f) => !appliedVersions.has(f.slice(0, 14)));
  console.log(`\nLocal migrations:   ${localFiles.length}`);
  console.log(`Applied remotely:   ${appliedVersions.size}`);
  console.log(`Pending:            ${pending.length}`);

  if (pending.length === 0) {
    console.log("\nNo pending migrations. Database is up to date.");
    process.exit(0);
  }

  console.log("\nPending migrations:");
  for (const f of pending) console.log("  " + f);

  // Dependency check: for each pending migration's functions, verify schema-qualified
  // tables they reference exist in production.
  let dependencyIssues = 0;
  const tableRefPattern = /(?:FROM|JOIN|INTO|UPDATE|REFERENCES|TABLE)\s+([a-zA-Z_][a-zA-Z0-9_.]*)/gi;
  const functionPattern = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+/gi;

  for (const file of pending) {
    const sql = await readFile(resolve(migrationDir, file), "utf8");
    const referencedTables = new Set();

    if ([...sql.matchAll(functionPattern)].length > 0) {
      let match;
      tableRefPattern.lastIndex = 0;
      while ((match = tableRefPattern.exec(sql)) !== null) {
        const name = match[1];
        if (name.includes(".")) referencedTables.add(name); // only schema-qualified
      }
    }

    for (const tableRef of referencedTables) {
      const [schema, tname] = tableRef.split(".");
      if (!tname) continue;
      const checkSql = `SELECT EXISTS(SELECT 1 FROM pg_tables WHERE schemaname='${schema.replace(/'/g, "''")}' AND tablename='${tname.replace(/'/g, "''")}') AS exists;`;
      const result = await query(checkSql);
      // firstCell returns "true" or "false"; "false" means the table is missing
      if (firstCell(result) === "false") {
        console.error(`\nDEPENDENCY ISSUE in ${file}: table ${tableRef} does not exist in production`);
        dependencyIssues++;
      }
    }
  }

  // Check pg_proc for existing public functions with missing relation dependencies
  const depResult = await query(`
    SELECT p.proname
    FROM pg_proc p
    JOIN pg_depend d ON d.objid = p.oid AND d.deptype = 'n'
    WHERE p.pronamespace = 'public'::regnamespace
      AND NOT EXISTS (
        SELECT 1 FROM pg_class rc
        WHERE rc.oid = d.refobjid AND rc.relkind IN ('r','v','m','p')
      )
    LIMIT 20;
  `);
  // If any data rows are present (a data row contains │ but not ─ at start)
  const hasDepRows = (depResult ?? "").split("\n")
    .some((l) => l.includes("│") && !/[┌┐└┘├┤─]/.test(l) && l.split("│")[1]?.trim());
  if (hasDepRows) {
    console.error("\nFunctions with potentially missing dependencies detected in pg_proc.");
    dependencyIssues++;
  }

  console.log(`\nDependency issues found: ${dependencyIssues}`);

  if (dependencyIssues > 0) {
    console.error("\nPREFLIGHT FAILED: resolve dependency issues before pushing migrations.");
    process.exit(1);
  }

  console.log(`\nPREFLIGHT PASSED: ${pending.length} migration(s) pending, no dependency issues detected.`);
  process.exit(0);
}

main().catch((err) => {
  console.error("Preflight error:", err.message);
  process.exit(1);
});
