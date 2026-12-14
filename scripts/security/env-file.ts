import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

export function parseEnvContent(content: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    map.set(key, value);
  }
  return map;
}

export function loadEnvFiles(paths: string[]): Map<string, string> {
  const merged = new Map<string, string>();
  // Later files in the list override earlier ones (e.g. .env then .env.local).
  for (const filePath of paths) {
    if (!existsSync(filePath)) continue;
    const parsed = parseEnvContent(readFileSync(filePath, "utf8"));
    for (const [k, v] of parsed.entries()) {
      merged.set(k, v);
    }
  }
  return merged;
}

export function assertUntrackedDestination(targetPath: string, repoRoot: string): void {
  const resolved = path.resolve(targetPath);
  const rel = path.relative(repoRoot, resolved);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Refusing to write secrets outside repository root: ${targetPath}`);
  }
  const base = path.basename(resolved);
  if (base === ".env.example" || base === ".env.template" || base.endsWith(".md")) {
    throw new Error(`Refusing to write secrets to template/doc file: ${rel}`);
  }
  try {
    execFileSync("git", ["ls-files", "--error-unmatch", rel], {
      cwd: repoRoot,
      stdio: "ignore",
    });
    // Exit code 0 means the file is tracked by git!
    throw new Error(`Refusing to write secrets to git-tracked file: ${rel}`);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Refusing to write")) {
      throw error;
    }
    // Non-zero exit code from git ls-files --error-unmatch means untracked -> safe.
  }
}

export function upsertEnvFile(
  targetPath: string,
  updates: ReadonlyMap<string, string>,
  repoRoot: string,
): void {
  assertUntrackedDestination(targetPath, repoRoot);
  const existing = existsSync(targetPath) ? readFileSync(targetPath, "utf8") : "";
  const lines = existing ? existing.split(/\r?\n/) : [];
  const remaining = new Map(updates);
  const out: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    const eq = trimmed.indexOf("=");
    if (trimmed && !trimmed.startsWith("#") && eq > 0) {
      const key = trimmed.slice(0, eq).trim();
      if (remaining.has(key)) {
        out.push(`${key}=${remaining.get(key)!}`);
        remaining.delete(key);
        continue;
      }
    }
    out.push(line);
  }

  for (const [key, value] of remaining.entries()) {
    out.push(`${key}=${value}`);
  }

  const finalText = out.join("\n").replace(/\n*$/, "\n");
  const tmpPath = `${targetPath}.${process.pid}.tmp`;
  try {
    writeFileSync(tmpPath, finalText, { encoding: "utf8", mode: 0o600 });
    try {
      chmodSync(tmpPath, 0o600);
    } catch {
      // chmod may be a no-op on Windows.
    }
    renameSync(tmpPath, targetPath);
  } catch (error) {
    if (existsSync(tmpPath)) {
      try {
        unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup failure.
      }
    }
    throw error;
  }
}
