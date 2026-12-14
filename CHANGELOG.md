# Changelog

## Unreleased · based on 068fcfc

- Added token-fenced webhook and reconciliation claims, exact admin plan counts, cursor support, restore rehearsal and real PostgreSQL contention checks.
- Added provider spend reservations, per-owner and global limits, provider cooldown, metered fallback, bounded voice history and an audited AI pause. Text and voice require an approved production policy.
- Added TOTP setup and challenge, stronger read policies for enrolled accounts, bounded JSON, export controls, recovery screens, public metadata and optional homepage performance measurement.
- Added request correlation, private dependency checks, operations and AI summaries, checkout rollout controls, local browser and load checks, CI gates and opt-in uptime monitoring.
- Updated transitive package locks in both runtimes. Added project skill routing and readiness runbooks.
- Integrated the voice credit window and encrypted interview fields. Added guarded backfill, full key-reference checks and isolated encrypted recovery.

Apply the six additive migrations since 068fcfc through 20261214010000 in order after recovery checks. Coordinate worker and web revisions. See [rollout](docs/operations/DEPLOYMENT.md) and [open gates](docs/production-readiness/FINAL_REPORT.md). No release tag or publication.
