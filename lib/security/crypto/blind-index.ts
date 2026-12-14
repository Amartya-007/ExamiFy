import { createHmac, type KeyObject } from "node:crypto";
import { getBlindIndexKeyring } from "./config";
import { assertServerRuntime, CryptoInputError } from "./errors";

export type BlindIndexRecord = {
  v: 1;
  kid: string;
  digest: string;
};

export function normalizeBlindIndexValue(value: string, mode: "email" | "text" = "text"): string {
  const normalized = value.normalize("NFKC").trim();
  return mode === "email" ? normalized.toLowerCase() : normalized.toLowerCase();
}

export function computeBlindIndex(
  entity: string,
  field: string,
  value: string,
  options: {
    mode?: "email" | "text";
    kid?: string;
    keyring?: { activeKid: string; keys: ReadonlyMap<string, KeyObject> };
  } = {},
): BlindIndexRecord {
  assertServerRuntime();
  if (typeof value !== "string") {
    throw new CryptoInputError("INVALID_INPUT", "Blind index input must be a string.");
  }
  const keyring = options.keyring ?? getBlindIndexKeyring();
  const kid = options.kid ?? keyring.activeKid;
  const key = keyring.keys.get(kid);
  if (!key) {
    throw new CryptoInputError("INVALID_INPUT", `Unknown blind index key "${kid}".`);
  }

  const normalized = normalizeBlindIndexValue(value, options.mode ?? "text");
  const domainInput = JSON.stringify([1, "examify-blind-index", kid, entity, field, normalized]);
  const digest = createHmac("sha256", key).update(domainInput, "utf8").digest("base64url");

  return { v: 1, kid, digest };
}
