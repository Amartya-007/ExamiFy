---
name: examify-configuration
description: Verify Examify web and worker configuration, deployment environments, provider setup, observability wiring and rollback targets.
---

# Examify configuration

1. Compare `.env.example`, `agent/.env.example`, `lib/env.ts`, `next.config.ts`, `vercel.json` and `agent/Dockerfile`. Inventory variable names, consumers, required mode, public visibility and environment. Avoid printing resolved values.
2. Trace site origin and auth redirects to the deployed web app. Check worker callback origin and shared-secret pairing, Razorpay mode/plan pairing, server-only provider keys and cron authentication. Verify web deployment and long-running LiveKit worker independently.
3. For observability use allowlisted event fields, bounded labels, status, timing and correlation IDs. Check a synthetic failure reaches its intended sink without credentials, user text, emails or payment contents. Define probe, alert owner and response before wiring notifications.

Cross-check `lib/operations.ts`, `instrumentation.ts` and `docs/operations/ENVIRONMENT_VARIABLES.md`. Confirm deployment scopes and the origin used for public receipts.

## Verification

Run `npm run typecheck`, `npm run agent:build` and `npm run build` as applicable. Inspect `app/api/health/route.ts` before interpreting a probe. Its response establishes web liveness only. Use test accounts for separately authorized provider checks.

## Security and completion

Do not dump environment files, expose service keys via NEXT_PUBLIC_, add analytics sinks, publish DNS or replace hosted secrets under a local configuration task. Record exact target and approval for production provider, DNS, deployment or rollback actions.

If a pairing fails, report the variable name, service and environment. Restore the prior compatible configuration through the approved release path. Done requires per-service evidence and an identified owner for any provider-side step.
