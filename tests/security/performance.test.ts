import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import {
  decryptJson,
  encryptJson,
  EnvironmentKeyProvider,
} from "../../lib/security/crypto";

test("measured AES-256-GCM encryption/decryption overhead for 50-turn interview transcript", () => {
  const provider = new EnvironmentKeyProvider({
    EXAMIFY_CRYPTO_PROVIDER: "env",
    EXAMIFY_DATA_ACTIVE_KID: "v1",
    EXAMIFY_DATA_KEYRING_JSON: JSON.stringify({ v1: randomBytes(32).toString("base64") }),
  });

  const turns = Array.from({ length: 50 }, (_, i) => ({
    role: i % 2 === 0 ? "assistant" : "user",
    content: `Turn ${i + 1}: Explaining distributed consensus, lease fencing, and database transactions in detail.`,
    offsetSeconds: i * 15,
  }));

  const ctx = {
    entity: "attempt" as const,
    id: randomUUID(),
    field: "transcript",
    ownerId: randomUUID(),
  };

  const plaintextBytes = Buffer.byteLength(JSON.stringify(turns), "utf8");
  const iterations = 100;

  const t0 = performance.now();
  let envelope = encryptJson(turns, ctx, provider);
  for (let i = 1; i < iterations; i++) {
    envelope = encryptJson(turns, ctx, provider);
  }
  const encryptMs = (performance.now() - t0) / iterations;

  const t1 = performance.now();
  for (let i = 0; i < iterations; i++) {
    const out = decryptJson(envelope, ctx, provider);
    assert.equal(Array.isArray(out), true);
  }
  const decryptMs = (performance.now() - t1) / iterations;

  const envelopeBytes = Buffer.byteLength(JSON.stringify(envelope), "utf8");
  const expansionRatio = Number((envelopeBytes / plaintextBytes).toFixed(3));

  console.log(
    JSON.stringify({
      metric: "aes-256-gcm-50-turn-transcript",
      plaintextBytes,
      envelopeBytes,
      expansionRatio,
      avgEncryptMs: Number(encryptMs.toFixed(3)),
      avgDecryptMs: Number(decryptMs.toFixed(3)),
    }),
  );

  // Sanity bound: sub-10ms per operation on modern Node.js
  assert.ok(encryptMs < 10);
  assert.ok(decryptMs < 10);
});
