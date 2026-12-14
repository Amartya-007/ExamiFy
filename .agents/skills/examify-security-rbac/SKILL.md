---
name: examify-security-rbac
description: Review or change Examify authentication, permissions, admin mutations, tenant isolation, callback trust and sensitive-data exposure.
---

# Examify security RBAC

1. Start with `proxy.ts`, `lib/db.ts`, `lib/rbac.ts`, `lib/billing/admin-audit.ts`, `docs/admin-access.md` and `supabase/migrations/20261130130000_centralized_rbac.sql`. Follow the real UI or API through its server gate, target check and database permissions.
2. Threat-model the change before editing. Identify actor, asset, input, trust transition, expected denial and observed control. Use the Codex Security threat-model workflow in its assessment phase when available. Limit review to authorized source and synthetic fixtures.
3. Enforce account status and capability server-side. For privileged actions verify target, self/last-admin restrictions, audit outcome and expected status code. Avoid recording entered or generated passwords, tokens, private exports or raw bodies. Keep browser and service-role privileges separate.

Compare `docs/security/THREAT_MODEL.md` with `app/api/auth/mfa/route.ts`, `app/api/settings/export/route.ts` and `tests/mfa-db.test.ts`. Verify both web and direct Data API denials.

## Verification

Run `node --import tsx --test tests/rbac.test.ts tests/account-access.test.ts tests/admin-users.test.ts` plus the boundary-specific tests. Exercise allowed, denied, suspended and cross-owner cases against migrated fixtures.

## Security and completion

Never promote real accounts, relax RLS, disclose secrets or probe a live target while verifying a change. Separate remediation from owner-approved credential rotation and privilege changes.

A second reviewer must independently trace the changed control and check denial evidence. Record scope and reviewer. If either verification fails or the reviewer is unavailable, keep the security gate open and preserve a redacted reproduction using fixture inputs.
