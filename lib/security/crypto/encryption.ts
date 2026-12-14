import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { buildAad, type AadContext } from "./aad";
import {
  GCM_IV_BYTES,
  GCM_TAG_BYTES,
  MAX_PLAINTEXT_BYTES,
  parseCiphertextEnvelope,
  serializeCiphertextEnvelope,
  type CiphertextEnvelopeV1,
} from "./ciphertext";
import { getDataKeyProvider } from "./config";
import { assertServerRuntime, CryptoAuthError, CryptoInputError } from "./errors";
import type { KeyProvider } from "./key-provider";

function assertBoundedPlaintext(bytes: Uint8Array) {
  if (bytes.byteLength > MAX_PLAINTEXT_BYTES) {
    throw new CryptoInputError("INPUT_TOO_LARGE", "Plaintext exceeds maximum allowed size.");
  }
}

export function encryptBytes(
  plaintext: Uint8Array,
  context: AadContext,
  provider: KeyProvider = getDataKeyProvider(),
): CiphertextEnvelopeV1 {
  assertServerRuntime();
  if (!(plaintext instanceof Uint8Array)) {
    throw new CryptoInputError("INVALID_INPUT", "Plaintext must be a Uint8Array.");
  }
  assertBoundedPlaintext(plaintext);

  const kid = provider.activeKid();
  const key = provider.getEncryptionKey(kid);
  const iv = randomBytes(GCM_IV_BYTES);
  const aad = buildAad(context, kid);

  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: GCM_TAG_BYTES });
  cipher.setAAD(aad);
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();

  return serializeCiphertextEnvelope(kid, iv, tag, ct);
}

export function decryptBytes(
  envelope: unknown,
  context: AadContext,
  provider: KeyProvider = getDataKeyProvider(),
): Buffer {
  assertServerRuntime();
  const parsed = parseCiphertextEnvelope(envelope);
  const key = provider.getDecryptionKey(parsed.kid);
  const aad = buildAad(context, parsed.kid);

  try {
    const decipher = createDecipheriv("aes-256-gcm", key, parsed.iv, {
      authTagLength: GCM_TAG_BYTES,
    });
    decipher.setAAD(aad);
    decipher.setAuthTag(parsed.tag);
    return Buffer.concat([decipher.update(parsed.ct), decipher.final()]);
  } catch {
    throw new CryptoAuthError("AUTHENTICATION_FAILED", "Ciphertext authentication failed.");
  }
}

export function encryptString(
  plaintext: string,
  context: AadContext,
  provider: KeyProvider = getDataKeyProvider(),
): CiphertextEnvelopeV1 {
  if (typeof plaintext !== "string") {
    throw new CryptoInputError("INVALID_INPUT", "Plaintext must be a string.");
  }
  return encryptBytes(Buffer.from(plaintext, "utf8"), context, provider);
}

export function decryptString(
  envelope: unknown,
  context: AadContext,
  provider: KeyProvider = getDataKeyProvider(),
): string {
  return decryptBytes(envelope, context, provider).toString("utf8");
}

export function encryptJson<T>(
  value: T,
  context: AadContext,
  provider: KeyProvider = getDataKeyProvider(),
): CiphertextEnvelopeV1 {
  if (value === undefined) {
    throw new CryptoInputError("INVALID_INPUT", "Cannot encrypt undefined JSON value.");
  }
  const json = JSON.stringify(value);
  return encryptString(json, context, provider);
}

export function decryptJson<T = unknown>(
  envelope: unknown,
  context: AadContext,
  provider: KeyProvider = getDataKeyProvider(),
): T {
  const json = decryptString(envelope, context, provider);
  try {
    return JSON.parse(json) as T;
  } catch {
    throw new CryptoAuthError("AUTHENTICATION_FAILED", "Decrypted payload is not valid JSON.");
  }
}

export function needsRotation(
  envelope: unknown,
  provider: KeyProvider = getDataKeyProvider(),
): boolean {
  const parsed = parseCiphertextEnvelope(envelope);
  return parsed.kid !== provider.activeKid();
}

export function reencryptEnvelope(
  envelope: unknown,
  context: AadContext,
  provider: KeyProvider = getDataKeyProvider(),
): CiphertextEnvelopeV1 {
  const plaintext = decryptBytes(envelope, context, provider);
  return encryptBytes(plaintext, context, provider);
}
