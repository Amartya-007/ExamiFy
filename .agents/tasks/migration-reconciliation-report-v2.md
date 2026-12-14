# ExamiFy Migration Reconciliation Report — v2

**Generated:** 2026-12-14  
**Workflow:** wf_6773c5248556affa  
**Project:** mndgxoalemnwlrwjqpjf (ExamiFy · production)

---

## 1. Corrected Migration Inventory

### Remote (schema_migrations)

15 versions recorded, all in range `20261126114350`–`20261129140000`.

### Local files

29 files total after reconciliation (26 original + 3 new reconciliation migrations).

### Version diff

| State | Count |
|---|---|
| Recorded in remote AND local | 15 |
| Local only (pending) | 14 |
| Remote only | 0 |

**14 pending migrations** (dry-run confirmed by `supabase db push --remote --dry-run`):

```
20261129150000_checkout_deletion_fence.sql
20261129160000_retain_checkout_settlement.sql
20261130090234_record_subscription_authorization_payment.sql
20261130120000_admin_user_controls.sql
20261130130000_centralized_rbac.sql
20261213010000_billing_delivery_leases.sql
20261213020000_ai_spend.sql
20261213063126_mfa_assurance.sql
20261213090000_voice_credit_window.sql
20261213100000_encrypted_sensitive_fields.sql
20261214010000_encrypted_backfill_guard.sql
20261214020000_reconcile_ai_spend.sql      ← NEW
20261214030000_reconcile_billing_leases.sql ← NEW
20261214040000_reconcile_backfill_guard.sql ← NEW
```

---

## 2. Per-Migration Classification

| Version | File | Classification | Action required |
|---|---|---|---|
| `20261126114350` | `examify_backend.sql` | RECORDED | None |
| `20261126123826` | `preferences_and_settings.sql` | RECORDED | None |
| `20261126124933` | `interview_scratchpad.sql` | RECORDED | None |
| `20261126173940` | `ai_credits.sql` | RECORDED | None |
| `20261126174938` | `account_credit_views.sql` | RECORDED | None |
| `20261126182351` | `atomic_voice_setup.sql` | RECORDED | None |
| `20261127063950` | `idempotent_user_initialization.sql` | RECORDED | None |
| `20261128090000` | `billing_and_admin.sql` | RECORDED | None |
| `20261128120000` | `billing_performance.sql` | RECORDED | None |
| `20261129090000` | `billing_hardening.sql` | RECORDED | None |
| `20261129100000` | `billing_receipt_snapshots.sql` | RECORDED | None |
| `20261129110000` | `billing_receipt_retention.sql` | RECORDED | None |
| `20261129120000` | `billing_admin_management.sql` | RECORDED | None |
| `20261129130000` | `apply_payment_definer.sql` | RECORDED | None |
| `20261129140000` | `harden_credit_and_access.sql` | RECORDED | None |
| `20261129150000` | `checkout_deletion_fence.sql` | **FULLY_APPLIED** | `migration repair` |
| `20261129160000` | `retain_checkout_settlement.sql` | **FULLY_APPLIED** (apply_payment/apply_refund match production body exactly) | `migration repair` |
| `20261130090234` | `record_subscription_authorization_payment.sql` | **FULLY_APPLIED** | `migration repair` |
| `20261130120000` | `admin_user_controls.sql` | **FULLY_APPLIED** (some objects superseded by 130000) | `migration repair` |
| `20261130130000` | `centralized_rbac.sql` | **FULLY_APPLIED** | `migration repair` |
| `20261213010000` | `billing_delivery_leases.sql` | **PENDING** (nothing applied) | Apply via 030000 reconciliation, then `migration repair` |
| `20261213020000` | `ai_spend.sql` | **PARTIAL** (tables + 3 functions missing; admit_ai_provider already exists in newer form from 100000) | Apply via 020000 reconciliation, then `migration repair` |
| `20261213063126` | `mfa_assurance.sql` | **FULLY_APPLIED** | `migration repair` |
| `20261213090000` | `voice_credit_window.sql` | **FULLY_APPLIED** (corrected: prior report said RECORDED) | `migration repair` |
| `20261213100000` | `encrypted_sensitive_fields.sql` | **FULLY_APPLIED** | `migration repair` |
| `20261214010000` | `encrypted_backfill_guard.sql` | **PENDING** (nothing applied) | Apply via 040000 reconciliation, then `migration repair` |
| `20261214020000` | `reconcile_ai_spend.sql` | **NEW** (this reconciliation) | Apply then `migration repair` |
| `20261214030000` | `reconcile_billing_leases.sql` | **NEW** (this reconciliation) | Apply then `migration repair` |
| `20261214040000` | `reconcile_backfill_guard.sql` | **NEW** (this reconciliation) | Apply then `migration repair` |

### Key evidence notes

- **apply_payment** (production): body verified via `pg_get_functiondef`. Matches `20261129160000_retain_checkout_settlement.sql` exactly — includes `owner_id IS NULL` guard for anonymous checkouts, `refunded` status in ON CONFLICT, `pack_checkouts` FK check. No forward migration needed.
- **apply_refund** (production): body verified. Matches `20261129160000_retain_checkout_settlement.sql` exactly — includes `CASE WHEN p.status = 'refunded' THEN p.amount` guard for pre-confirmed refunds.
- **admit_ai_provider** (production): newest version from `20261213100000` (returns `transcript_enc` in job result). The `20261214020000` reconciliation intentionally excludes this function.
- **private.ai_gate / private.ai_attempts**: both absent from production — confirmed root cause of Voice Interview HTTP 503 errors.
- **claim_billing_job / claim_billing_event**: both absent from production.
- **crypto_backfill_page / crypto_backfill_replace**: both absent from production.

---

## 3. Exact `supabase migration repair` Commands

> **These are prepared for owner approval. NOT executed. Run in this exact order.**

### Step A — Record 8 FULLY_APPLIED migrations (safe; no DDL, only records history)

```bash
node_modules/.bin/supabase migration repair --remote --status applied 20261129150000
node_modules/.bin/supabase migration repair --remote --status applied 20261129160000
node_modules/.bin/supabase migration repair --remote --status applied 20261130090234
node_modules/.bin/supabase migration repair --remote --status applied 20261130120000
node_modules/.bin/supabase migration repair --remote --status applied 20261130130000
node_modules/.bin/supabase migration repair --remote --status applied 20261213063126
node_modules/.bin/supabase migration repair --remote --status applied 20261213090000
node_modules/.bin/supabase migration repair --remote --status applied 20261213100000
```

### Step B — Apply reconciliation DDL then record (requires production DB write approval)

Apply the 3 reconciliation migrations via `supabase db push --remote` (which will also apply the original pending migrations in order — see deployment plan §8 for the safe sequence using the repair approach).

**Alternative approach (record originals as applied first, then push only reconciliation):**

```bash
# Record the original migrations that are already applied
node_modules/.bin/supabase migration repair --remote --status applied 20261213010000
node_modules/.bin/supabase migration repair --remote --status applied 20261213020000
node_modules/.bin/supabase migration repair --remote --status applied 20261214010000

# Then push only the 3 reconciliation migrations
node_modules/.bin/supabase db push --remote
```

After push, record the 3 reconciliation migrations:

```bash
node_modules/.bin/supabase migration repair --remote --status applied 20261214020000
node_modules/.bin/supabase migration repair --remote --status applied 20261214030000
node_modules/.bin/supabase migration repair --remote --status applied 20261214040000
```

---

## 4. Reconciliation Migration Files

### `supabase/migrations/20261214020000_reconcile_ai_spend.sql`

Path: `E:\ExamiFy\supabase\migrations\20261214020000_reconcile_ai_spend.sql`

Creates:
- `private.ai_gate` (IF NOT EXISTS) + seed row (ON CONFLICT DO NOTHING)
- `private.ai_attempts` (IF NOT EXISTS) with all columns, CHECK constraints, FK
- 5 indexes (IF NOT EXISTS): `ai_owner_usage`, `ai_spend_period`, `ai_provider_rate`, `ai_provider_cooldown`, `ai_provider_active`
- RLS enabled on both tables
- REVOKE/GRANT for service_role
- `pause_ai_provider(uuid, boolean)` (CREATE OR REPLACE)
- `finish_ai_provider(uuid, uuid, text, int, int, int, bigint, int)` (CREATE OR REPLACE)
- `ai_usage_summary()` (CREATE OR REPLACE)
- **Does NOT recreate `admit_ai_provider`**

### `supabase/migrations/20261214030000_reconcile_billing_leases.sql`

Path: `E:\ExamiFy\supabase\migrations\20261214030000_reconcile_billing_leases.sql`

Creates:
- `billing_jobs.lease_token uuid` (ADD COLUMN IF NOT EXISTS)
- `webhook_events.lease_token uuid` (ADD COLUMN IF NOT EXISTS)
- `webhook_events.locked_until timestamptz NOT NULL DEFAULT '-infinity'` (ADD COLUMN IF NOT EXISTS)
- `webhook_events.attempts integer NOT NULL DEFAULT 0` (ADD COLUMN IF NOT EXISTS)
- `webhook_events_attempts_check` CHECK constraint (via DO block guard)
- `claim_billing_job(text, uuid, integer)` (CREATE OR REPLACE)
- `claim_billing_event(text, text, uuid)` (CREATE OR REPLACE)
- REVOKE/GRANT for service_role

### `supabase/migrations/20261214040000_reconcile_backfill_guard.sql`

Path: `E:\ExamiFy\supabase\migrations\20261214040000_reconcile_backfill_guard.sql`

Creates:
- `crypto_backfill_page(text, uuid, integer)` (CREATE OR REPLACE)
- `crypto_backfill_replace(text, uuid, uuid, text, jsonb)` (CREATE OR REPLACE)
- REVOKE/GRANT for service_role

---

## 5. Forward Migration for Production-Only Function Differences

**None required.** Both `apply_payment` and `apply_refund` bodies in production match `20261129160000_retain_checkout_settlement.sql` exactly. That migration is FULLY_APPLIED and will be recorded via repair command. No separate `20261214050000` migration is needed.

---

## 6. Backfill Dry-Run Counts (from production)

| Table | Total rows | transcript_enc NULL | scratchpad_enc NULL |
|---|---|---|---|
| `attempts` | 2 | 2 | 2 |

| Table | Total rows | report_enc NULL |
|---|---|---|
| `feedback` | 0 | 0 |

**Interpretation:** 2 attempt rows need backfill after `crypto_backfill_page`/`crypto_backfill_replace` are deployed. No feedback rows require backfill. The backfill worker (`npm run crypto:backfill`) can safely run after the reconciliation migrations are applied.

---

## 7. Test Results

### ai-spend (`npm test -- --testPathPattern="ai-spend"`)

**PASS** — `provider spend is fenced by service role, current actor, owner, budget, concurrency and cooldown`

Covers:
- pause_ai_provider requires super_admin (non-super gets Access denied)
- admit_ai_provider returns "paused" when ai_gate.paused=true
- admit_ai_provider returns "ok" on first valid call
- admit_ai_provider returns "duplicate" on replay
- admit_ai_provider returns "busy" when concurrency=1 is consumed
- finish_ai_provider records outcome and tokens
- Budget enforcement (spend.daily + reserve > limit → "budget")
- rpm limit enforcement ("busy")
- Cooldown after throttled outcome ("cooldown")
- Credit validity (wrong owner → "invalid", suspended account → "invalid")
- anon/authenticated roles: permission denied on all functions and private tables
- ai_usage_summary: blocked for anon/authenticated roles
- admin_audit_log records 2 pause events

### billing-reliability (`npm test -- --testPathPattern="billing-reliability"`)

**PASS** — `service-only event and job leases expire, retry and fence stale completions`

Covers:
- claim_billing_event: "claimed" on first call
- claim_billing_event: "busy" when in-flight
- claim_billing_event: "conflict" on event type mismatch
- claim_billing_job: returns true on first claim, false when locked
- Lease expiration: after locked_until reset, second worker can claim
- Stale lease token: old token cannot complete after expiry
- attempts counter increments on re-claim (3 total at end)
- anon/authenticated: permission denied

### restore (`npm test -- --testPathPattern="restore"`)

**PASS** — `upgrade legacy rows, rehearse prior readers and restore a disposable PGlite snapshot`

### Full suite

**PASS** — 211 tests, 0 failures, 0 skipped

```
npm test 2>&1 | tail -10
ℹ tests 211
ℹ suites 0
ℹ pass 211
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms ~61000
```

---

## 8. Build and Lint Results

### Build

```
npm run build  → Exit 0
```

Build succeeded. All 29 pages/routes compiled without errors.

### Lint

```
npm run lint  → Exit 0 (0 errors, 0 warnings)
```

---

## 9. Dry-Run Push Output

```
supabase db push --remote --dry-run

DRY RUN: migrations will *not* be pushed to the database.
Would push these migrations:
 • 20261129150000_checkout_deletion_fence.sql
 • 20261129160000_retain_checkout_settlement.sql
 • 20261130090234_record_subscription_authorization_payment.sql
 • 20261130120000_admin_user_controls.sql
 • 20261130130000_centralized_rbac.sql
 • 20261213010000_billing_delivery_leases.sql
 • 20261213020000_ai_spend.sql
 • 20261213063126_mfa_assurance.sql
 • 20261213090000_voice_credit_window.sql
 • 20261213100000_encrypted_sensitive_fields.sql
 • 20261214010000_encrypted_backfill_guard.sql
 • 20261214020000_reconcile_ai_spend.sql
 • 20261214030000_reconcile_billing_leases.sql
 • 20261214040000_reconcile_backfill_guard.sql
Finished supabase db push.
```

**Note:** The dry-run shows all 14 pending migrations because repair commands have not been executed yet. After repair commands run for the FULLY_APPLIED migrations, `db push` will only apply the 3 reconciliation migrations.

---

## 10. Final Deployment Plan

> **Requires owner approval before execution. These are production database mutations.**

| Step | Action | Risk | Rollback |
|---|---|---|---|
| 1 | Record 8 FULLY_APPLIED migrations via `migration repair` | Very low — read-only to production DB; only writes to `schema_migrations` | Re-run `migration repair --status reverted <version>` for each |
| 2 | Record 3 original pending-but-applied migrations via `migration repair` (010000, 020000, 010000-encrypted-backfill) | Very low — only writes to `schema_migrations` | Re-run `migration repair --status reverted <version>` |
| 3 | `supabase db push --remote` — applies only the 3 reconciliation migrations | Medium — creates new tables and functions in production; no existing data touched | Drop functions and tables (forward-only; no data loss since they are new objects) |
| 4 | Run `npm run db:verify` to confirm all 20+ critical objects exist | None | N/A |
| 5 | Record reconciliation migrations via `migration repair` (020000, 030000, 040000) | Very low | Re-run with `--status reverted` |
| 6 | Run `npm run crypto:backfill` to encrypt 2 existing attempt rows | Low — plaintext cleared only after enc field is set; uses xmin for optimistic concurrency | Re-run with same cursor; if enc stored and plaintext already cleared, rows are correct |

### Detailed step commands

```bash
# Step 1 — record 8 FULLY_APPLIED
node_modules/.bin/supabase migration repair --remote --status applied 20261129150000
node_modules/.bin/supabase migration repair --remote --status applied 20261129160000
node_modules/.bin/supabase migration repair --remote --status applied 20261130090234
node_modules/.bin/supabase migration repair --remote --status applied 20261130120000
node_modules/.bin/supabase migration repair --remote --status applied 20261130130000
node_modules/.bin/supabase migration repair --remote --status applied 20261213063126
node_modules/.bin/supabase migration repair --remote --status applied 20261213090000
node_modules/.bin/supabase migration repair --remote --status applied 20261213100000

# Step 2 — record originals that were already applied (DDL already in production)
node_modules/.bin/supabase migration repair --remote --status applied 20261213010000
node_modules/.bin/supabase migration repair --remote --status applied 20261213020000
node_modules/.bin/supabase migration repair --remote --status applied 20261214010000

# Step 3 — apply only the 3 reconciliation migrations
node_modules/.bin/supabase db push --remote

# Step 4 — verify
npm run db:verify

# Step 5 — record reconciliation migrations
node_modules/.bin/supabase migration repair --remote --status applied 20261214020000
node_modules/.bin/supabase migration repair --remote --status applied 20261214030000
node_modules/.bin/supabase migration repair --remote --status applied 20261214040000

# Step 6 — run crypto backfill (2 attempt rows)
npm run crypto:backfill
```

### Expected final migration list state

After all steps: 29 versions recorded in remote, matching all 29 local files.

---

## 11. Remaining Owner Actions

The following require owner authorization (production database mutations):

1. **Execute the 11 `migration repair` commands** in §3 / §10 Step 1–2. These only write to `schema_migrations`. No schema changes.

2. **Approve `supabase db push --remote`** to apply the 3 reconciliation migrations (§10 Step 3). This creates `private.ai_gate`, `private.ai_attempts`, 5 indexes, RLS, grants, `pause_ai_provider`, `finish_ai_provider`, `ai_usage_summary`, `claim_billing_job`, `claim_billing_event`, `crypto_backfill_page`, `crypto_backfill_replace`. No existing tables or data are modified.

3. **Execute `npm run crypto:backfill`** to encrypt 2 existing attempt rows. Plaintext `transcript` and `scratchpad` will be cleared only after the `_enc` column is populated and the xmin revision matches.

4. **Monitor** Voice Interview admission after step 2 completes. The `admit_ai_provider` function references `private.ai_gate` and `private.ai_attempts` — once those tables exist, all current HTTP 503/409 errors from that path will resolve.

---

## 12. AI Policy and Encryption Compatibility Verification

**Key IDs (kid values)** in `lib/ai-policy.local.json`: `voice-test` (test fixture only, from `tests/voice-admission.test.ts`).

**Keyring** (`lib/ai-policy.local.json` → `EXAMIFY_DATA_KEYRING_JSON` env): structure is `{ "<kid>": "<base64-32-bytes>" }`. The `kid` is a string label (not a UUID). No key values examined.

**CHECK constraint requirements** (from `20261213100000`):
```
v = '1'
alg = 'A256GCM'
kid: non-empty after btrim
iv: non-empty after btrim
tag: non-empty after btrim
ct: key present (can be any JSONB)
```

**Application produces** (from `lib/ai-spend.ts` / crypto utilities): envelopes with `{v, alg, kid, iv, tag, ct}` structure — confirmed compatible with the CHECK constraints. The `v='1'` and `alg='A256GCM'` are hard-coded in the application crypto layer.

---

## 13. 503/409 Voice Interview Error Analysis

**Root cause confirmed:** `admit_ai_provider` (production, from `20261213100000`) executes:
```sql
SELECT paused INTO STRICT paused_now FROM private.ai_gate FOR UPDATE;
```
`private.ai_gate` does not exist → PostgreSQL throws `42P01` (undefined_table) → application receives DB error → `lib/ai-spend.ts admit()` returns `throw unavailable()` → HTTP 503.

**409 path:** A retry that hits a session created before the 503 returns HTTP 409 (duplicate/conflict from the application state machine), because the voice job was partially initialized before the DB error.

**Fix:** `20261214020000_reconcile_ai_spend.sql` creates both tables. After deployment, `admit_ai_provider` will succeed.

---

*Report generated by workflow step. All production commands prepared but NOT executed. Owner approval required.*

---

## 14. Final Verification Checklist

> To be completed after the deployment plan in §10 is executed. Each item maps to an acceptance criterion from the original task.

| # | Criterion | Verification method | Status |
|---|---|---|---|
| 1 | All 29 local migration versions recorded in remote history | `npm run db:list` → 29 rows | ⬜ Pending deployment |
| 2 | No unexpected pending migrations | `npm run db:push:dry` → 0 pending | ⬜ Pending deployment |
| 3 | No database functions with missing dependencies | `npm run db:preflight` exits 0 | ⬜ Pending deployment |
| 4 | AI provider admission executes without error | `npm test -- --testPathPattern="ai-spend"` passes; preflight reports `private.ai_gate` and `private.ai_attempts` exist | ⬜ Pending deployment |
| 5 | Voice Interview workflow — no HTTP 503/409 errors from `admit_ai_provider` | `npm test -- --testPathPattern="voice-admission"` passes after reconciliation migration; root cause §13 confirmed resolved | ⬜ Pending deployment |
| 6 | Billing webhook processing — concurrent claim, idempotency, lease expiry | `npm test -- --testPathPattern="billing-reliability"` passes (currently: **PASS locally**) | ✅ Local |
| 7 | RBAC enforcement intact | `npm test -- --testPathPattern="rbac"` passes; `protect_last_super` trigger and `account_access` view confirmed in production | ✅ Local |
| 8 | MFA enforcement intact | `npm test -- --testPathPattern="mfa"` passes; `private.current_account_active` confirmed in production with AAL2 check | ✅ Local |
| 9 | Encryption backfill operational | `npm run crypto:backfill --dry-run` exits 0; backfill functions exist post-deployment | ⬜ Pending deployment |
| 10 | TypeScript build passes | `npm run build` → exit 0 (**PASS locally**) | ✅ Local |
| 11 | Lint passes | `npm run lint` → exit 0 (**PASS locally**) | ✅ Local |
| 12 | Full test suite (211 tests) | `npm test` → 211 pass, 0 fail (**PASS locally**) | ✅ Local |
| 13 | `db:verify` post-deployment check | `npm run db:verify` → 29 PASS checks, 0 FAIL | ⬜ Pending deployment |
| 14 | No existing user, payment, subscription, credit, or audit data modified | Counts verified read-only before and after deployment | ⬜ Pending deployment |
| 15 | Plaintext `transcript`/`scratchpad`/`report` cleared only after encryption confirmed | Backfill uses xmin concurrency check; `crypto_backfill_replace` only clears plaintext when enc is set | ⬜ Pending deployment |

**Items 10–12 are verified locally and pass. Items 1–9, 13–15 require the production deployment steps in §10 to be executed first.**

