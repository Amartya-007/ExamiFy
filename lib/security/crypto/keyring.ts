import { createHash, createSecretKey, type KeyObject } from "node:crypto";
import { AES_256_KEY_BYTES, KID_PATTERN } from "./ciphertext";
import { CryptoConfigError } from "./errors";

export type KeyringMap = ReadonlyMap<string, KeyObject>;

const WEAK_KEY_HEX_PREFIXES = new Set([
  "00".repeat(32),
  "ff".repeat(32),
]);

function assertStrongKeyMaterial(raw: Buffer, kid: string) {
  if (raw.length !== AES_256_KEY_BYTES) {
    throw new CryptoConfigError(
      "INVALID_CONFIG",
      `Key "${kid}" must decode to exactly ${AES_256_KEY_BYTES} bytes.`,
    );
  }
  const hex = raw.toString("hex");
  if (WEAK_KEY_HEX_PREFIXES.has(hex)) {
    throw new CryptoConfigError("INVALID_CONFIG", `Key "${kid}" uses unsafe constant bytes.`);
  }
  // Reject keys where every byte is identical (e.g. 0x41 * 32).
  if (raw.every((byte) => byte === raw[0])) {
    throw new CryptoConfigError("INVALID_CONFIG", `Key "${kid}" has insufficient entropy.`);
  }
  // Reject ASCII placeholder patterns embedded in decoded bytes.
  const text = raw.toString("utf8").toLowerCase();
  if (
    text.includes("changeme") ||
    text.includes("placeholder") ||
    text.includes("example") ||
    text.includes("test-secret")
  ) {
    throw new CryptoConfigError("INVALID_CONFIG", `Key "${kid}" appears to be a placeholder.`);
  }
}

function keyFingerprint(key: KeyObject): string {
  return createHash("sha256").update(key.export()).digest("hex");
}

function detectDuplicateJsonKeys(rawJson: string): void {
  const keyMatches = [...rawJson.matchAll(/"([^"\\]+)"\s*:/g)].map((m) => m[1]);
  const seen = new Set<string>();
  for (const k of keyMatches) {
    if (seen.has(k)) {
      throw new CryptoConfigError("INVALID_CONFIG", `Duplicate key identifier "${k}" in keyring.`);
    }
    seen.add(k);
  }
}

export function parseKeyringJson(
  rawJson: string | undefined,
  activeKid: string | undefined,
  label: string,
): { activeKid: string; keys: KeyringMap; fingerprints: ReadonlyMap<string, string> } {
  if (!rawJson || !rawJson.trim()) {
    throw new CryptoConfigError("MISSING_KEY", `Missing ${label} keyring configuration.`);
  }
  if (!activeKid || !KID_PATTERN.test(activeKid.trim())) {
    throw new CryptoConfigError("INVALID_CONFIG", `Invalid or missing active key ID for ${label}.`);
  }
  const normalizedActiveKid = activeKid.trim();

  detectDuplicateJsonKeys(rawJson);

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new CryptoConfigError("INVALID_CONFIG", `Malformed JSON in ${label} keyring.`);
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new CryptoConfigError("INVALID_CONFIG", `${label} keyring must be a JSON object.`);
  }

  const entries = Object.entries(parsed as Record<string, unknown>);
  if (entries.length === 0) {
    throw new CryptoConfigError("MISSING_KEY", `${label} keyring must contain at least one key.`);
  }

  const keys = new Map<string, KeyObject>();
  const fingerprints = new Map<string, string>();
  const seenFingerprints = new Set<string>();

  for (const [kid, encoded] of entries) {
    if (!KID_PATTERN.test(kid)) {
      throw new CryptoConfigError("INVALID_CONFIG", `Invalid key identifier "${kid}" in ${label}.`);
    }
    if (typeof encoded !== "string" || !encoded.trim()) {
      throw new CryptoConfigError("INVALID_CONFIG", `Invalid key material for "${kid}" in ${label}.`);
    }
    const trimmed = encoded.trim();
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) {
      throw new CryptoConfigError(
        "INVALID_CONFIG",
        `Key "${kid}" in ${label} must be valid base64.`,
      );
    }
    const raw = Buffer.from(trimmed, "base64");
    if (raw.toString("base64") !== trimmed) {
      throw new CryptoConfigError(
        "INVALID_CONFIG",
        `Key "${kid}" in ${label} has non-canonical base64 encoding.`,
      );
    }
    assertStrongKeyMaterial(raw, kid);

    const keyObj = createSecretKey(raw);
    const fp = keyFingerprint(keyObj);
    if (seenFingerprints.has(fp)) {
      throw new CryptoConfigError(
        "INVALID_CONFIG",
        `Key "${kid}" in ${label} reuses key material from another key ID.`,
      );
    }
    seenFingerprints.add(fp);
    keys.set(kid, keyObj);
    fingerprints.set(kid, fp);
  }

  if (!keys.has(normalizedActiveKid)) {
    throw new CryptoConfigError(
      "MISSING_KEY",
      `Active key ID "${normalizedActiveKid}" is not present in ${label} keyring.`,
    );
  }

  return { activeKid: normalizedActiveKid, keys, fingerprints };
}

export function assertDistinctKeyPurposes(
  dataFingerprints: ReadonlyMap<string, string>,
  blindIndexFingerprints: ReadonlyMap<string, string>,
): void {
  const dataSet = new Set(dataFingerprints.values());
  for (const [kid, fp] of blindIndexFingerprints.entries()) {
    if (dataSet.has(fp)) {
      throw new CryptoConfigError(
        "INVALID_CONFIG",
        `Blind index key "${kid}" reuses data encryption key material.`,
      );
    }
  }
}
