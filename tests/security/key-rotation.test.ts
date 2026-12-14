import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import {
  CryptoAuthError,
  CryptoError,
  decryptJson,
  encryptJson,
  EnvironmentKeyProvider,
  needsRotation,
  reencryptEnvelope,
} from "../../lib/security/crypto";
import {
  decryptAttemptScratchpad,
  decryptAttemptTranscript,
  decryptFeedbackReport,
} from "../../lib/security/encrypted-fields";

test("two-phase key rotation preserves historical decryption and re-encrypts to active key", () => {
  const k1 = randomBytes(32).toString("base64");
  const k2 = randomBytes(32).toString("base64");

  const pV1 = new EnvironmentKeyProvider({
    EXAMIFY_CRYPTO_PROVIDER: "env",
    EXAMIFY_DATA_ACTIVE_KID: "v1",
    EXAMIFY_DATA_KEYRING_JSON: JSON.stringify({ v1: k1 }),
  });

  const pPrepare = new EnvironmentKeyProvider({
    EXAMIFY_CRYPTO_PROVIDER: "env",
    EXAMIFY_DATA_ACTIVE_KID: "v1",
    EXAMIFY_DATA_KEYRING_JSON: JSON.stringify({ v1: k1, v2: k2 }),
  });

  const pActivateV2 = new EnvironmentKeyProvider({
    EXAMIFY_CRYPTO_PROVIDER: "env",
    EXAMIFY_DATA_ACTIVE_KID: "v2",
    EXAMIFY_DATA_KEYRING_JSON: JSON.stringify({ v1: k1, v2: k2 }),
  });

  const pRetireV1 = new EnvironmentKeyProvider({
    EXAMIFY_CRYPTO_PROVIDER: "env",
    EXAMIFY_DATA_ACTIVE_KID: "v2",
    EXAMIFY_DATA_KEYRING_JSON: JSON.stringify({ v2: k2 }),
  });

  const ctx = { entity: "attempt" as const, id: randomUUID(), field: "transcript", ownerId: randomUUID() };
  const payload = [{ role: "user", content: "My answer" }];

  const cipherV1 = encryptJson(payload, ctx, pV1);
  assert.equal(cipherV1.kid, "v1");
  assert.equal(needsRotation(cipherV1, pPrepare), false);

  // Stage 2: v2 active; v1 still decrypts and is flagged for rotation
  assert.equal(needsRotation(cipherV1, pActivateV2), true);
  assert.deepEqual(decryptJson(cipherV1, ctx, pActivateV2), payload);

  // Re-encrypt to v2
  const cipherV2 = reencryptEnvelope(cipherV1, ctx, pActivateV2);
  assert.equal(cipherV2.kid, "v2");
  assert.equal(needsRotation(cipherV2, pActivateV2), false);

  // Stage 3: retiring v1 fails closed on v1 ciphertexts, succeeds on v2
  assert.throws(() => decryptJson(cipherV1, ctx, pRetireV1), CryptoAuthError);
  assert.deepEqual(decryptJson(cipherV2, ctx, pRetireV1), payload);
});

test("encrypted-fields helpers fall back only for unmigrated plaintext, never on malformed ciphertext", () => {
  const attemptId = randomUUID();
  const ownerId = randomUUID();

  // Unmigrated legacy plaintext works
  assert.deepEqual(
    decryptAttemptTranscript(attemptId, ownerId, null, [{ role: "user", content: "legacy" }]),
    [{ role: "user", content: "legacy" }],
  );
  assert.equal(decryptAttemptScratchpad(attemptId, ownerId, null, "legacy notes"), "legacy notes");
  assert.deepEqual(decryptFeedbackReport(attemptId, ownerId, null, { totalScore: 80 }), {
    totalScore: 80,
  });

  // Malformed ciphertext in legacy column fails closed
  const fakeEnvelope = { v: 1, alg: "A256GCM", kid: "v1", iv: "a", tag: "b", ct: "c" };
  assert.throws(() => decryptAttemptTranscript(attemptId, ownerId, null, fakeEnvelope), CryptoError);
  assert.throws(() => decryptFeedbackReport(attemptId, ownerId, null, fakeEnvelope), CryptoError);
});
