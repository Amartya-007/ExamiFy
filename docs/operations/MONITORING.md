# Monitoring and response

GET /api/health verifies public web liveness. GET /api/health/ready requires a separate READINESS_SECRET bearer. It requires a valid web data keyring and probes the service client's account_access projection with a zero-row read and a three-second abort signal. Expect 401 without authorization and 503 on dependency failure. Neither probe proves payment settlement, email delivery or worker capacity.

GitHub → Settings → Secrets and variables → Actions → Variables can set MONITOR_ORIGIN to the approved HTTPS origin. [Public uptime](../../.github/workflows/uptime.yml) makes two bounded attempts at minutes 7 and 37 UTC each hour. Dispatch manually, subscribe the on-call owner to failed runs and rehearse a failure on an isolated target. Without a value it skips. [Scheduled Actions](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule) can be delayed. Check for missed runs. This low-frequency check cannot detect every short outage. Use an authorized private monitor for readiness and keep the bearer out of public probes.

For web errors inspect the host logs using service, event, module, status, revision and generated request ID. The API returns x-request-id for wrapped responses. Framework error events are separate observations, with no end-to-end timer. Successful request logging defaults off. Use host metrics for denominators. Restrict log access and retention. Never collect headers, messages, model prompts, transcripts or provider payloads. Verify the host and worker log sinks separately.

## Proposed initial alerts

Only the reconciliation and webhook age thresholds feed the admin summary directly. Configure and rehearse notification rules with the approved operator before launch. No pager was connected. Send urgent alerts to the on-call lead, assign a named backup, escalate unacknowledged urgent alerts after ten minutes and deduplicate by service and incident.

| Signal and initial trigger | Owner and first action |
| --- | --- |
| Public probe fails twice, private readiness fails twice or two schedules missed | Operations checks deployment and Supabase reachability. Open incident. |
| 5xx above 2% over five minutes with at least 50 responses or sign-in p95 above 2 s for ten minutes | Web compares release and module, checks provider health and considers rollback. |
| Any duplicate entitlement or captured payment with no settlement after 15 min | Billing pauses new purchases and reconciles ledger against provider. |
| Payment failures exceed 10% of 20 attempts in 15 min | Billing checks mode, plans, capture state and provider notices. |
| Delayed webhook beyond WEBHOOK_ALERT_MINUTES or repeated signature failures | Billing inspects delivery history and signing configuration. Never bypass verification. |
| Unfinished job past lease, failed run, missing run or last start older than RECONCILE_ALERT_HOURS | Operations checks schedule, checkpoint and backlog. Resume through the normal runner. |
| Dispatch waits exceed 30 s for five minutes or room backlog grows for two checks | Voice owner checks worker capacity and quota before accepting more calls. |
| AI reaches 80% of approved daily or monthly limit, anomalous spend, or repeated timeouts and throttles | AI owner compares provider usage, estimates and holds. Pause admissions on unexplained differences. |
| Data API failures, pool use above 80% for ten minutes, missed backup or low storage | Database owner checks query plans, capacity and last restorable point. |
| Privilege anomaly, unexpected export access or a burst of auth denials | Security preserves redacted evidence and checks role, session and factor changes. |
| Certificate expires within 14 days or mail authentication fails | Domain owner checks validation and sender records. |

Use the gated admin overview, payment and audit views alongside host metrics. Treat an unavailable panel as unknown. Follow the [incident procedure](INCIDENT_RESPONSE.md).
