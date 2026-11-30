// Read-only checks of the hosted project, over the Supabase Management API (HTTPS, so no Docker
// and no Postgres port are needed):
// 1. the recorded migration history still matches the local files, and
// 2. the live public/private schema is exactly what those migrations produce, which proves the
//    recorded migrations really ran.
import { execSync } from "node:child_process";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { catalogOf, catalogQuery, normalize } from "../tests/catalog.ts";

// Queries go through a file in the gitignored CLI folder: Windows shells split inline SQL.
await mkdir("supabase/.temp", { recursive: true });
async function hostedQuery<T>(sql: string): Promise<T[]> {
  const file = "supabase/.temp/check-query.sql";
  await writeFile(file, sql);
  const out = execSync(
    `npx supabase db query --remote --read-only --output-format json -f ${file}`,
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  const start = out.indexOf("[");
  if (start < 0) throw new Error("Supabase CLI did not return a JSON result array.");
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let i = start; i < out.length; i++) {
    const char = out[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === "[" || char === "{") depth++;
    else if (char === "]" || char === "}") {
      depth--;
      if (depth === 0) return JSON.parse(out.slice(start, i + 1)) as T[];
    }
  }
  throw new Error("Supabase CLI returned an incomplete JSON result array.");
}
function compare(name: string, expected: string[], actual: string[]) {
  const missing = expected.filter((x) => !actual.includes(x));
  const extra = actual.filter((x) => !expected.includes(x));
  if (!missing.length && !extra.length) return (console.log(`${name}: match`), true);
  console.error(`${name}: differs`, { missing, extra });
  return false;
}

const hosted = await hostedQuery<{ version: string; sql: string }>(
  "select version, array_to_string(statements, E';\\n') as sql from supabase_migrations.schema_migrations order by version",
);
const dir = "supabase/migrations/";
const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
const applied = files.filter((f) => hosted.some((h) => f.startsWith(h.version + "_")));
if (applied.length !== hosted.length) throw new Error("A hosted migration has no local file.");
console.log(`Applied: ${hosted.length}. Pending: ${files.length - applied.length}.`);
for (const f of files.filter((f) => !applied.includes(f))) console.log(`  pending ${f}`);

const local = await catalogOf(await Promise.all(applied.map((f) => readFile(dir + f, "utf8"))));
const recorded = await catalogOf(hosted.map((h) => h.sql + ";"));
const live = (await hostedQuery<{ item: string }>(catalogQuery)).map((r) => normalize(r.item));
const ok = [
  compare("Recorded history vs local files", recorded, local),
  compare("Live hosted schema vs local files", local, live),
].every(Boolean);
process.exit(ok ? 0 : 1);
