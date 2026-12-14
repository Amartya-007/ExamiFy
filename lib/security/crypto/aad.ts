import { CIPHERTEXT_VERSION } from "./ciphertext";
import { CryptoInputError } from "./errors";

export type AadContext = {
  entity: "attempt" | "feedback" | "profile" | "payment" | "test";
  id: string;
  field: string;
  ownerId: string | null;
  namespace?: string;
};

const VALID_FIELD = /^[a-z0-9_.-]{1,64}$/;
const VALID_ID = /^[a-zA-Z0-9_-]{1,128}$/;

export function buildAad(context: AadContext, kid: string): Buffer {
  if (!VALID_ID.test(context.id)) {
    throw new CryptoInputError("INVALID_INPUT", "Invalid AAD record identifier.");
  }
  if (!VALID_FIELD.test(context.field)) {
    throw new CryptoInputError("INVALID_INPUT", "Invalid AAD field identifier.");
  }
  if (context.ownerId !== null && !VALID_ID.test(context.ownerId)) {
    throw new CryptoInputError("INVALID_INPUT", "Invalid AAD owner identifier.");
  }

  // Canonical tuple serialization prevents delimiter ambiguity across fields.
  const canonical = JSON.stringify([
    CIPHERTEXT_VERSION,
    context.namespace ?? "examify",
    kid,
    context.entity,
    context.id,
    context.field,
    context.ownerId,
  ]);

  return Buffer.from(canonical, "utf8");
}
