import assert from "node:assert/strict";
import { createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import {
  CryptoAuthError,
  CryptoFormatError,
  CryptoInputError,
  decryptBytes,
  decryptJson,
  decryptString,
  encryptBytes,
  encryptJson,
  encryptString,
  EnvironmentKeyProvider,
  MAX_PLAINTEXT_BYTES,
  parseCiphertextEnvelope,
} from "../../lib/security/crypto";

function makeProvider(kid = "v1") {
  return new EnvironmentKeyProvider({
    EXAMIFY_CRYPTO_PROVIDER: "env",
    EXAMIFY_DATA_ACTIVE_KID: kid,
    EXAMIFY_DATA_KEYRING_JSON: JSON.stringify({
      [kid]: randomBytes(32).toString("base64"),
    }),
  });
}

test("NIST SP 800-38D / Node AES-256-GCM known-answer vector", () => {
  // NIST CAVP AES-256-GCM test vector (96-bit IV, 128-bit tag, with AAD)
  const key = Buffer.from(
    "feffe9928665731c6d6a8f9467308308feffe9928665731c6d6a8f9467308308",
    "hex",
  );
  const iv = Buffer.from("cafebabefacedbaddecaf888", "hex");
  const pt = Buffer.from(
    "d9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a721c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b39",
    "hex",
  );
  const aad = Buffer.from("feedfacedeadbeeffeedfacedeadbeefabaddad2", "hex");
  const expectedCt = Buffer.from(
    "522dc1f099567d07f47f37a32a84427d643a8cdcbfe5c0c97598a2bd2555d1aa8cb08e48590dbb3da7b08b1056828838c5f61e6393ba7a0abcc9f662",
    "hex",
  );
  const expectedTag = Buffer.from("76fc6ece0f4e1768cddf8853bb2d551b", "hex");

  const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  decipher.setAAD(aad);
  decipher.setAuthTag(expectedTag);
  const actualPt = Buffer.concat([decipher.update(expectedCt), decipher.final()]);
  assert.deepEqual(actualPt, pt);
});

test("string, JSON, binary, Unicode, empty, and null round-trips", () => {
  const provider = makeProvider();
  const ctx = {
    entity: "attempt" as const,
    id: randomUUID(),
    field: "transcript",
    ownerId: randomUUID(),
  };

  // Unicode string
  const unicode = "Candidate: 🚀 αβγ 日本語 café";
  const encStr = encryptString(unicode, ctx, provider);
  assert.equal(decryptString(encStr, ctx, provider), unicode);

  // Empty string
  const encEmpty = encryptString("", ctx, provider);
  assert.equal(decryptString(encEmpty, ctx, provider), "");

  // JSON object & array & null
  const jsonVal = { a: 1, nested: [true, null, "text"], empty: {} };
  const encJson = encryptJson(jsonVal, ctx, provider);
  assert.deepEqual(decryptJson(encJson, ctx, provider), jsonVal);
  assert.equal(decryptJson(encryptJson(null, ctx, provider), ctx, provider), null);

  // Binary
  const bytes = randomBytes(256);
  const encBytes = encryptBytes(bytes, ctx, provider);
  assert.deepEqual(decryptBytes(encBytes, ctx, provider), bytes);
});

test("encryption is nondeterministic with unique 12-byte IVs", () => {
  const provider = makeProvider();
  const ctx = { entity: "attempt" as const, id: randomUUID(), field: "scratchpad", ownerId: randomUUID() };
  const a = encryptString("same plaintext", ctx, provider);
  const b = encryptString("same plaintext", ctx, provider);
  assert.notEqual(a.iv, b.iv);
  assert.notEqual(a.ct, b.ct);
  assert.equal(Buffer.from(a.iv, "base64url").length, 12);
  assert.equal(Buffer.from(a.tag, "base64url").length, 16);
});

test("rejects tampered IV, ciphertext, tag, metadata, and wrong keys", () => {
  const p1 = makeProvider("v1");
  const p2 = makeProvider("v1");
  const ctx = { entity: "feedback" as const, id: randomUUID(), field: "report", ownerId: randomUUID() };
  const env = encryptJson({ totalScore: 88 }, ctx, p1);

  // Wrong key
  assert.throws(() => decryptJson(env, ctx, p2), CryptoAuthError);

  // Tampered tag
  const badTag = Buffer.from(env.tag, "base64url");
  badTag[0] ^= 0xff;
  assert.throws(() => decryptJson({ ...env, tag: badTag.toString("base64url") }, ctx, p1), CryptoAuthError);

  // Tampered IV
  const badIv = Buffer.from(env.iv, "base64url");
  badIv[0] ^= 0xff;
  assert.throws(() => decryptJson({ ...env, iv: badIv.toString("base64url") }, ctx, p1), CryptoAuthError);

  // Tampered ciphertext
  const badCt = Buffer.from(env.ct, "base64url");
  badCt[0] ^= 0xff;
  assert.throws(() => decryptJson({ ...env, ct: badCt.toString("base64url") }, ctx, p1), CryptoAuthError);

  // Unknown key ID
  assert.throws(() => decryptJson({ ...env, kid: "v99" }, ctx, p1), CryptoAuthError);

  // Unsupported version & algorithm
  assert.throws(() => parseCiphertextEnvelope({ ...env, v: 2 }), CryptoFormatError);
  assert.throws(() => parseCiphertextEnvelope({ ...env, alg: "A128GCM" }), CryptoFormatError);

  // Malformed shapes
  assert.throws(() => parseCiphertextEnvelope("plaintext"), CryptoFormatError);
  assert.throws(() => parseCiphertextEnvelope({ ...env, extra: 1 }), CryptoFormatError);
});

test("AAD prevents cross-record, cross-field, and cross-user ciphertext substitution", () => {
  const provider = makeProvider();
  const ownerA = randomUUID();
  const ownerB = randomUUID();
  const attempt1 = randomUUID();
  const attempt2 = randomUUID();

  const ctx = { entity: "attempt" as const, id: attempt1, field: "transcript", ownerId: ownerA };
  const env = encryptString("secret answer", ctx, provider);

  // Cross-user substitution
  assert.throws(
    () => decryptString(env, { ...ctx, ownerId: ownerB }, provider),
    CryptoAuthError,
  );
  // Cross-record substitution
  assert.throws(
    () => decryptString(env, { ...ctx, id: attempt2 }, provider),
    CryptoAuthError,
  );
  // Cross-field substitution
  assert.throws(
    () => decryptString(env, { ...ctx, field: "scratchpad" }, provider),
    CryptoAuthError,
  );
  // Cross-entity substitution
  assert.throws(
    () => decryptString(env, { ...ctx, entity: "feedback" }, provider),
    CryptoAuthError,
  );
});

test("rejects oversized plaintext inputs", () => {
  const provider = makeProvider();
  const ctx = { entity: "test" as const, id: "id-1", field: "data", ownerId: null };
  const oversized = Buffer.alloc(MAX_PLAINTEXT_BYTES + 1, 0x61);
  assert.throws(() => encryptBytes(oversized, ctx, provider), CryptoInputError);
});
