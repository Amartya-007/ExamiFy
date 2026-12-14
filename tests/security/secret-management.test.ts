import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { cryptoReadiness, resetCryptoCacheForTests } from "../../lib/security/crypto";
import { SECRET_INVENTORY, WORKER_FORBIDDEN_SECRETS } from "../../lib/security/secret-inventory";
import { assertUntrackedDestination, upsertEnvFile } from "../../scripts/security/env-file";

test("secret inventory enforces service isolation and public classification", () => {
  for (const entry of SECRET_INVENTORY) {
    if (entry.name.startsWith("NEXT_PUBLIC_")) {
      assert.equal(entry.classification, "public", `${entry.name} must be public`);
    }
  }
  assert.ok(WORKER_FORBIDDEN_SECRETS.has("EXAMIFY_DATA_KEYRING_JSON"));
  assert.ok(WORKER_FORBIDDEN_SECRETS.has("SUPABASE_SECRET_KEY"));
  assert.ok(WORKER_FORBIDDEN_SECRETS.has("RAZORPAY_KEY_SECRET"));
});

test("cryptoReadiness never exposes raw key material", () => {
  resetCryptoCacheForTests();
  const secretKey = randomBytes(32).toString("base64");
  const status = cryptoReadiness({
    EXAMIFY_CRYPTO_PROVIDER: "env",
    EXAMIFY_DATA_ACTIVE_KID: "v1",
    EXAMIFY_DATA_KEYRING_JSON: JSON.stringify({ v1: secretKey }),
  });

  const serialized = JSON.stringify(status);
  assert.equal(status.data.configured, true);
  assert.equal(status.data.activeKid, "v1");
  assert.equal(serialized.includes(secretKey), false);
  resetCryptoCacheForTests();
});

test("env-file helper refuses tracked files and preserves comments and existing values", () => {
  assert.throws(
    () => assertUntrackedDestination(path.join(process.cwd(), ".env.example"), process.cwd()),
    /Refusing to write/,
  );

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "examify-env-"));
  try {
    const target = path.join(tmpDir, ".env.local");
    writeFileSync(target, "# Header comment\nEXISTING=keep-me\n", "utf8");
    upsertEnvFile(target, new Map([["NEW_SECRET", "val123"]]), tmpDir);
    const updated = readFileSync(target, "utf8");
    assert.match(updated, /# Header comment/);
    assert.match(updated, /EXISTING=keep-me/);
    assert.match(updated, /NEW_SECRET=val123/);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
