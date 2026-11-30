# Billing operations and production readiness

## Architecture

Examify uses server-side product configuration in `lib/billing/config.ts`, Razorpay Orders for credit packs, Razorpay Subscriptions for plans, and Supabase Postgres for payment records and the credit ledger. The browser sends a product and currency choice; the server selects the price, creates the Razorpay object, and verifies its captured payment before settlement.

### Payment and credit lifecycle

1. An authenticated checkout request is checked against server configuration. Pack orders use the configured amount and currency. Subscription checkout also fetches the configured Razorpay plan and checks its amount, currency, period, and interval before creating a subscription.
2. Checkout verification validates Razorpay's HMAC, then fetches the payment and related order or subscription from Razorpay. It never trusts a browser-reported amount or captured status.
3. Razorpay webhooks are checked against the HMAC of the raw request body before parsing. The event ID is claimed once. Verification, webhooks, and daily reconciliation use the same settlement functions.
4. Postgres settlement writes the payment, assigns its receipt number and immutable snapshot, and grants credits in the same transaction. The payment ID and unique credit-grant reference make retries idempotent. A repeated or concurrent settlement cannot grant a second time.
5. A subscription charge with a missing invoice can still settle only after the referenced subscription is known and the captured amount, currency, and billing period match its Razorpay plan. Invoice details remain null when Razorpay has no invoice.

### Receipts and invoices

Captured and refunded payments receive a permanent Examify receipt number from a database sequence. `receipt_snapshot` stores the customer, product, pricing, payment, and project display details at settlement time; a database trigger rejects later snapshot edits. Older records without a reliable snapshot render from their immutable payment columns and omit unknown customer, product, or tax details. No historical profile data is presented as if it were captured at payment time.

`receipt_url` is retained for compatibility with old rows. New Razorpay invoice links are stored in `razorpay_invoice_url`; they are shown separately from Examify's receipt page and PDF. The same owner-authorized receipt formatter supplies the web view and PDF. Receipts show Examify and optional support contact details. There is no GST, tax calculation, tax invoice, business address, or registration identifier.

### Refunds and retention

Refund webhooks and reconciliation write Razorpay refund IDs, amounts, statuses, and provider timestamps into `payment_refunds`. Processed partial refunds update the refunded amount and preserve the captured payment and original receipt. A full refund changes the payment status to `refunded` and debits up to the original credit quantity from the user's current balance. Account deletion first attempts to cancel each known active Razorpay subscription. The receipt-retention migration changes payment ownership to `ON DELETE SET NULL`, keeping the financial record and snapshot while making it inaccessible to the deleted account.

Credits are fungible in the current ledger. The full-refund adjustment uses the current aggregate balance, so it cannot identify which source's credits remain unused. Review the displayed refund policy before changing this behavior; source-specific credit lots would require a broader ledger change.

## Environment configuration

Configure these on the server, never in public client configuration unless marked public:

| Variable                                                    | Purpose                                                                                                      |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`                    | Matching server API key pair for one Razorpay mode.                                                          |
| `NEXT_PUBLIC_RAZORPAY_KEY_ID`                               | Checkout's public key ID; it must match the server key's mode and account.                                   |
| `RAZORPAY_WEBHOOK_SECRET`                                   | Secret configured for the webhook URL in that same Razorpay mode.                                            |
| `RAZORPAY_PLAN_PRO_MONTH`, `RAZORPAY_PLAN_PRO_YEAR`         | Test or live INR subscription plan IDs for the selected environment.                                         |
| `RAZORPAY_PLAN_PRO_MONTH_USD`, `RAZORPAY_PLAN_PRO_YEAR_USD` | Optional USD plan IDs; leave unset if USD subscriptions are not enabled.                                     |
| `APP_URL`                                                   | Canonical site origin used for callbacks and same-origin checks. Use the production HTTPS URL in production. |
| `NEXT_PUBLIC_SITE_URL`                                      | Optional website URL displayed on newly issued receipts.                                                     |
| `NEXT_PUBLIC_BILLING_SUPPORT_EMAIL`                         | Optional support email displayed on newly issued receipts.                                                   |
| `CRON_SECRET`                                               | Bearer secret for scheduled billing reconciliation.                                                          |

Use separate environment variable sets in development, preview, and production. Keep test key IDs, test plan IDs, and test webhook secrets together; never pair a live key with a test plan or webhook secret. Razorpay test credentials were confirmed to authenticate with a read-only API request in this audit. The checked test account returned no plans, and its local webhook secret and subscription plan IDs are unset, so provider-backed subscription/webhook E2E checks are still blocked.

For a ₹99 INR test order, use an Indian domestic test card unless International Cards is enabled for the Razorpay test account. The U.S. Visa test number is classified as an international card; the supplied “International cards are not supported” checkout response means Razorpay has not made that method available for this checkout. Razorpay's [Test Integration guide](https://hdfcbank-collectnow-docs.razorpay.com/payments/payment-gateway/android-integration/standard/integration-steps/) separates domestic and international test cards and notes that some methods require activation. International enablement is controlled in Razorpay Dashboard → Account & Settings → International payments and may require verification; see [Razorpay's activation steps](https://hdfcbank-collectnow-docs.razorpay.com/payments/international-payments/purpose-codes/). Because Examify has no registered company, confirm eligibility with Razorpay before promising international card acceptance.

## Webhooks and reconciliation

Configure the Razorpay webhook URL as `<APP_URL>/api/billing/webhook` and subscribe to the events listed in `.env.example`: `payment.captured`, `payment.failed`, subscription authenticated/activated/charged/pending/halted/cancelled/completed, and refund created/processed/failed. Keep the webhook secret specific to that URL and mode. A `5xx` response signals a temporary failure and allows Razorpay to retry; bad signatures are rejected. Duplicate event IDs are ignored, and database payment/refund keys provide a second idempotency layer.

The daily Vercel cron calls reconciliation with `CRON_SECRET`. An authorized admin may also start reconciliation. Reconciliation reads provider payments, refunds, and subscription state, and routes changes through the same settlement/refund RPCs. Review the job result and `paymentsMissingCreditGrant`, `paymentsMissingReceiptNumber`, `paymentsMissingProviderReference`, and duplicate-order counters in the admin summary after rollout.

## Security controls

- Payment amount, currency, product, and credits come from server configuration and provider records.
- Checkout HMAC comparison uses constant-time comparison; webhook HMAC is calculated from the raw body before JSON parsing.
- Settlement/refund SQL uses row locks, unique payment/refund/grant references, and a single transaction for payment, receipt, and credit writes.
- Billing tables and RPCs are not exposed to anon/authenticated clients. User receipt queries filter by the authenticated owner; a missing or other user's payment returns not found. Admin operations require the server-side admin check.
- Receipt snapshots are protected from ordinary updates by a database trigger. Service credentials remain server-only; logs omit raw provider IDs and provider error messages.
- Financial payment rows survive account deletion after the retention migration. The user loses access when their account is deleted; retained records are backend/admin records.

## Audit findings

- **High — production rollout blocker:** The linked hosted database is applied through `20261129090000_billing_hardening`; receipt snapshots, retention, and Phase 3 admin migrations are pending. Do not deploy code that requires these columns/RPCs before the migrations are applied and verified. The production schema compared equal to its ten applied local migrations after correcting the catalog checker; this audit did not change production.
- **Fixed — subscription amount verification without an invoice:** A captured renewal previously could reach settlement from its known subscription without matching the capture amount to the provider plan. Settlement now checks the subscription's actual Razorpay plan when invoice amount/currency are unavailable (`lib/billing/settle.ts:168-213`); an underpaid capture is rejected.
- **Fixed — account deletion and recurring charges:** Account deletion now cancels and locally records each known active subscription before removing the user, and refuses deletion if cancellation cannot be verified (`app/api/settings/account/route.ts:45-77`). The payment FK retention change is still pending production migration.
- **Fixed — sensitive diagnostics:** Razorpay logs omit transaction IDs (`lib/billing/server.ts:173`), webhook event records store error class rather than raw provider messages (`app/api/billing/webhook/route.ts:55`), and receipt-route logs redact the payment identifier (`lib/http.ts:88`).
- **Medium — provider test configuration incomplete:** The Razorpay test key pair authenticates, but no test plans were returned and `RAZORPAY_WEBHOOK_SECRET` and plan IDs are not configured locally. Real Razorpay test-mode capture, subscription renewal, and signed webhook E2E scenarios remain unverified. Automated mocked and local database coverage passes.
- **Low — refund credit provenance:** Credits are fungible; a full refund reverses up to the purchase quantity from the aggregate current balance rather than attributing remaining credits to that payment. Partial refunds do not adjust credits. This is the existing policy and should be made clear in support guidance.
- **Low — incomplete historical receipt detail:** Historical snapshots are backfilled only from facts on the original payment record. Missing payment-time names, product labels, tax breakdowns, or invoice URLs remain unknown by design; no values are invented.

## Migration and deployment sequence

The linked production migration history matches the local files. The pending migrations, in execution order, are:

1. `20261129100000_billing_receipt_snapshots.sql` — adds separate Razorpay invoice URL and immutable receipt snapshot fields, preserves existing provider invoice URLs, backfills known payment-row facts, and updates atomic settlement.
2. `20261129110000_billing_receipt_retention.sql` — permits null payment owners, changes the payment owner FK to `ON DELETE SET NULL`, protects snapshots, and updates retained-record access/reporting.
3. `20261129120000_billing_admin_management.sql` — adds/updates admin billing, receipt, reconciliation, refund, and settlement functions.

### Before production

1. Confirm production credentials and support contact with the project owner. Keep live Razorpay credentials separate from test credentials; create/verify matching live plans and webhook subscriptions in the Razorpay dashboard.
2. Take and verify a recoverable Supabase backup or point-in-time recovery option. Review [Supabase backup guidance](https://supabase.com/docs/guides/platform/backups).
3. Run `npm run db:check-hosted` and `npm run db:migrations`; confirm the expected applied prefix and exactly the pending migrations above. Review SQL/data preconditions and confirm the existing payments FK still prevents dangling owners.
4. Apply the three migrations in timestamp order through the approved Supabase deployment workflow. Do not edit applied migration files. Confirm each version is recorded, then rerun the read-only schema comparison and local migration/baseline tests.
5. Deploy application code after the database schema is in place. Set matching Razorpay key ID/key secret/public key ID/webhook secret for the selected mode, plan IDs, `APP_URL`, support display variables, and `CRON_SECRET` in the hosting environment.
6. Configure the live webhook URL and required events. Confirm a signed webhook returns `2xx`, a bad signature is rejected, and a duplicate event does not duplicate a payment or credit grant.
7. Smoke test a low-value Razorpay test-mode credit pack, failed/cancelled checkout, a test subscription and cancellation, a renewal fixture, missing invoice handling, a partial/full test refund, receipt web/PDF ownership, admin date/currency filtering and CSV, and reconciliation. Then confirm production webhook, receipt URL, PDF headers, and one small production payment only if the project owner separately approves it.

### Failure and recovery

If a migration fails, stop the rollout and do not deploy the dependent application code. Preserve the CLI error and migration version, restore/recover from the verified backup if data changed, and inspect the live schema/history before retrying. Do not manually mark a failed migration applied. If code deployment fails after successful additive migrations, roll back application code while keeping the compatible database changes, then repair forward. Reconcile provider payments after recovery to settle captured payments idempotently.

## Validation record

The local full suite runs SQL migrations in in-memory PGlite and provider routes through mocked Razorpay/PostgREST. It is not a hosted database migration rehearsal or a real payment. In this audit, all automated tests, typecheck, lint, formatting, baseline schema comparison, hosted read-only schema comparison, production dependency audit, and production build are recorded in the task completion report. No production migration, live charge, subscription, or refund was run.
