import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { SECRET_INVENTORY } from "../../lib/security/secret-inventory";
import { parseEnvContent } from "./env-file";

const repoRoot = process.cwd();
const errors: string[] = [];
const warnings: string[] = [];

// 1. Verify .env.example and agent/.env.example contain no populated secret values.
const secretNames = new Set(
  SECRET_INVENTORY.filter((e) => e.classification === "secret").map((e) => e.name),
);

for (const template of [".env.example", path.join("agent", ".env.example")]) {
  const full = path.join(repoRoot, template);
  if (!existsSync(full)) {
    errors.push(`Missing template: ${template}`);
    continue;
  }
  const parsed = parseEnvContent(readFileSync(full, "utf8"));
  for (const [key, val] of parsed.entries()) {
    if (secretNames.has(key) && val.trim() !== "") {
      errors.push(`Template ${template} has a non-empty value for secret ${key}`);
    }
    if (key.startsWith("NEXT_PUBLIC_") && secretNames.has(key)) {
      errors.push(`Public variable ${key} is classified as secret.`);
    }
  }
}

// 2. Verify .gitignore ignores .env* while allowing .env.example.
const gitignore = existsSync(path.join(repoRoot, ".gitignore"))
  ? readFileSync(path.join(repoRoot, ".gitignore"), "utf8")
  : "";
if (!gitignore.includes(".env")) {
  errors.push(".gitignore does not exclude .env files.");
}

// 3. Verify no NEXT_PUBLIC_ variable in inventory is marked secret.
for (const entry of SECRET_INVENTORY) {
  if (entry.name.startsWith("NEXT_PUBLIC_") && entry.classification === "secret") {
    errors.push(`Inventory error: ${entry.name} starts with NEXT_PUBLIC_ but is marked secret.`);
  }
}

console.log(
  JSON.stringify(
    {
      ok: errors.length === 0,
      inventoryCount: SECRET_INVENTORY.length,
      errors,
      warnings,
    },
    null,
    2,
  ),
);

if (errors.length > 0) process.exit(1);
