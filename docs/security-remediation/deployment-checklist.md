# Deployment checklist

Use the [current release procedure](../operations/DEPLOYMENT.md) for the full ordered prefix including billing leases, AI admission and MFA assurance. Older migration names below are checkpoints only.

## Before staging

- [ ] Verify the owner-confirmed Gemini rotation in the target runtime, confirm prior-key revocation and review usage and ensure the tracked examples remain empty of private credentials.
- [ ] Confirm repository secret scanning and required branch status checks.
- [ ] Confirm rollback point and staged database upgrade path.
- [ ] Confirm Razorpay mode, key ID, webhook secret, product plan IDs, scheduled reconciliation secret and matching amount/currency.
- [ ] Cross-check existing provider subscriptions against the local registry and resolve unknown checkouts. See [owner actions](manual-actions.md).

## Deployment order

1. Use separate staging configuration and validate a database backup. Apply all pending migrations in filename order. This includes the existing receipt and payment migrations, followed by `20261129140000_harden_credit_and_access.sql`, `20261129150000_checkout_deletion_fence.sql`, and `20261129160000_retain_checkout_settlement.sql`. Confirm applied migrations and effective service grants before deploying dependent web code.
2. Build web and worker from their npm lockfiles with npm 12.0.2 and the checked-in lifecycle approval policies. The worker Docker build also installs the pinned npm version.
3. Deploy the web app with the report-only CSP and the worker with the matching callback secret. Verify transport and session handling before making changes to checkout availability.
4. In Test Mode, confirm pack purchase with and without an invoice, initial subscription purchase and renewal, duplicate webhook delivery, reconciliation and exactly-once credits. Verify the immutable receipt, refund-before-capture, an already-issued pack captured after account deletion, and guarded recurring cancellation through the Settings UI.
5. Verify normal and suspended access, hosted headers and browser compatibility. Enable CSP enforcement on staging, repeat the smoke tests, and record the results.
6. Confirm final support and privacy content, review the repository contents and get explicit release authorization.

## Failure and rollback

If the database migration fails, stop the application rollout and verify the effective catalog and migration history against the backup. Handle missed captured payments through the normal idempotent reconciliation path. If the web build fails after migration, keep application and schema versions compatible. Never roll back to an account-deletion flow that can bypass provider cancellation. Keep purchasing or deletion unavailable if the deployed rollback build cannot respect the billing fence.

Monitor webhook 4xx and 5xx rates, unsettled captures, rejected cancellation confirmations, and overdue creating slots. Monitor CSP violations during staging and avoid collecting sensitive payment or transcript content in reports.

Exercise reconciliation under representative load. A partial run saves the payment and refund offsets for the same lookback, records a failed job, and causes the scheduler endpoint to return 503. A host timeout can interrupt an in-flight request before it writes its checkpoint. Inspect the next run and the job log when increasing volume.
