// Run from any directory with Node. Uses only checked-in files and built-ins.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (path) => readFileSync(join(root, path), "utf8");
const directory = ".agents/skills";
const scripts = JSON.parse(read("package.json")).scripts;
const rows = read("docs/production-readiness/SKILL_ROUTING.md")
  .split(/\r?\n/)
  .filter((line) => line.startsWith("|"))
  .map((line) =>
    line
      .slice(1, -1)
      .split("|")
      .map((cell) => cell.trim()),
  );
const routes = rows.filter(([id]) => /^\d+$/.test(id));
const legend = new Map(
  rows.filter((row) => row.length === 3 && /^[A-Za-z]+$/.test(row[0]) && row[0] !== "Key"),
);
const names = readdirSync(join(root, directory)).filter((name) =>
  existsSync(join(root, directory, name, "SKILL.md")),
);
for (const name of legend.values()) {
  // The only external routing key comes from the Supabase desktop plugin.
  assert(
    names.includes(name) || name === "supabase:supabase-postgres-best-practices",
    `Unresolved skill: ${name}`,
  );
}

assert.equal(routes.length, 102);
for (const [index, row] of routes.entries()) {
  const [id, , primary, supporting] = row;
  assert.equal(id, String(index + 1), "Requirements must remain ordered and unique");
  assert(row.length === 9 && row.every(Boolean), `Missing routing information for ${id}`);
  for (const key of [primary, ...supporting.split(", ")])
    assert(legend.has(key), `Unknown skill key ${key} on ${id}`);
}
// Digest of ID, tab and original label for each line in the owner's source list.
const labels = routes.map(([id, name]) => `${id}\t${name}`).join("\n");
assert.equal(
  createHash("sha256").update(labels).digest("hex"),
  "6021f3fe1435ceed1ad3f250755789cf2c644b3fe2f9fe11f6c0b0fc6fd0161e",
);

const custom = names.filter((name) => name.startsWith("examify-"));
for (const name of custom) {
  assert([...legend.values()].includes(name), `Missing legend entry for ${name}`);
  const content = read(`${directory}/${name}/SKILL.md`);
  for (const [, token] of content.matchAll(/`([^`\n]+)`/g)) {
    if (token.startsWith("npm run "))
      assert(Object.hasOwn(scripts, token.slice(8)), `Unknown script in ${name}: ${token}`);
    const paths = token.startsWith("node ") ? token.split(" ").slice(1) : [token];
    for (const path of paths.filter((value) => /[/.]/.test(value))) {
      assert(existsSync(join(root, path)), `Missing reference in ${name}: ${path}`);
    }
  }
}
assert.equal(custom.length, 9);
console.log(
  `Verified ${routes.length} source requirement labels, their routing fields, and references in ${custom.length} Examify skills.`,
);

// The implementation brief expands several labels. Preserve both lists by ordinal.
const tracker = read("docs/production-readiness/TRACKER.md")
  .split(/\r?\n/)
  .filter((line) => line.startsWith("| PR-"))
  .map((line) =>
    line
      .slice(1, -1)
      .split("|")
      .map((cell) => cell.trim()),
  );
const statuses = new Set([
  "IMPLEMENTED AND VERIFIED",
  "IMPLEMENTED BUT UNVERIFIED",
  "PARTIALLY IMPLEMENTED",
  "NOT IMPLEMENTED",
  "NEEDS IMPROVEMENT",
  "NOT APPLICABLE",
  "REQUIRES OWNER ACTION",
  "BLOCKED BY EXTERNAL INFRASTRUCTURE",
]);
assert.equal(tracker.length, routes.length);
const counts = new Map();
for (const [index, row] of tracker.entries()) {
  assert.equal(row[0], "PR-" + routes[index][0].padStart(3, "0"));
  assert(row.length === 10 && row.every(Boolean), "Missing evidence for " + row[0]);
  assert(
    /^P[0-3]$/.test(row[2]) && statuses.has(row[3]) && statuses.has(row[8]),
    "Invalid status or priority for " + row[0],
  );
  counts.set(row[8], (counts.get(row[8]) ?? 0) + 1);
}
assert.equal(
  createHash("sha256")
    .update(tracker.map(([id, name]) => id + "\t" + name).join("\n"))
    .digest("hex"),
  "15819e329b45fdb3b962510d57337328fe0b93b54224c83bf3db6aa00f2b1e53",
);
console.log("Implementation tracker verified", Object.fromEntries(counts));
