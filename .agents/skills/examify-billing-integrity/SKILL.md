---
name: examify-billing-integrity
description: Protect Examify Razorpay checkout, settlement, refunds, subscription cancellation, reconciliation, credits and receipt integrity.
---

# Examify billing integrity

1. Start with `docs/billing-operations.md`, `lib/billing/config.ts`, `lib/billing/settle.ts`, `lib/billing/reconcile.ts` and `lib/billing/refunds.ts`. Trace checkout, signed callbacks and cron to their shared payment and ledger writes.
2. Resolve price, currency, product and ownership server-side. Verify exact-byte webhook HMAC before trusting event fields. Reconcile captured provider facts to the local checkout and preserve payment and grant idempotency under duplicate or reordered delivery.
3. For cancellation inspect `lib/billing/server.ts` and the admin/self-service entry points. Reconcile the provider state and timing. Cancellation alone must never trigger a refund or revoke purchased credits. Preserve immutable receipt snapshots and retained records on deletion.

Use `docs/billing/BILLING_ARCHITECTURE.md` and `tests/billing-reliability.test.ts`. Inspect both event completion and error state for conflicting captures and refunds.

## Verification

Run `node --import tsx --test tests/billing-routes.test.ts tests/billing.test.ts tests/webhook-security.test.ts tests/admin-users.test.ts`. For a cancellation racing with capture, test both delivery orders. Check that an eligible verified capture settles once, terminal cancellation stays terminal, and scheduled cancellation retains its effective timing. Exercise partial failure and inspect the ledger, receipt, subscription and audit records. The existing checkout overlap fixture exercises a credit pack.

## Security and completion

Use mocks locally and synthetic Razorpay Test Mode transactions for separately scoped provider verification. Never use a live charge, refund or cancellation for debugging. Keep payloads, signatures, credentials and customer details out of logs.

On ambiguous provider completion, stop new financial mutations, look up the existing provider reference and reconcile before retrying. Done requires matching money, entitlement and receipt facts plus independent review of changed financial or authorization boundaries.
