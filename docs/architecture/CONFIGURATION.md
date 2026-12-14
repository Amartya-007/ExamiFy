# Configuration ownership

Use the [environment inventory](../operations/ENVIRONMENT_VARIABLES.md). Runtime inputs are service-specific. Build the web app with the intended public values. Keep private options out of client imports, props, telemetry and screenshots.

| Authority | Responsibility | Failure policy |
| --- | --- | --- |
| package manifests and lockfiles | Release version, supported runtime, dependency graph | Reproduce both installs before promotion. Bind web SHA to worker image and schema prefix. |
| lib/operations.ts | Zod options for runtime, release, checkout, alert thresholds, MFA, logs, DB and payment retries | Parse at module load. Invalid names are reported without their values. Restart or redeploy to apply changes. |
| instrumentation.ts and lib/env.ts | Next startup and required service inputs | Production on Vercel requires core Supabase fields and credential-free HTTPS origins. Other hosts must run equivalent release checks. Some keys are validated only when used. |
| lib/public-pages.ts and lib/billing/config.ts | Public URLs, canonical metadata, catalog, credit packs, plan definitions, receipt identity | Explicitly set the public site and support mailbox. Older receipt snapshots keep their original business facts. Reconcile catalog changes with provider plans and SQL grants. |
| lib/ai-policy.ts and private Postgres state | Versioned rates, models, fallback, request sizes, deadlines, admission and audited pause | Fail closed on absent production policy, bad schema, missing price or denied RPC. [Unit conventions](../ai/AI_COST_MANAGEMENT.md). |
| lib/request-body.ts, proxy.ts and auth service | Standard JSON 256 KiB, voice option 4 MiB, separate signed webhook reader, CSP, session and factor rules | Reject oversize or malformed input. Test provider expiry, refresh and recovery settings on staging. |
| vercel.json and billing job RPCs | UTC schedule, exclusive claims and persisted offsets | No independent queue configuration. Reconcile before replay. |
| Supabase project, SMTP and worker host | Recovery tier, retention, session policy, sender, dispatch capacity and secret versions | Owner records region, plan and actual values in a restricted configuration register. Check drift before each promotion. |

No public response TTL applies to private data. Use the [cache policy](SYSTEM_ARCHITECTURE.md). Database-backed usage and role rules stay in migrations. Change rules through a reviewed, compatible expansion and test the prior data path. Never expose a generic admin setting editor. Approve the value, deploy to isolated staging, verify normal and denial cases, record the revision and revert through the prior configuration if needed.
