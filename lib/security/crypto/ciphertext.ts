import { CryptoFormatError } from "./errors";

export const CIPHERTEXT_VERSION = 1 as const;
export const CIPHERTEXT_ALGORITHM = "A256GCM" as const;
export const AES_256_KEY_BYTES = 32;
export const GCM_IV_BYTES = 12;
export const GCM_TAG_BYTES = 16;
export const MAX_PLAINTEXT_BYTES = 8 * 1024 * 1024; // 8 MiB
export const MAX_CIPHERTEXT_BYTES = 12 * 1024 * 1024; // 12 MiB
export const KID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export interface CiphertextEnvelopeV1 {
  v: 1;
  alg: "A256GCM";
  kid: string;
  iv: string;
  tag: string;
  ct: string;
}

export type DecodedCiphertext = {
  v: 1;
  alg: "A256GCM";
  kid: string;
  iv: Buffer;
  tag: Buffer;
  ct: Buffer;
};

const ENVELOPE_KEYS = new Set(["v", "alg", "kid", "iv", "tag", "ct"]);

function decodeStrictBase64Url(value: unknown, field: string, maxBytes: number): Buffer {
  if (typeof value !== "string" || value.length === 0) {
    throw new CryptoFormatError("INVALID_CIPHERTEXT", `Invalid ciphertext ${field}.`);
  }
  // Reject non-base64url characters before decoding.
  if (!/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new CryptoFormatError("INVALID_CIPHERTEXT", `Invalid ciphertext ${field} encoding.`);
  }
  const estimatedBytes = Math.floor((value.length * 3) / 4);
  if (estimatedBytes > maxBytes) {
    throw new CryptoFormatError("INVALID_CIPHERTEXT", `Ciphertext ${field} exceeds size limit.`);
  }
  const buf = Buffer.from(value, "base64url");
  if (buf.length > maxBytes || buf.toString("base64url") !== value) {
    throw new CryptoFormatError("INVALID_CIPHERTEXT", `Non-canonical ciphertext ${field}.`);
  }
  return buf;
}

export function isCiphertextEnvelopeShape(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  return "v" in obj && "alg" in obj && "kid" in obj && "iv" in obj && "tag" in obj && "ct" in obj;
}

export function parseCiphertextEnvelope(input: unknown): DecodedCiphertext {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new CryptoFormatError("INVALID_CIPHERTEXT", "Ciphertext must be a structured envelope.");
  }

  const record = input as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== ENVELOPE_KEYS.size || keys.some((k) => !ENVELOPE_KEYS.has(k))) {
    throw new CryptoFormatError("INVALID_CIPHERTEXT", "Ciphertext envelope has unexpected fields.");
  }

  if (record.v !== CIPHERTEXT_VERSION) {
    throw new CryptoFormatError("UNSUPPORTED_VERSION", "Unsupported ciphertext version.");
  }

  if (record.alg !== CIPHERTEXT_ALGORITHM) {
    throw new CryptoFormatError("UNSUPPORTED_ALGORITHM", "Unsupported ciphertext algorithm.");
  }

  if (typeof record.kid !== "string" || !KID_PATTERN.test(record.kid)) {
    throw new CryptoFormatError("INVALID_CIPHERTEXT", "Invalid ciphertext key identifier.");
  }

  const iv = decodeStrictBase64Url(record.iv, "iv", GCM_IV_BYTES);
  if (iv.length !== GCM_IV_BYTES) {
    throw new CryptoFormatError("INVALID_CIPHERTEXT", "Invalid ciphertext nonce length.");
  }

  const tag = decodeStrictBase64Url(record.tag, "tag", GCM_TAG_BYTES);
  if (tag.length !== GCM_TAG_BYTES) {
    throw new CryptoFormatError("INVALID_CIPHERTEXT", "Invalid ciphertext tag length.");
  }

  // Empty plaintext encrypts to a 0-byte ciphertext in AES-GCM, which encodes to "".
  if (typeof record.ct !== "string") {
    throw new CryptoFormatError("INVALID_CIPHERTEXT", "Invalid ciphertext payload.");
  }
  const ct =
    record.ct === ""
      ? Buffer.alloc(0)
      : decodeStrictBase64Url(record.ct, "ct", MAX_CIPHERTEXT_BYTES);

  return {
    v: CIPHERTEXT_VERSION,
    alg: CIPHERTEXT_ALGORITHM,
    kid: record.kid,
    iv,
    tag,
    ct,
  };
}

export function serializeCiphertextEnvelope(
  kid: string,
  iv: Buffer,
  tag: Buffer,
  ct: Buffer,
): CiphertextEnvelopeV1 {
  return {
    v: CIPHERTEXT_VERSION,
    alg: CIPHERTEXT_ALGORITHM,
    kid,
    iv: iv.toString("base64url"),
    tag: tag.toString("base64url"),
    ct: ct.toString("base64url"),
  };
}
