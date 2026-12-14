export { buildAad, type AadContext } from "./aad";
export { computeBlindIndex, normalizeBlindIndexValue, type BlindIndexRecord } from "./blind-index";
export {
  AES_256_KEY_BYTES,
  CIPHERTEXT_ALGORITHM,
  CIPHERTEXT_VERSION,
  GCM_IV_BYTES,
  GCM_TAG_BYTES,
  isCiphertextEnvelopeShape,
  MAX_CIPHERTEXT_BYTES,
  MAX_PLAINTEXT_BYTES,
  parseCiphertextEnvelope,
  serializeCiphertextEnvelope,
  type CiphertextEnvelopeV1,
  type DecodedCiphertext,
} from "./ciphertext";
export {
  cryptoReadiness,
  getBlindIndexKeyring,
  getDataKeyProvider,
  isDataEncryptionConfigured,
  resetCryptoCacheForTests,
} from "./config";
export {
  decryptBytes,
  decryptJson,
  decryptString,
  encryptBytes,
  encryptJson,
  encryptString,
  needsRotation,
  reencryptEnvelope,
} from "./encryption";
export {
  CryptoAuthError,
  CryptoConfigError,
  CryptoError,
  CryptoFormatError,
  CryptoInputError,
  CryptoProviderError,
  type CryptoErrorCode,
} from "./errors";
export type { KeyProvider, KeyProviderStatus } from "./key-provider";
export { assertDistinctKeyPurposes, parseKeyringJson } from "./keyring";
export { EnvironmentKeyProvider } from "./providers/environment";
