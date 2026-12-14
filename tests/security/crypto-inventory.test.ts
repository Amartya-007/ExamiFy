import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { EnvironmentKeyProvider, encryptString, encryptJson } from "../../lib/security/crypto";
import { verifyFields, assertRetirable } from "../../scripts/security/field-inventory";

test("verification visits late rows even after short server pages and blocks referenced or unreadable keys", async () => {
  const keys = { v1: randomBytes(32).toString("base64"), v2: randomBytes(32).toString("base64") };
  const provider = (kid: string) =>
    new EnvironmentKeyProvider({
      EXAMIFY_DATA_ACTIVE_KID: kid,
      EXAMIFY_DATA_KEYRING_JSON: JSON.stringify(keys),
    });
  const owner_id = randomUUID();
  const rows = Array.from({ length: 503 }, (_, n) => ({
    id: "00000000-0000-4000-8000-" + String(n + 1).padStart(12, "0"),
    owner_id,
    fields: {
      transcript: [],
      transcript_enc: null,
      scratchpad: "",
      scratchpad_enc: null as unknown,
    },
  }));
  const last = rows.at(-1)!;
  last.fields.scratchpad_enc = encryptString(
    "synthetic",
    { entity: "attempt", id: last.id, ownerId: owner_id, field: "scratchpad" },
    provider("v1"),
  );
  const feedback = [
    {
      id: last.id,
      owner_id,
      fields: {
        report: {},
        report_enc: encryptJson(
          { grade: 1 },
          { entity: "feedback", id: last.id, ownerId: owner_id, field: "report" },
          provider("v2"),
        ),
      },
    },
  ];
  const run = () =>
    verifyFields(provider("v2"), async (scope, after) =>
      (scope === "attempts" ? rows : feedback).filter((r) => !after || r.id > after).slice(0, 27),
    );
  const result = await run();
  assert.equal(result.verifiedCiphertexts, 2);
  assert.equal(result.ciphertextsByKid.v1, 1);
  assert.throws(() => assertRetirable(result, "v1"));
  last.fields.scratchpad_enc = {};
  const failed = await run();
  assert.equal(failed.failed, 1);
  assert.throws(() => assertRetirable(failed, "v1"));
  last.fields.scratchpad_enc = null;
  const awaited = await run();
  assert.doesNotThrow(() => assertRetirable(awaited, "v1"));
  await assert.rejects(
    verifyFields(provider("v2"), async () => [last]),
    /cursor/i,
  );
});
test("failed decryption emits only a category without owner or record identifiers", async (t) => {
  const { decryptAttemptScratchpad } = await import("../../lib/security/encrypted-fields");
  const owner = randomUUID(),
    attempt = randomUUID();
  const output: string[] = [];
  t.mock.method(console, "error", (...args: unknown[]) => output.push(args.join(" ")));
  assert.throws(() =>
    decryptAttemptScratchpad(attempt, owner, { bad: "synthetic-ciphertext" }, "private-fallback"),
  );
  assert.equal(output.length, 1);
  assert.equal(JSON.parse(output[0]).event, "crypto.decrypt.failed");
  for (const value of [attempt, owner, "synthetic-ciphertext", "private-fallback"])
    assert.ok(!output[0].includes(value));
});
test("maintenance rejects target ambiguity and production flags from either source", async () => {
  const { maintenanceEnv } = await import("../../scripts/security/maintenance-env");
  for (const name of [
    "NEXT_PUBLIC_SUPABASE_URL",
    "SUPABASE_SECRET_KEY",
    "EXAMIFY_DATA_KEYRING_JSON",
    "EXAMIFY_DATA_ACTIVE_KID",
  ]) {
    assert.throws(
      () => maintenanceEnv(new Map([[name, "one"]]), { [name]: "two" }, ["--apply"]),
      /Conflicting/,
    );
  }
  for (const flag of ["NODE_ENV", "VERCEL_ENV"]) {
    assert.throws(
      () => maintenanceEnv(new Map([[flag, "production"]]), { [flag]: "test" }, ["--apply"]),
      /approval/,
    );
    assert.throws(
      () => maintenanceEnv(new Map(), { [flag]: "production" }, ["--apply", "--allow-production"]),
      /approval/,
    );
    assert.doesNotThrow(() =>
      maintenanceEnv(new Map(), { [flag]: "production" }, [
        "--apply",
        "--approve",
        "--allow-production",
      ]),
    );
  }
});
