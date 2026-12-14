#!/usr/bin/env node
// Pre-deployment database preflight: identifies pending migrations and dependency issues.
// Usage: node scripts/db-preflight.mjs
import { readdir, readFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const exec = promisify(execFile);
const __dir = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dir, "..");

async function getProjectRef() {
  // Read the linked project ref from supabase/.temp/project-ref (set by `supabase link`)
  try {
    const ref = (await readFile(resolve(root, "supabase/.temp/project-ref"), "utf8")).trim();
    if (ref) return ref;
  } catch {}
  // Fallback: SUPABASE_PROJECT_ID env var
  const env = process.env.SUPABASE_PROJECT_ID?.trim();
  if (env) return env;
  throw new Error(
    "No linked project found. Run `supabase link` first or set SUPABASE_PROJECT_ID.",
  );
}

async function runSupabase(...args) {
  try {
    const { stdout, stderr } = await exec(
      resolve(root, "node_modules/.bin/supabase"),
      args,
      { cwd: root },
    );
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

async function main() {
  const projectRef = await getProjectRef();

  // Guard: reject local instance refs (they look like short local IDs, not 20-char project IDs)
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
  const { stdout: listOut, ok: listOk } = await runSupabase(
    "migration", "list", "--remote",
  );
  if (!listOk) {
    console.error("ERROR: Could not retrieve remote migration list.");
    console.error(listOut);
    process.exit(1);
  }

  // Parse applied versions from migration list output.
  // The CLI renders a Unicode table: │ <version> │ <local> │ <remote> │ ...
  // A migration is applied remotely when cols[3] contains a date string (20\d{12})
  // or a checkmark (✓). Treat any other non-empty value as unapplied to avoid
  // misclassifying error text as "applied".
  const appliedVersions = new Set();
  const REMOTE_APPLIED = /20\d{12}|✓|applied/i;
  for (const line of listOut.split("\n")) {
    const versionMatch = line.match(/│\s*(\d{14})\s*│/);
    if (!versionMatch) continue;
    const cols = line.split("│").map((s) => s.trim());
    // cols[0]="", cols[1]=version, cols[2]=local, cols[3]=remote
    if (cols.length >= 4 && REMOTE_APPLIED.test(cols[3])) {
      appliedVersions.add(versionMatch[1]);
    }
  }

  // Identify pending: local but not applied remotely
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

  // Dependency check: for each pending migration, extract referenced table names
  // and verify they exist via pg_tables
  let dependencyIssues = 0;
  const tableRefPattern = /(?:FROM|JOIN|INTO|UPDATE|REFERENCES|TABLE)\s+([a-zA-Z_][a-zA-Z0-9_.]*)/gi;
  const functionPattern = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+([a-zA-Z_][a-zA-Z0-9_.]*)/gi;

  for (const file of pending) {
    const sql = await readFile(resolve(migrationDir, file), "utf8");
    const referencedTables = new Set();

    // Extract tables that functions reference (not DDL targets themselves)
    const funcMatches = [...sql.matchAll(functionPattern)];
    if (funcMatches.length > 0) {
      let match;
      tableRefPattern.lastIndex = 0;
      while ((match = tableRefPattern.exec(sql)) !== null) {
        const name = match[1].replace(/^public\./, "").replace(/^private\./, "");
        // Skip SQL keywords and common non-table names
        if (!/^(select|where|set|on|and|or|not|null|true|false|begin|end|declare|returns|table|function|index|schema|constraint|trigger|policy|sequence|view|type|row|column|default|primary|foreign|key|unique|check|references|delete|insert|update|from|join|into|values|case|when|then|else|found|strict|volatile|stable|immutable|language|security|invoker|definer|search_path|returns|setof|jsonb|text|uuid|boolean|integer|bigint|timestamptz|interval|perform|raise|exception|notice|format|coalesce|exists|array|unnest|sum|count|max|min|ceil|floor|now|date_trunc|clock_timestamp|make_interval|extract|epoch|nextval|public|private|auth|pg_advisory_xact_lock|hashtextextended|btrim|length|jsonb_build_object|jsonb_agg|jsonb_typeof|jsonb_each|jsonb_populate_record|jsonb_strip_nulls|excluded|found)$/.test(name.toLowerCase())) {
          referencedTables.add(match[1]);
        }
      }
    }

    if (referencedTables.size === 0) continue;

    // Check existence of tables that look like schema-qualified names
    const schemaQualified = [...referencedTables].filter((t) => t.includes("."));
    if (schemaQualified.length === 0) continue;

    for (const tableRef of schemaQualified) {
      const [schema, tname] = tableRef.split(".");
      if (!tname) continue;
      const checkSql = `SELECT EXISTS(SELECT 1 FROM pg_tables WHERE schemaname='${schema.replace(/'/g, "''")}' AND tablename='${tname.replace(/'/g, "''")}') AS exists;`;
      const result = await query(checkSql);
      // Use a strict pattern: the CLI renders booleans as " f " (space-padded) in a table cell.
      // Match only a cell-bounded false value to avoid false positives from error messages.
      if (result && /[│|]\s*f\s*[│|]/.test(result)) {
        console.error(`\nDEPENDENCY ISSUE in ${file}:`);
        console.error(`  Table ${tableRef} does not exist in production`);
        dependencyIssues++;
      }
    }
  }

  // Check pg_proc for functions with missing relation dependencies
  const funcDepCheckSql = `
    SELECT p.proname, d.refobjid::regclass::text AS missing_relation
    FROM pg_proc p
    JOIN pg_depend d ON d.objid = p.oid AND d.deptype = 'n'
    JOIN pg_class c ON c.oid = d.refobjid
    WHERE p.pronamespace = 'public'::regnamespace
      AND NOT EXISTS (SELECT 1 FROM pg_class rc WHERE rc.oid = d.refobjid AND rc.relkind IN ('r','v','m','p'))
    LIMIT 20;
  `;
  const depResult = await query(funcDepCheckSql);
  if (depResult && depResult.trim() && !depResult.includes("0 rows") && depResult.includes("|")) {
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
