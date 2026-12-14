export type CryptoErrorCode =
  | "INVALID_CONFIG"
  | "MISSING_KEY"
  | "INVALID_CIPHERTEXT"
  | "AUTHENTICATION_FAILED"
  | "UNSUPPORTED_VERSION"
  | "UNSUPPORTED_ALGORITHM"
  | "UNKNOWN_KEY_ID"
  | "AAD_MISMATCH"
  | "PROVIDER_UNAVAILABLE"
  | "INPUT_TOO_LARGE"
  | "INVALID_INPUT"
  | "BROWSER_FORBIDDEN";

export class CryptoError extends Error {
  readonly code: CryptoErrorCode;

  constructor(code: CryptoErrorCode, message: string) {
    super(message);
    this.name = "CryptoError";
    this.code = code;
  }
}

export class CryptoConfigError extends CryptoError {
  constructor(code: "INVALID_CONFIG" | "MISSING_KEY" | "BROWSER_FORBIDDEN", message: string) {
    super(code, message);
    this.name = "CryptoConfigError";
  }
}

export class CryptoFormatError extends CryptoError {
  constructor(
    code: "INVALID_CIPHERTEXT" | "UNSUPPORTED_VERSION" | "UNSUPPORTED_ALGORITHM",
    message: string,
  ) {
    super(code, message);
    this.name = "CryptoFormatError";
  }
}

export class CryptoAuthError extends CryptoError {
  constructor(
    code: "AUTHENTICATION_FAILED" | "UNKNOWN_KEY_ID" | "AAD_MISMATCH",
    message: string,
  ) {
    super(code, message);
    this.name = "CryptoAuthError";
  }
}

export class CryptoProviderError extends CryptoError {
  constructor(message: string) {
    super("PROVIDER_UNAVAILABLE", message);
    this.name = "CryptoProviderError";
  }
}

export class CryptoInputError extends CryptoError {
  constructor(code: "INPUT_TOO_LARGE" | "INVALID_INPUT", message: string) {
    super(code, message);
    this.name = "CryptoInputError";
  }
}

export function assertServerRuntime() {
  if (typeof window !== "undefined") {
    throw new CryptoConfigError(
      "BROWSER_FORBIDDEN",
      "Cryptographic key operations are forbidden in browser contexts.",
    );
  }
}
