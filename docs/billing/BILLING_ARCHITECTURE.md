# Billing architecture

Examify uses Razorpay Orders for credit packs and Razorpay Subscriptions for recurring allowances. The app records payment facts in minor currency units and maintains a separate credit ledger. This guide describes local code based on `068fcfc` plus the readiness changes. See [billing operations](../billing-operations.md) for provider setup. Prior hosted observations in that document are historical and need rechecking.

```mermaid
flowchart TD
  Checkout[Authenticated checkout] -->|server pricing and ownership| Provider[Razorpay]
  Provider -->|signed checkout response| Verify[Verify and fetch provider facts]
  Provider -->|signed raw event| Claim[Claim webhook lease]
  Cron[Cron or audited admin] --> Job[Claim reconciliation job]
  Job -->|provider lookup| Match[Validate payment and purchase]
  Verify --> Match
  Claim -->|capture| Match
  Match -->|apply_payment| Facts[Payment, receipt and eligible grant]
  Claim -->|refund| Refund[applyRefund]
  Job --> Refund
  Refund -->|missing capture| Match
  Refund -->|apply_refund| Adjust[Refund record and eligible debit]
  Claim -->|subscription| State[Sync provider status and period]
  Job --> State
```

## Payment, refund and access rules · PR-022, PR-077–084

| Decision                   | Enforcement                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Price and identity         | The browser selects a product and currency. `lib/billing/config.ts` defines trusted products. Checkout binds the owner and validates configured subscription pricing and interval. Keep server keys, plan IDs and the public Checkout key in the same environment and provider account.                                                                                                                                                                                                                                                                |
| Settlement                 | `app/api/billing/verify` checks the checkout signature and fetches provider data. `lib/billing/settle.ts` checks capture, owner, amount, currency, order or subscription association and applicable invoice or plan. Unknown or conflicting associations cannot grant credits. A verified authorization-only subscription payment can have a receipt and zero credits.                                                                                                                                                                                 |
| Replay and ordering        | `apply_payment` ties a transaction to the provider payment primary key. Grant uniqueness covers owner, source and external reference. A replay cannot mint another grant. Subscription synchronization uses event time and protects terminal state. A paid renewal and a cancellation are separate facts. Verify both arrival orders in Test Mode before launch.                                                                                                                                                                                       |
| Failure                    | A failed payment can appear in history without a grant. Inspect provider state before a fresh attempt if checkout timed out. The HTTP helper retries eligible temporary reads with bounded delay. It does not automatically repeat financial writes. Pending subscription slots can be recovered by reconciliation.                                                                                                                                                                                                                                    |
| Refund                     | `lib/billing/refunds.ts` attempts to recover missing payment facts. `apply_refund` locks the payment, checks refund ID, amount and association, and totals processed amounts. Partial refunds retain the original receipt, flag review and leave credits unchanged. A full refund of a previously captured payment reverses up to the smaller of purchased credits and available positive aggregate balance. Credits are fungible, so the debit cannot identify which lot remains. An already fully refunded first observation must not grant credits. |
| Cancellation and proration | Active self-service cancellation schedules the end of the paid cycle. Admin operations support provider-confirmed timing and reconciliation of ambiguous outcomes. Cancellation alone triggers neither refund nor credit removal. No paid plan-switch proration rule has been approved. Revisit before enabling mid-period monetary changes.                                                                                                                                                                                                           |
| Receipt and tax            | A permanent receipt number and immutable settlement snapshot support the owner-authorized web and PDF views. Legacy unknown fields remain unknown. The optional Razorpay invoice link is separate. Receipts show IST. No GST registration or tax computation is assumed. The owner must confirm jurisdiction, tax liability, disclosure and record retention before launch.                                                                                                                                                                            |
| Usage                      | `lib/credits.ts` reserves against the available balance and checks hourly operation usage. Failed admission releases the hold, with database expiry as fallback. Signup, purchase and renewal grants fund the same ledger. Provider spending and concurrent AI admission are separate controls.                                                                                                                                                                                                                                                        |
| Deletion                   | `lib/billing/account-deletion.ts` requires recent authentication, a deletion lease and checkout fencing. It verifies recurring charges have stopped, rechecks subscription IDs, revokes sessions and deletes Auth identity. Failures keep checkout fenced for retry. User practice data cascades. Payment and archived checkout owner IDs become null, while original receipt facts and refund history remain. A matching late pack capture can settle without a user grant. Review retention of personal fields in snapshots with the owner.          |

## Delivery states and recovery · PR-023–028

**Webhook.** Configure the environment-specific `/api/billing/webhook` endpoint for capture, failed payment, subscription and refund events listed in `.env.example`. The handler reads at most 256 KiB, checks the SHA-256 HMAC over exact bytes and validates the event schema. An absent provider event ID uses a SHA-256 body fingerprint. Event claim and job claim RPCs are service-only.

| Condition                                                             | Result and operator action                                                                                                                                                                                               |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Invalid signature, envelope, conflicting event type or oversized body | Reject with 4xx. Check the webhook URL, mode, secret and subscription list. Never bypass verification.                                                                                                                   |
| Completed event or valid unused event                                 | Acknowledge 2xx. Financial keys still protect replay after event cleanup.                                                                                                                                                |
| In-flight event                                                       | The two-minute lease prevents a second claim. Busy or unconfirmed completion returns 503. A successor can claim after expiry. Token-matched completion prevents an earlier worker from acknowledging a successor's work. |
| Temporary failure                                                     | Mark the attempt `retryable` where possible, release the lease and return an error. A disconnect before persistence leaves expiry as the recovery path.                                                                  |
| Permanent provider rejection inside dispatch                          | Record `provider_rejected` and acknowledge. The event remains unprocessed for review and fresh signed redelivery. Do not trust an unsigned local payload.                                                                |

**Payment and refund conflicts.** An unrelated payment or a non-charge can finish without a grant. A conflicting payment, subscription association or refund stays unprocessed with `provider_rejected`. A conflicting charge cannot advance subscription state. A refund still waiting for the payment record returns 503. Signed redelivery is safe after the conflict is resolved. Reconciliation counts unmatched payments and marks runs with unresolved mismatches unsuccessful. The summary uses fixed error labels without customer or provider references.

**Reconciliation.** `vercel.json` schedules `GET /api/billing/reconcile` at 02:30 UTC with a bearer `CRON_SECRET`. The default lookback is three days. An authorized user with `billing.reconcile` can invoke the audited `POST /api/admin/reconcile` with a 1–90 day window, default 90. Both use `runReconciliation`. A five-minute lease excludes overlapping runners. Release requires the exact lease token. A crashed runner can leave an unfinished row until investigation.

The route limit is 60 seconds. The reconciliation loop budgets 50 seconds across payments, refunds and subscription recovery. It pages provider results in batches of 100 and stores a frozen interval and offsets for unfinished work under the same lookback. Inspect `billing_job_runs` for unfinished, failed or partial runs and phase errors even if an HTTP call succeeded. A partial cron run returns 503. Re-run the same window to resume, then reconcile a current window to catch newer events. Monitor sustained backlog before adding another queue service.

**Review and replay.** Authorized operations staff can review aggregate failures using the following read-only query on an approved target. Keep individual provider references inside restricted systems.

```sql
select event, error, count(*) as unresolved, max(attempts) as most_attempts,
       min(received_at) as oldest
from public.webhook_events
where processed_at is null and locked_until <= now()
group by event, error
order by oldest;
```

Check provider state and local receipts, grants, refunds and cancellations. Resolve the cause, request provider-signed redelivery when available or use authorized reconciliation. Compare counts and payment outcomes again. Do not issue a second charge or refund to repair local state. Cleanup removes only successful processed events received over 90 days ago. Failed events are retained without an automatic expiry. Agree an escalation and retention period for unresolved records. The store contains diagnostic state, without a raw payload replay facility.

## Evidence and remaining gates

- `tests/billing-reliability.test.ts` checks grant failure rollback, lease expiry, stale writers, client denials and UTC rollover. `tests/billing.test.ts`, `tests/billing-routes.test.ts`, `tests/webhook-security.test.ts` and the admin tests cover synthetic checkout, provider failure, raw signatures, missing or repeated events, refund-before-capture, receipt authorization and deletion retries. The [database report](../architecture/DATABASE_ARCHITECTURE.md) separates real PostgreSQL contention from mocked transport.
- Before release, independently review the financial diff and denial evidence. Verify Test Mode credentials, matching plans and webhook delivery on an approved staging target. Exercise capture and failure, duplicate delivery, renewal/cancellation in both orders, partial and full refunds, subscription deletion and reconciliation after a simulated interruption. Compare money, ledger, receipt and audit outcomes after each. Verify cron execution and alert handling. No hosted mutation, real provider transaction or live cancellation was performed.
