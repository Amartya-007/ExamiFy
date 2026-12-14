import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import {
  computeBlindIndex,
  CryptoConfigError,
  EnvironmentKeyProvider,
  getBlindIndexKeyring,
  getDataKeyProvider,
  normalizeBlindIndexValue,
  parseKeyringJson,
  resetCryptoCacheForTests,
} from "../../lib/security/crypto";

test("keyring validation rejects missing, malformed, weak, duplicate, and reused keys", () => {
  const validKey = randomBytes(32).toString("base64");

  assert.throws(() => parseKeyringJson(undefined, "v1", "TEST"), CryptoConfigError);
  assert.throws(() => parseKeyringJson("{}", "v1", "TEST"), CryptoConfigError);
  assert.throws(() => parseKeyringJson("[]", "v1", "TEST"), CryptoConfigError);
  assert.throws(() => parseKeyringJson("{bad", "v1", "TEST"), CryptoConfigError);

  // Missing active key
  assert.throws(
    () => parseKeyringJson(JSON.stringify({ v1: validKey }), "v2", "TEST"),
    CryptoConfigError,
  );

  // Duplicate JSON keys
  assert.throws(
    () => parseKeyringJson(`{"v1":"${validKey}","v1":"${validKey}"}`, "v1", "TEST"),
    CryptoConfigError,
  );

  // Wrong key length (16 bytes)
  assert.throws(
    () =>
      parseKeyringJson(
        JSON.stringify({ v1: randomBytes(16).toString("base64") }),
        "v1",
        "TEST",
      ),
    CryptoConfigError,
  );

  // All-zero and repeated-byte keys
  assert.throws(
    () =>
      parseKeyringJson(JSON.stringify({ v1: Buffer.alloc(32, 0).toString("base64") }), "v1", "TEST"),
    CryptoConfigError,
  );
  assert.throws(
    () =>
      parseKeyringJson(
        JSON.stringify({ v1: Buffer.alloc(32, 0x41).toString("base64") }),
        "v1",
        "TEST",
      ),
    CryptoConfigError,
  );

  // Placeholder key
  assert.throws(
    () =>
      parseKeyringJson(
        JSON.stringify({ v1: Buffer.from("changeme-placeholder-32bytes-key").toString("base64") }),
        "v1",
        "TEST",
      ),
    CryptoConfigError,
  );

  // Reused key material across two kids
  assert.throws(
    () => parseKeyringJson(JSON.stringify({ v1: validKey, v2: validKey }), "v2", "TEST"),
    CryptoConfigError,
  );
});

test("rejects key material reuse between data encryption and blind index", () => {
  resetCryptoCacheForTests();
  const sharedKey = randomBytes(32).toString("base64");
  const env: Record<string, string | undefined> = {
    EXAMIFY_CRYPTO_PROVIDER: "env",
    EXAMIFY_DATA_ACTIVE_KID: "v1",
    EXAMIFY_DATA_KEYRING_JSON: JSON.stringify({ v1: sharedKey }),
    EXAMIFY_BLIND_INDEX_ACTIVE_KID: "b1",
    EXAMIFY_BLIND_INDEX_KEYRING_JSON: JSON.stringify({ b1: sharedKey }),
  };

  assert.throws(() => getDataKeyProvider(env), CryptoConfigError);
  assert.throws(() => getBlindIndexKeyring(env), CryptoConfigError);
  resetCryptoCacheForTests();
});

test("blind index normalizes values and separates domains", () => {
  const keyring = parseKeyringJson(
    JSON.stringify({ b1: randomBytes(32).toString("base64") }),
    "b1",
    "BLIND",
  );
  assert.equal(normalizeBlindIndexValue("  Alice@Example.COM ", "email"), "alice@example.com");

  const idx1 = computeBlindIndex("user", "email", "  Alice@Example.COM ", { mode: "email", keyring });
  const idx2 = computeBlindIndex("user", "email", "alice@example.com", { mode: "email", keyring });
  const idxOtherField = computeBlindIndex("profile", "name", "alice@example.com", {
    mode: "text",
    keyring,
  });

  assert.equal(idx1.digest, idx2.digest);
  assert.notEqual(idx1.digest, idxOtherField.digest);
  assert.equal(idx1.kid, "b1");
});

test("environment key provider rejects unsupported provider name", () => {
  assert.throws(
    () =>
      new EnvironmentKeyProvider({
        EXAMIFY_CRYPTO_PROVIDER: "fake-kms",
        EXAMIFY_DATA_ACTIVE_KID: "v1",
        EXAMIFY_DATA_KEYRING_JSON: JSON.stringify({ v1: randomBytes(32).toString("base64") }),
      }),
    CryptoConfigError,
  );
});
