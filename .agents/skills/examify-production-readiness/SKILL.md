---
name: examify-production-readiness
description: Coordinate an Examify readiness item across services, CI, release, rollback or operational evidence. Use for tracking, architectural decisions and cross-service verification.
---

# Examify production readiness

1. Read `docs/production-readiness/SKILL_ROUTING.md` for the numbered requirement. Compare the current checkout with `docs/security-remediation/task-tracker.md` and `docs/security-remediation/deployment-checklist.md`. Treat historical outcomes as leads.
2. Trace the normal entry point and identify who owns each boundary. Record current behavior, the gap, acceptance condition and evidence environment. For an absent capability, establish the product need before selecting infrastructure.
3. For a material architecture choice, record context, alternatives, decision, compatibility, failure modes and revisit trigger alongside the requirement. For a release, identify the web revision, worker image, compatible schema prefix, rollback target and owner.

Update `docs/production-readiness/TRACKER.md` and `docs/production-readiness/FINAL_REPORT.md`. Check both source lists with `node docs/production-readiness/verify-routing.mjs`.

## Verification

Use `npm test` for local behavior, `npm run build` for the web release and `npm run agent:build` for worker compilation. Inspect `.github/workflows/secret-scanning.yml` before describing CI coverage. A local build cannot attest deployment.

## Security and completion

Record command, revision, result, untested boundary and reviewer. Require an independent security review for a changed trust boundary. Redact operational evidence. Deployments, production migrations, restores and live billing actions need owner authorization for the target.

If a gate fails, retain the last working release, record the failing observation and recovery owner, and keep dependent release steps pending. Close an item only against its acceptance evidence or an owner-accepted applicability decision.
