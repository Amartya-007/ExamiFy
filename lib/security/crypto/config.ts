import type { KeyObject } from "node:crypto";
import { assertServerRuntime, CryptoConfigError } from "./errors";
import type { KeyProvider, KeyProviderStatus } from "./key-provider";
import { assertDistinctKeyPurposes, parseKeyringJson } from "./keyring";
import { EnvironmentKeyProvider } from "./providers/environment";

type BlindIndexKeyring = {
  activeKid: string;
  keys: ReadonlyMap<string, KeyObject>;
  fingerprints: ReadonlyMap<string, string>;
};

let cachedDataProvider: { signature: string; provider: EnvironmentKeyProvider } | null = null;
let cachedBlindIndex: { signature: string; keyring: BlindIndexKeyring } | null = null;

function dataConfigSignature(env: Record<string, string | undefined>): string {
  return JSON.stringify([
    env.EXAMIFY_CRYPTO_PROVIDER ?? "env",
    env.EXAMIFY_DATA_ACTIVE_KID ?? "",
    env.EXAMIFY_DATA_KEYRING_JSON ?? "",
    env.EXAMIFY_BLIND_INDEX_ACTIVE_KID ?? "",
    env.EXAMIFY_BLIND_INDEX_KEYRING_JSON ?? "",
  ]);
}

function blindIndexSignature(env: Record<string, string | undefined>): string {
  return JSON.stringify([
    env.EXAMIFY_BLIND_INDEX_ACTIVE_KID ?? "",
    env.EXAMIFY_BLIND_INDEX_KEYRING_JSON ?? "",
    env.EXAMIFY_DATA_ACTIVE_KID ?? "",
    env.EXAMIFY_DATA_KEYRING_JSON ?? "",
  ]);
}

export function getDataKeyProvider(
  env: Record<string, string | undefined> = process.env,
): KeyProvider {
  assertServerRuntime();
  const signature = dataConfigSignature(env);
  if (cachedDataProvider && cachedDataProvider.signature === signature) {
    return cachedDataProvider.provider;
  }

  const provider = new EnvironmentKeyProvider(env);

  // If blind index keys are also configured, enforce strict key separation.
  if (env.EXAMIFY_BLIND_INDEX_KEYRING_JSON?.trim()) {
    const blind = parseKeyringJson(
      env.EXAMIFY_BLIND_INDEX_KEYRING_JSON,
      env.EXAMIFY_BLIND_INDEX_ACTIVE_KID,
      "EXAMIFY_BLIND_INDEX",
    );
    assertDistinctKeyPurposes(provider.fingerprints, blind.fingerprints);
  }

  cachedDataProvider = { signature, provider };
  return provider;
}

export function getBlindIndexKeyring(
  env: Record<string, string | undefined> = process.env,
): BlindIndexKeyring {
  assertServerRuntime();
  const signature = blindIndexSignature(env);
  if (cachedBlindIndex && cachedBlindIndex.signature === signature) {
    return cachedBlindIndex.keyring;
  }

  const blind = parseKeyringJson(
    env.EXAMIFY_BLIND_INDEX_KEYRING_JSON,
    env.EXAMIFY_BLIND_INDEX_ACTIVE_KID,
    "EXAMIFY_BLIND_INDEX",
  );

  if (env.EXAMIFY_DATA_KEYRING_JSON?.trim()) {
    const data = parseKeyringJson(
      env.EXAMIFY_DATA_KEYRING_JSON,
      env.EXAMIFY_DATA_ACTIVE_KID,
      "EXAMIFY_DATA",
    );
    assertDistinctKeyPurposes(data.fingerprints, blind.fingerprints);
  }

  cachedBlindIndex = { signature, keyring: blind };
  return blind;
}

export function isDataEncryptionConfigured(
  env: Record<string, string | undefined> = process.env,
): boolean {
  try {
    getDataKeyProvider(env);
    return true;
  } catch (error) {
    if (error instanceof CryptoConfigError && error.code === "MISSING_KEY") {
      return false;
    }
    throw error;
  }
}

export function cryptoReadiness(env: Record<string, string | undefined> = process.env): {
  data: KeyProviderStatus & { errorCode?: string };
  blindIndex: { configured: boolean; activeKid: string | null; keyCount: number; errorCode?: string };
} {
  let data: KeyProviderStatus & { errorCode?: string };
  try {
    data = getDataKeyProvider(env).status();
  } catch (error) {
    const code = error instanceof CryptoConfigError ? error.code : "INVALID_CONFIG";
    data = {
      provider: (env.EXAMIFY_CRYPTO_PROVIDER ?? "env").trim() || "env",
      configured: false,
      activeKid: null,
      keyCount: 0,
      kids: [],
      errorCode: code,
    };
  }

  let blindIndex: {
    configured: boolean;
    activeKid: string | null;
    keyCount: number;
    errorCode?: string;
  };
  try {
    const keyring = getBlindIndexKeyring(env);
    blindIndex = {
      configured: true,
      activeKid: keyring.activeKid,
      keyCount: keyring.keys.size,
    };
  } catch (error) {
    const code = error instanceof CryptoConfigError ? error.code : "INVALID_CONFIG";
    blindIndex = {
      configured: false,
      activeKid: null,
      keyCount: 0,
      errorCode: code,
    };
  }

  return { data, blindIndex };
}

export function resetCryptoCacheForTests() {
  cachedDataProvider = null;
  cachedBlindIndex = null;
}
