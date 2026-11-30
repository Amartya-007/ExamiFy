# Billing Phase 3: administration and payment management

**Status as of 2026-11-28:** Billing code and tests are present in the local workspace. Production schema deployment and Razorpay end-to-end verification remain pending.

## Objective

Implement the small-project billing administration scope: server-validated checkout prices, currency-separated admin reporting, transaction search/filter/export, idempotent reconciliation, refund tracking, and payment security. No GST collection, tax invoices, or enterprise accounting was added.

## Findings and approach

The current local implementation centralizes pack and subscription pricing in `lib/billing/config.ts`. Settlement and provider checks live in the billing server/settlement modules; admin reporting, reconciliation, receipts, and refunds reuse the existing payment tables and RPCs.

The final deployment preflight identified configuration and deployment gaps rather than a confirmed source-code defect:

- The hosted database has ten migrations applied and three billing migrations pending.
- The hosted database does not yet have `receipt_snapshot`, `razorpay_invoice_url`, or `payment_refunds.razorpay_created_at`.
- The local environment has Test Mode Razorpay keys but no webhook secret or INR subscription plan IDs. A read-only Test Mode plan-list request returned HTTP 200 with zero plans.
- `APP_URL` is local-only, `CRON_SECRET` is unset, and no deployed application URL was verified.

No production migration, live charge, subscription, or refund was performed.

## Relevant implementation and tests

- Checkout, webhook, verification, cancellation, and reconciliation routes: `app/api/billing/`.
- Admin routes and dashboard: `app/api/admin/` and `app/admin/`.
- Pricing, settlement, reconciliation, refund, receipt, admin, and CSV code: `lib/billing/`.
- Database changes: `supabase/migrations/20261129100000_billing_receipt_snapshots.sql`, `20261129110000_billing_receipt_retention.sql`, and `20261129120000_billing_admin_management.sql`.
- Automated coverage: `tests/billing.test.ts`, `tests/billing-rules.test.ts`, `tests/billing-routes.test.ts`, `tests/admin-billing.test.ts`, and baseline/migration consistency tests.

## Validation evidence

| Check                                 | Result                        | Scope                                                                                                                                                                                            |
| ------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `npm test -- --test-reporter=tap`     | **PASS: 55 passed, 0 failed** | Local PGlite migrations and mocked Razorpay/PostgREST routes.                                                                                                                                    |
| `npm run db:check-hosted`             | **PASS**                      | Read-only project, migration-history, and hosted-schema comparison. Ten applied, three pending.                                                                                                  |
| Hosted aggregate preflight queries    | **PASS**                      | No missing/duplicate successful-payment receipt numbers, orphaned payment/refund references, or captured payments missing expected provider references. No row-level customer data was selected. |
| Razorpay Test Mode `GET /v1/plans`    | **HTTP 200; zero plans**      | Read-only provider request; no plan or payment was created.                                                                                                                                      |
| Test-mode checkout/webhook/refund E2E | **NOT RUN**                   | Test plan IDs and webhook secret are absent; no isolated test account and public callback URL were verified.                                                                                     |

The Phase 4 task history also records passing typecheck, lint, formatting, build, dependency audit, HTTP smoke, and baseline checks. They were not rerun as part of this evidence note. A formatting check was run for the root evidence document after its update.

## Commits and provenance

- The local branch currently points to `fbb2475`; billing source, tests, and pending migrations are uncommitted or untracked in the current worktree. No commit was identified as a complete Phase 3 billing implementation.
- The local checkout has no Git remote configured. The public repository's `main` branch does not contain this local billing implementation or this evidence note.
- Codex capabilities used for this preflight: source inspection, shell/test execution, read-only Supabase migration/schema queries, and a read-only Razorpay Test Mode API request.
- Model: GPT-6 for this evidence note. Reasoning effort and reliable model attribution for earlier phases are unavailable in repository history and are not claimed.

## Lifecycle coverage

| Development stage                | Evidence and limits                                                                                                                                                                                                                                      |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Requirements and planning        | The scope recorded above follows the Phase 3 billing request. No separate, versioned Phase 3 plan or commit was identified.                                                                                                                              |
| Architecture and database design | Existing Supabase payment tables/RPCs and Razorpay integration are reused. The three additive migrations and local schema/baseline tests are listed above. No separate architecture diagram was verified.                                                |
| Feature implementation           | Checkout, settlement, refunds, reconciliation, receipts, and admin reporting are present in the local source paths listed above. This continuation did not change billing behavior.                                                                      |
| Debugging and refactoring        | The hosted migration checker initially hit a Supabase CLI telemetry `EPERM`; an approved read-only retry succeeded. No new billing source defect was fixed in this continuation. Earlier debugging is not mapped to a complete commit-by-commit history. |
| Security and authorization       | Automated tests cover forged webhook signatures, event replay, owner-only receipts, admin authorization, database role access, settlement concurrency, and refund behavior. No live security exercise was run.                                           |
| Automated testing                | The 55-test result above is current and local/mocked. Provider-backed and production tests remain unverified.                                                                                                                                            |
| Code review                      | No independent PR review or reviewer approval is evidenced for the current local billing changes. This note does not claim one.                                                                                                                          |
| Deployment and verification      | Hosted state was checked read-only. Production migrations and real payment operations remain pending backup confirmation, explicit migration approval, and provider configuration.                                                                       |

## Remaining limitations

- Confirm a restorable Supabase backup and obtain explicit owner approval before applying the three production migrations.
- Configure Test Mode subscription plans, webhook secret/events, a public test callback URL, and `CRON_SECRET`; then run the provider-backed scenarios.
- Confirm the deployment URL and environment settings. Do not mix Test Mode and Live Mode credentials.
- Publish only after reviewing the broad local worktree, Git history, credentials/privacy scan, and speaker-audio provenance.
