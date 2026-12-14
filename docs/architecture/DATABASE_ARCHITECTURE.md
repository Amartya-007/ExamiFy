# Database architecture

Examify stores application records and financial state in Supabase Postgres. This describes the local revision based on `5dc25ce` with the readiness changes. See [backup and restore](../operations/BACKUP_AND_RESTORE.md) for migration gates and [billing](../billing/BILLING_ARCHITECTURE.md) for money flows. No hosted state was sampled for this report.

## Access paths and connection budgets · PR-003

```mermaid
flowchart TD
  Browser --> Web[Next.js handlers and server actions]
  Worker[LiveKit worker] -->|private callback| Web
  Web -->|sessionDb, user cookies| Session[Supabase Auth and Data API]
  Web -->|privilegedDb, server only| Service[Service Data API and RPCs]
  Session -->|grants and RLS| Public[Public schema]
  Service -->|explicit identity and permission checks| Public
  Service -->|bounded functions| Private[Private grants, rate windows and AI spend]
```

- `lib/db.ts` uses HTTP clients and combines the caller's cancellation signal with `DB_TIMEOUT_MS`. There is no resident application SQL pool to resize. The worker uses the web backend. The three direct connections in the contention harness exist only inside a disposable loopback cluster.
- `lib/http.ts` checks the authenticated identity and current account state. Restricted user reads depend on owner policies and active-account checks, including enrolled MFA assurance. Explicitly finalized shared interview questions have separate visibility. Server-side service access bypasses RLS, so constrain privileged queries by the authenticated owner or an independently checked staff capability. Keep service keys off the client.
- For future direct SQL work, [Supabase connection guidance](https://supabase.com/docs/guides/database/connecting-to-postgres) distinguishes session connections, which occupy a backend for the session, from transaction mode, which may switch backends between transactions. Avoid session state and prepared statements in transaction mode. Use a compatible direct or session connection for migration tooling. Preserve connection headroom for Auth, REST and maintenance.
- Staging check pending. In Supabase Reports → Database compare active and waiting connections, peak usage against the project limit, lock waits and request latency at idle and during bounded authenticated reads. Check for return to baseline. Repeat under the same workload before changing capacity.

## Schema ownership and consistency · PR-004, PR-008–013

| Boundary    | Invariant and enforcement                                                                                                                                                                                                                                                                                                                   |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identity    | Auth insertion initializes profile, preferences, billing account and one signup grant. User-owned records cascade on Auth deletion. The active Super Admin invariant spans role changes and deletion.                                                                                                                                       |
| Practice    | Attempts reference the owner and optionally an interview. Removing a question set nulls the interview reference, preserving another user's attempt. Feedback uses the attempt ID as its primary key and cascades on attempt deletion.                                                                                                       |
| Credits     | The grant key is owner, source and external reference. Each usage ID identifies one hold. Reservation and settlement serialize on the owner's signup grant. Admin adjustments check RBAC under the shared authorization lock, serialize the request ID, then lock that grant and recheck available balance.                                 |
| Payments    | Payment, refund and webhook IDs are primary keys. Receipt numbers and populated subscription provider IDs are unique. A partial unique index guards open, unscheduled subscriptions. Multiple failed payments can reference one order, so order lookup alone cannot identify a payment.                                                     |
| Retention   | Payment and archived pack checkout ownership becomes null on deletion. Refunds reference the retained payment. Receipt snapshots may include original customer details. An owner ID change has no cascading update path. Treat identity keys as immutable. A reversible account archive would need separate product and retention approval. |
| Jobs and AI | Event and job claims conditionally replace expired leases. The lease token controls release. The AI gate serializes provider admission across owners separately from credit reservations. No provider network request belongs inside a row-lock transaction.                                                                                |

Database row and advisory transaction locks release on commit or rollback. A failed grant inside `apply_payment` aborts the related payment and receipt writes. Sequence numbers may have gaps. A grant failure, a duplicate event, and a stale writer are different cases. The fixtures exercise all three.

### Encrypted storage and rollout

The 26-version schema includes a 35-minute voice reservation requested by the web app and a five-minute SQL default for existing calls. The `attempts` table stores transcript and scratchpad envelopes, and `feedback` stores the report envelope. Authorization precedes web-side decryption. Data keys stay on the web service. The worker callback returns authorized content only. Existing plaintext columns allow legacy reads while the rollout proceeds. A present envelope must authenticate successfully before any plaintext is returned.

For approved backfill and rotation, the service-only page RPC returns bounded rows with owner IDs and short-lived revision tokens. The replace RPC compares the owner, identity and row revision before writing an encrypted field and clearing the corresponding legacy column. On a stale revision, reread the row and recompute from the latest value. Never persist revision tokens in checkpoints or send plaintext through URL filters. Preserve referenced key versions across database restores, as described in the [key lifecycle guide](../security/CRYPTOGRAPHY.md).

## Read paths · PR-001, PR-002, PR-014, PR-015

The dashboard batches interviews and attempts with embedded feedback, then probes community availability. The separate history server actions in `lib/actions/general.action.ts` made two application data reads in total at both 1 and 100 fixture rows. The cross-owner calls returned empty arrays without extra history reads. This count excludes authentication and account checks. Interview listing batches related attempts by interview IDs. Reconciliation batches known payment IDs, then performs individual provider validations where required.

| GET route                                 | Page contract                                                                                                                                                                                       |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/api/attempts`, `/api/billing/payments`  | Up to 100 records per page. Legacy requests return arrays.                                                                                                                                          |
| `/api/billing/subscriptions`              | Up to 50 paid-history rows, excluding creating and created slots. Legacy requests return arrays.                                                                                                    |
| `/api/interviews`                         | Up to 100 records. Cursor requests require recent order and apply focus before limiting. Counts describe the returned page. Legacy score sorting and counts retain the latest 100 interview window. |
| `/api/admin/users`, `/api/admin/payments` | Offset pages capped at 100, with existing authorization and server filters. Deep offset costs can grow. Recent activity panels and credit ledger summaries remain bounded windows.                  |

Send `pageSize` for the first cursor page. Use the returned `nextCursor` through URLSearchParams with the same filters until null. `lib/history.ts` preserves full timestamp precision and validates both cursor fields before constructing a [PostgREST disjunction](https://supabase.com/docs/reference/javascript/or). Rows sort by descending creation timestamp then descending ID. Fetching one extra row avoids a separate count request. The owner predicate is independent of the cursor. Existing screens that request only the first window do not automatically traverse the APIs.

Times are stored as `timestamptz`. Dashboard streaks use UTC day boundaries. Admin payment date filters use UTC midnight through the exclusive start of the next day. Browser-local dates can differ from immutable receipt display in Asia/Kolkata. A separate user-selected timezone is unverified. Billing prefers provider period end, with a UTC month-end clamp tested at leap day, year change and a DST offset.

### Local measurements on 14 December 2026

Run `node --import tsx scripts/check-postgres-concurrency.mjs --plans` with matching PostgreSQL 17 binaries (`initdb`, `pg_ctl`, `postgres`) on PATH and the verification-only `pg` driver resolvable through NODE_PATH. The harness starts a temporary authenticated loopback cluster, applies ordered SQL with a synthetic Auth schema, observes blocking via `pg_blocking_pids`, then removes the cluster. No hosted credentials are required.

| PostgreSQL 17.12, 40 owners × 1,000 attempts         | Existing indexes | Candidate completed-practice index |
| ---------------------------------------------------- | ---------------: | ---------------------------------: |
| RLS feedback query median of 9 warmed runs, 100 rows |         3.621 ms |                           2.990 ms |
| Shared hit blocks, last run                          |            4,864 |                              4,779 |
| One synthetic 4,000-row insert                       |        61.162 ms |                          46.801 ms |
| Insert WAL bytes                                     |        1,732,152 |                          2,196,172 |

Retain the existing indexes. The trial index on owner and descending completion time for completed practice attempts occupied 1,474,560 bytes after the batch and saved 0.631 ms in this run. Insert timing varied in both directions across samples. The trial consistently generated more WAL. These synthetic plans exercise the history predicates with legacy columns. Encrypted payload sizes and web-side decryption costs require separate measurement. The experiment rolled back. These single-machine samples cannot establish hosted latency or a stable improvement.

The attempt cursor after 720 visible rows matched the equivalent offset page, median 0.761 ms using the owner/creation and primary-key indexes without embedding feedback. Existing indexes also cover interview, payment and subscription owner history, attempt-to-interview and refund-to-payment lookups. Payment status/time, provider order and provider subscription lookups support distinct predicates. Review hosted execution frequencies and index usage before pruning or adding indexes, especially for low-volume staff writes and larger histories.

PostgreSQL 17.12 applied all 26 migrations. Ten independent-session checks passed. The first eight covered debits, repeated adjustments, hold versus debit, stale expiry versus renewal, checkout versus deletion, repeated capture, overlapping event/job claims including rollback, and global provider budget admission. On concurrent voice startup, an assigned worker kept its credit hold and an assignment rollback allowed the unassigned close to release the hold. A competing scratchpad update blocked the encrypted backfill until the edit committed. The stale write was then rejected and a fresh read encrypted the new value. PGlite exercises deterministic SQL and isolation fixtures separately. For exact restore counts and release checks see the [recovery procedure](../operations/BACKUP_AND_RESTORE.md).
