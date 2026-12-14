import type { KeyObject } from "node:crypto";

export interface KeyProviderStatus {
  provider: string;
  configured: boolean;
  activeKid: string | null;
  keyCount: number;
  kids: string[];
}

export interface KeyProvider {
  readonly name: string;
  activeKid(): string;
  getEncryptionKey(kid?: string): KeyObject;
  getDecryptionKey(kid: string): KeyObject;
  hasKey(kid: string): boolean;
  listKids(): string[];
  status(): KeyProviderStatus;
}
