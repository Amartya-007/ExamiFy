# ExamiFy Cryptographic Architecture & Secret Lifecycle

## 1. Cryptographic Architecture

ExamiFy protects persisted confidential interview data using **server-side application-level authenticated encryption** in `lib/security/crypto/`.

- **Primitive**: AES-256-GCM via native `node:crypto` (`createCipheriv("aes-256-gcm", ...)` / `createDecipheriv("aes-256-gcm", ...)`), compliant with NIST SP 800-38D.
- **Key size**: 256 bits (32 bytes), stored as `KeyObject` instances via `createSecretKey`.
- **Nonce**: 96 bits (12 bytes) generated per encryption operation via `crypto.randomBytes(12)`.
  - The proposed rotation interval is 180 days or 2³⁰ encryptions per key, whichever comes first. This is an operational decision. No automatic counter or rotation is enforced.
- **Authentication tag**: 128 bits (16 bytes). Decryption fails closed (`CryptoAuthError`) if tag verification fails; plaintext is never returned prior to tag verification.
- **Versioned ciphertext envelope** (`CiphertextEnvelopeV1`):
  ```json
  {
    "v": 1,
    "alg": "A256GCM",
    "kid": "v1",
    "iv": "<12-byte base64url>",
    "tag": "<16-byte base64url>",
    "ct": "<base64url ciphertext>"
  }
  ```
- **Authenticated Additional Data (AAD)**: Canonical JSON tuple `[1, "examify", kid, entity, id, field, ownerId]` binding each ciphertext to its format version, namespace, key ID, logical entity, stable record ID, field name, and immutable owner ID. This prevents cross-record, cross-field, and cross-user ciphertext substitution.
- **Blind Indexes** (`lib/security/crypto/blind-index.ts`): Separately keyed HMAC-SHA256 (`EXAMIFY_BLIND_INDEX_KEYRING_JSON`) with domain separation and NFKC/lowercase normalization. Supports exact-match equality only (leaks equality/frequency; does not support substring, range, or ordering queries).

### Key Provider & Managed KMS Evolution

`EnvironmentKeyProvider` (`lib/security/crypto/providers/environment.ts`) implements `KeyProvider` using `EXAMIFY_DATA_ACTIVE_KID` and `EXAMIFY_DATA_KEYRING_JSON`. A future managed KMS provider (AWS KMS / GCP Cloud KMS / Azure Key Vault) will implement `KeyProvider` using envelope encryption:
1. Generate a per-record or cached Data Encryption Key (DEK) via KMS `GenerateDataKey`.
2. Wrap the DEK with a managed Key Encryption Key (KEK) and store the wrapped DEK metadata alongside the envelope.
3. Unwrap DEKs only for authorized server operations using workload identity and least-privilege IAM.
4. Never fall back silently from a failed KMS call to environment keys.

---

## 2. Threat Model (Cryptography vs Authorization & Operations)

| Threat Scenario | Mitigated by App Encryption? | Primary Control & Residual Risk |
| --- | --- | --- |
| Database dumps / backup exposure | **Yes** (for encrypted columns) | AES-256-GCM ciphertexts are unreadable without `EXAMIFY_DATA_KEYRING_JSON` stored outside the database. |
| Unauthorized direct Data API access | **Partially** (ciphertext unreadable) | Supabase RLS (`own_attempts`, `own_feedback`, AAL2 policy) + `service_role`-only RPCs. |
| Leaked Supabase credentials (`SUPABASE_SECRET_KEY`) | **Partially** | Attacker can read ciphertext & unencrypted operational columns, but cannot decrypt `transcript_enc`, `scratchpad_enc`, or `report_enc` without web encryption keys. |
| Compromised web application server | **No** | An attacker with code execution or memory/env access on the Next.js server can access `EXAMIFY_DATA_KEYRING_JSON`. |
| Compromised voice worker (`agent/`) | **Yes** (historical data) | Worker never receives `EXAMIFY_DATA_KEYRING_JSON` or `SUPABASE_SECRET_KEY`; it only sees the active session's transcript in memory. |
| Cross-user data access / IDOR | **Defense-in-depth** | Server authorization + RLS + AAD `ownerId` binding blocks cross-user decryption even if a query bug occurs. |
| Malicious or compromised staff accounts | **Partially** | Staff have no access to encrypted user transcripts/reports in `/admin`; RBAC + MFA + audit logs govern admin actions. |
| Ciphertext substitution (user/record/field) | **Yes** | Canonical AAD binds `entity`, `id`, `field`, `ownerId`, and `kid`. |
| Ciphertext tampering / bit-flipping | **Yes** | 128-bit GCM authentication tag + DB `CHECK` constraints reject tampered or malformed envelopes. |
| Nonce reuse | **Operational** | `randomBytes(12)` per write + 180-day / $2^{30}$-op rotation policy. |
| Encryption key leakage | **No** (historical exposure) | Rotating a compromised key protects *future* writes only; historical ciphertexts captured prior to rotation remain exposed. |
| Lost historical keys | **Operational** | Keyring retains all historical `kid`s; `crypto:restore-check` verifies historical decryption; key backups stored separately from DB backups. |
| Accidental plaintext logging | **Operational** | `lib/telemetry.ts` and `lib/security/encrypted-fields.ts` log only sanitized error codes, entity and field names, and release metadata. |
| Sensitive AI provider payloads | **No** (E2EE not claimed) | OpenAI/Gemini must process plaintext transcripts for real-time voice and grading; governed by provider DPAs/retention settings. |
| Exposed browser bundles / caches | **Yes** | Server-only boundary (`assertServerRuntime()`), `Cache-Control: private, no-store` on sensitive routes, no keys in `NEXT_PUBLIC_*`. |
| Replay of internal worker callbacks | **Operational** | `AGENT_CALLBACK_SECRET` constant-time SHA-256 bearer check + `worker_id` lease fencing + `ended_at` state guard. |
| Deployment / rollback incompatibilities | **Yes** | Two-phase key rotation (deploy readers with new `kid` before activating writes) + Stage A/B expand-compatibility DB schema. |
| Partially completed migrations / concurrent writes | **Yes** | `crypto:backfill` uses cursor pagination, service-only owner and revision checks in `crypto_backfill_replace`, and page checkpoints. |

---

## 3. Data Classification & Field Inventory

- **Encrypted (`Confidential`)**:
  - `public.attempts.transcript_enc` (`JSONB`): Voice/interview conversation turns.
  - `public.attempts.scratchpad_enc` (`JSONB`): Candidate private notes.
  - `public.feedback.report_enc` (`JSONB`): AI evaluation report, category comments, strengths, areas for improvement, and final assessment.
- **Unencrypted (`Internal` / `Restricted` operational fields)**:
  - Primary/foreign keys, `owner_id`, `role`, `status`, `plan`, `credits`, `payments.*` (amount, currency, status, `receipt_snapshot` protected by `payments_receipt_snapshot_immutable` trigger), `ai_credit_usage`, `ai_attempts`, `worker_id`, `last_activity_at`, `created_at`, `ended_at`.
  - `public.profiles` (`name`, `target_role`, `level`, `techstack`): Required for SQL `ILIKE` search and sorting in `admin_users` RPC; protected by RLS + AAL2 + server-side auth.
  - No Supabase Storage buckets or persisted audio/resume files exist in the repository; PDFs are generated on-demand in memory and streamed with `Cache-Control: private, no-store`.

---

## 4. Key Lifecycle, Rotation & Recovery Commands

- **Initialize local secrets**: `npm run secrets:init` (dry-run: `npm run secrets:init -- --dry-run`)
- **Validate config & worker isolation**: `npm run secrets:validate`
- **Audit tracked templates & `.gitignore`**: `npm run secrets:audit`
- **Check crypto readiness**: `npm run crypto:status`
- **Rotate keys (two-phase)**:
  1. `npm run crypto:rotate -- --stage=prepare --apply` (adds new `kid`, keeps old `activeKid`)
  2. Deploy all web instances so every reader can decrypt both `kid`s.
  3. `npm run crypto:rotate -- --stage=activate --kid=v2 --approve --apply`
  4. `npm run crypto:backfill -- --mode=reencrypt --apply`
  5. `npm run crypto:verify`
- **Backfill legacy plaintext**: `npm run crypto:backfill -- --mode=backfill --apply` (dry-run by default)
- **Isolated restore drill**: `npm run crypto:restore-check`


## Release gates · 14 December 2026

- Apply `20261213100000_encrypted_sensitive_fields.sql` and `20261214010000_encrypted_backfill_guard.sql` in order only after the recovery checks and target approval. The second adds service-only page and conditional replacement RPCs. The transient row revision belongs to the immediately preceding read. Conflicts stop the batch before checkpoint advancement. Resolve the conflict and restart from the last committed page.
- Old checkpoint files are incompatible. Start a fresh pass with a private checkpoint outside the repository. Keep its project origin, operation and active key unchanged. Dry runs still read confidential data. Use only an authorized target. No keys belong in URLs, logs, the browser or the worker.
- The protected readiness endpoint returns 503 if the active data keyring cannot be used. Validate known historical ciphertext separately. Voice and new grading reject work before credit or provider admission when encryption is unavailable.
- `npm run crypto:verify` requires database access. It traverses ordered attempts and feedback pages to exhaustion and reports verified fields, legacy fields, key counts and failures. Check for zero failures and investigate remaining legacy fields. A moving dataset is not a snapshot. Pause writers, drain old instances and retry the full scan before retiring any key. Preserve historical keys for backups and older releases. Restore an isolated image before the decision.
- Local rotation edits .env.local. It cannot update a hosted secret manager. Use distinct environment scopes. Maintenance rejects conflicting shell and file targets. Production apply operations require explicit target approval and both `--allow-production` and `--approve`. Retirement requires an on-disk project binding and rejects active, referenced or unverifiable keys. Never use a successful current database scan as proof that historical backups are safe to discard.
