import type { Turn } from "@/lib/interviews";
import { operations } from "@/lib/operations";
import {
  CryptoError,
  decryptJson,
  decryptString,
  encryptJson,
  encryptString,
  isCiphertextEnvelopeShape,
  type CiphertextEnvelopeV1,
} from "./crypto";

function logCryptoFailure(
  event:
    | "crypto.encrypt.failed"
    | "crypto.decrypt.failed"
    | "crypto.auth.failed"
    | "crypto.config.missing",
  entity: string,
  field: string,
  error: unknown,
) {
  const code = error instanceof CryptoError ? error.code : "UNKNOWN";
  console.error(
    JSON.stringify({
      timestamp: new Date().toISOString(),
      severity: "error",
      environment: operations.environment,
      service: "web",
      module: "crypto",
      event,
      entity,
      field,
      errorCode: code,
      version: operations.version,
      revision: operations.revision,
    }),
  );
}

export function encryptAttemptTranscript(
  attemptId: string,
  ownerId: string,
  turns: Turn[],
): CiphertextEnvelopeV1 {
  try {
    return encryptJson(turns, {
      entity: "attempt",
      id: attemptId,
      field: "transcript",
      ownerId,
    });
  } catch (error) {
    logCryptoFailure("crypto.encrypt.failed", "attempt", "transcript", error);
    throw error;
  }
}

export function decryptAttemptTranscript(
  attemptId: string,
  ownerId: string,
  encrypted: unknown,
  legacyPlaintext: unknown,
): Turn[] {
  if (encrypted !== null && encrypted !== undefined) {
    try {
      return decryptJson<Turn[]>(encrypted, {
        entity: "attempt",
        id: attemptId,
        field: "transcript",
        ownerId,
      });
    } catch (error) {
      logCryptoFailure("crypto.decrypt.failed", "attempt", "transcript", error);
      throw error;
    }
  }
  if (isCiphertextEnvelopeShape(legacyPlaintext)) {
    throw new CryptoError("INVALID_CIPHERTEXT", "Unexpected ciphertext in legacy transcript column.");
  }
  return Array.isArray(legacyPlaintext) ? (legacyPlaintext as Turn[]) : [];
}

export function encryptAttemptScratchpad(
  attemptId: string,
  ownerId: string,
  scratchpad: string,
): CiphertextEnvelopeV1 {
  try {
    return encryptString(scratchpad, {
      entity: "attempt",
      id: attemptId,
      field: "scratchpad",
      ownerId,
    });
  } catch (error) {
    logCryptoFailure("crypto.encrypt.failed", "attempt", "scratchpad", error);
    throw error;
  }
}

export function decryptAttemptScratchpad(
  attemptId: string,
  ownerId: string,
  encrypted: unknown,
  legacyPlaintext: unknown,
): string {
  if (encrypted !== null && encrypted !== undefined) {
    try {
      return decryptString(encrypted, {
        entity: "attempt",
        id: attemptId,
        field: "scratchpad",
        ownerId,
      });
    } catch (error) {
      logCryptoFailure("crypto.decrypt.failed", "attempt", "scratchpad", error);
      throw error;
    }
  }
  return typeof legacyPlaintext === "string" ? legacyPlaintext : "";
}

export function encryptFeedbackReport<T>(
  attemptId: string,
  ownerId: string,
  report: T,
): CiphertextEnvelopeV1 {
  try {
    return encryptJson(report, {
      entity: "feedback",
      id: attemptId,
      field: "report",
      ownerId,
    });
  } catch (error) {
    logCryptoFailure("crypto.encrypt.failed", "feedback", "report", error);
    throw error;
  }
}

export function decryptFeedbackReport<T = unknown>(
  attemptId: string,
  ownerId: string,
  encrypted: unknown,
  legacyPlaintext: unknown,
): T | null {
  if (encrypted !== null && encrypted !== undefined) {
    try {
      return decryptJson<T>(encrypted, {
        entity: "feedback",
        id: attemptId,
        field: "report",
        ownerId,
      });
    } catch (error) {
      logCryptoFailure("crypto.decrypt.failed", "feedback", "report", error);
      throw error;
    }
  }
  if (isCiphertextEnvelopeShape(legacyPlaintext)) {
    throw new CryptoError("INVALID_CIPHERTEXT", "Unexpected ciphertext in legacy report column.");
  }
  if (
    legacyPlaintext &&
    typeof legacyPlaintext === "object" &&
    Object.keys(legacyPlaintext as Record<string, unknown>).length > 0
  ) {
    return legacyPlaintext as T;
  }
  return null;
}
