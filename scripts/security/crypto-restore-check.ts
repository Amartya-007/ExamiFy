import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { authFixture } from "../../tests/billing-test-db";
import {
  CryptoAuthError,
  decryptJson,
  encryptJson,
  EnvironmentKeyProvider,
  needsRotation,
  reencryptEnvelope,
} from "../../lib/security/crypto";

async function runRestoreDrill() {
  const keyV1 = randomBytes(32).toString("base64");
  const keyV2 = randomBytes(32).toString("base64");

  const providerV1 = new EnvironmentKeyProvider({
    EXAMIFY_CRYPTO_PROVIDER: "env",
    EXAMIFY_DATA_ACTIVE_KID: "v1",
    EXAMIFY_DATA_KEYRING_JSON: JSON.stringify({ v1: keyV1 }),
  });

  const providerRotated = new EnvironmentKeyProvider({
    EXAMIFY_CRYPTO_PROVIDER: "env",
    EXAMIFY_DATA_ACTIVE_KID: "v2",
    EXAMIFY_DATA_KEYRING_JSON: JSON.stringify({ v1: keyV1, v2: keyV2 }),
  });

  const providerMissingHistorical = new EnvironmentKeyProvider({
    EXAMIFY_CRYPTO_PROVIDER: "env",
    EXAMIFY_DATA_ACTIVE_KID: "v2",
    EXAMIFY_DATA_KEYRING_JSON: JSON.stringify({ v2: keyV2 }),
  });

  const userId = randomUUID();
  const attemptId = randomUUID();
  const turns = [
    { role: "assistant", content: "Tell me about your architecture." },
    { role: "user", content: "We use AES-256-GCM with per-record AAD." },
  ];

  const aad = { entity: "attempt" as const, id: attemptId, field: "transcript", ownerId: userId };
  const encV1 = encryptJson(turns, aad, providerV1);
  // Use a separate database after closing the source. Only the encrypted row
  // and catalog are in the image. The synthetic keys stay in this process.
  const source = new PGlite();
  let image;
  try {
    await source.exec(authFixture);
    await source.exec(readFileSync("supabase/baseline/examify_full_schema.sql", "utf8"));
    await source.query("insert into auth.users (id) values ($1)", [userId]);
    await source.query(
      "insert into public.attempts (id, owner_id, mode, transcript_enc) values ($1, $2, 'practice', $3)",
      [attemptId, userId, JSON.stringify(encV1)],
    );
    image = await source.dumpDataDir();
  } finally {
    await source.close();
  }
  assert.ok(image.size > 0);
  const restoredDb = new PGlite({ loadDataDir: image });
  try {
    await restoredDb.waitReady;
    const readEnvelope = async () => {
      const { rows } = await restoredDb.query<{ transcript: unknown; transcript_enc: unknown }>(
        "select transcript, transcript_enc from public.attempts where id = $1 and owner_id = $2",
        [attemptId, userId],
      );
      assert.equal(rows.length, 1);
      assert.deepEqual(rows[0].transcript, []);
      return rows[0].transcript_enc;
    };
    const restored = await readEnvelope();
    assert.deepEqual(decryptJson(restored, aad, providerRotated), turns);
    assert.equal(needsRotation(restored, providerRotated), true);
    assert.throws(() => decryptJson(restored, aad, providerMissingHistorical), CryptoAuthError);

    const encV2 = reencryptEnvelope(restored, aad, providerRotated);
    await restoredDb.query(
      "update public.attempts set transcript_enc = $1 where id = $2 and owner_id = $3",
      [JSON.stringify(encV2), attemptId, userId],
    );
    const rotated = await readEnvelope();
    assert.equal(needsRotation(rotated, providerRotated), false);
    assert.deepEqual(decryptJson(rotated, aad, providerMissingHistorical), turns);
  } finally {
    await restoredDb.close();
  }

  console.log(
    JSON.stringify({
      ok: true,
      drill: "isolated-pglite-restore-and-historical-key-check",
      restoredImageBytes: image.size,
      historicalDecryption: "passed",
      missingKeyFailClosed: "passed",
      rotationToV2: "passed",
    }),
  );
}

runRestoreDrill().catch(() => {
  console.error(JSON.stringify({ ok: false, error: "Encrypted restore verification failed" }));
  process.exit(1);
});
