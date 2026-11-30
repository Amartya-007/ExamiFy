import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { catalogOf } from "./catalog";
test("merged baseline schema matches the result of all migrations", async () => {
  const path = "supabase/migrations/";
  const files = (await readdir(path)).filter((f) => f.endsWith(".sql")).sort();
  const migrated = await catalogOf(await Promise.all(files.map((f) => readFile(path + f, "utf8"))));
  const baseline = await catalogOf([
    await readFile("supabase/baseline/examify_full_schema.sql", "utf8"),
  ]);
  const missing = migrated.filter((x) => !baseline.includes(x));
  const extra = baseline.filter((x) => !migrated.includes(x));
  assert.deepEqual({ missing, extra }, { missing: [], extra: [] });
});
