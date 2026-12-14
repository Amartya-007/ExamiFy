---
name: examify-cryptography
description: Design, implement, rotate, or audit ExamiFy application-level encryption, AAD bindings, keyrings, secret lifecycle, and encrypted database fields.
---

# Examify cryptography

1. Use the centralized server-only service in `lib/security/crypto/` (`encryptJson`, `decryptJson`, `encryptString`, `decryptString`, `encryptBytes`, `decryptBytes`) and domain helpers in `lib/security/encrypted-fields.ts`. Never duplicate cryptographic primitives or call `node:crypto` directly for field encryption.
2. Use AES-256-GCM (`alg: "A256GCM"`, version `v: 1`), 32-byte keys (`EXAMIFY_DATA_KEYRING_JSON`), 12-byte random nonces via `randomBytes(12)`, 16-byte authentication tags, and canonical AAD (`entity`, `id`, `field`, `ownerId`). Authorize the actor and ownership before decrypting.
3. Keep `EXAMIFY_DATA_KEYRING_JSON` and `EXAMIFY_BLIND_INDEX_KEYRING_JSON` strictly on the Next.js web service. Never expose encryption keys to the browser (`NEXT_PUBLIC_*`) or the LiveKit voice worker (`agent/`). Use independent keys for data encryption and blind indexes.

Cross-check `docs/security/CRYPTOGRAPHY.md`, `lib/security/secret-inventory.ts`, and `supabase/migrations/20261213100000_encrypted_sensitive_fields.sql`.

## Verification

Run `node --import tsx --test tests/security/encryption.test.ts tests/security/keyring.test.ts tests/security/key-rotation.test.ts tests/security/encryption-integration.test.ts tests/security/secret-management.test.ts tests/security/performance.test.ts`, `npm run secrets:audit`, and `npm run crypto:restore-check`. For schema changes, run `tests/baseline.test.ts` and `tests/migration-consistency.test.ts`.

## Security and completion

Never use AES-ECB, fixed IVs, unauthenticated CBC, non-cryptographic PRNGs (Math.random), or encoding as encryption. Never fall back to plaintext on malformed ciphertext or authentication failure, never log plaintext transcripts/evaluations or key material, and never retire historical keys while encrypted rows still reference their `kid`. Production key activation, retirement, and destructive schema contraction require explicit owner approval.
