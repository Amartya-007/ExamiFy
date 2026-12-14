# Rollback and forward recovery

The release lead records the affected environment, start time in UTC, incident owner, last known compatible web SHA, worker image, policy and schema. Obtain target authorization before production changes. Use [incident response](INCIDENT_RESPONSE.md) if a customer may be affected.

1. Freeze promotions. Pause new checkouts and AI admissions separately. Drain active voice calls or account for abandoned attempts. Keep signed event intake, refunds, receipts and reconciliation on a known-safe revision. Preserve evidence and identify unsettled money or active reservations.
2. Retain the current and historical keys, encrypted readers and the 35-minute voice credit contract. Never serve a plaintext-only reader after encrypted writes. Compare both builds against the applied prefix. Test the old readers and denial cases with the new schema in isolation. An older build that skips MFA, spend admission, lease fencing or cancellation is unsafe even if it compiles. In that case keep the affected surface closed and ship a reviewed forward fix.
3. For a compatible rollback use the recorded deployment in Vercel → Deployments and redeploy the matching worker digest and compatible configuration. Verify callback contracts and credential versions. Restore DNS only if it changed and the previous target is still safe. Never resurrect a revoked credential.
4. Do not drop the added tables, erase events, reverse granted credits manually or edit applied SQL. Reconcile migration history against the effective catalog and use an additive correction. A data restore requires its own [recovery decision](BACKUP_AND_RESTORE.md) and a plan to account for writes since the restore point.
5. Check health, private readiness, MFA, signed-in and suspended routes, balances, immutable receipts, duplicate delivery, job offsets and one scoped voice session. Reconcile provider state and outstanding holds. Resume a pilot only after the incident lead and service owner record results.

Local legacy-reader checks in tests/restore.test.ts cover database compatibility. Hosting rollback, DNS reversal and coordinated worker replacement need a staging rehearsal.
