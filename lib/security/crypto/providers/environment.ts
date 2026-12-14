import type { KeyObject } from "node:crypto";
import { CryptoAuthError, CryptoConfigError } from "../errors";
import type { KeyProvider, KeyProviderStatus } from "../key-provider";
import { parseKeyringJson } from "../keyring";

export class EnvironmentKeyProvider implements KeyProvider {
  readonly name = "env";
  private readonly currentActiveKid: string;
  private readonly keys: ReadonlyMap<string, KeyObject>;
  readonly fingerprints: ReadonlyMap<string, string>;

  constructor(env: Record<string, string | undefined> = process.env) {
    const provider = (env.EXAMIFY_CRYPTO_PROVIDER ?? "env").trim();
    if (provider !== "env") {
      throw new CryptoConfigError(
        "INVALID_CONFIG",
        `Unsupported EXAMIFY_CRYPTO_PROVIDER "${provider}".`,
      );
    }
    const parsed = parseKeyringJson(
      env.EXAMIFY_DATA_KEYRING_JSON,
      env.EXAMIFY_DATA_ACTIVE_KID,
      "EXAMIFY_DATA",
    );
    this.currentActiveKid = parsed.activeKid;
    this.keys = parsed.keys;
    this.fingerprints = parsed.fingerprints;
  }

  activeKid(): string {
    return this.currentActiveKid;
  }

  getEncryptionKey(kid?: string): KeyObject {
    const target = kid ?? this.currentActiveKid;
    const key = this.keys.get(target);
    if (!key) {
      throw new CryptoConfigError("MISSING_KEY", `Missing encryption key "${target}".`);
    }
    return key;
  }

  getDecryptionKey(kid: string): KeyObject {
    const key = this.keys.get(kid);
    if (!key) {
      throw new CryptoAuthError("UNKNOWN_KEY_ID", `Unknown decryption key "${kid}".`);
    }
    return key;
  }

  hasKey(kid: string): boolean {
    return this.keys.has(kid);
  }

  listKids(): string[] {
    return [...this.keys.keys()];
  }

  status(): KeyProviderStatus {
    return {
      provider: this.name,
      configured: true,
      activeKid: this.currentActiveKid,
      keyCount: this.keys.size,
      kids: this.listKids(),
    };
  }
}
