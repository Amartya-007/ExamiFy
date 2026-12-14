# Examify system architecture

```mermaid
flowchart LR
    B[Browser] -->|HTTPS and cookies| N[Next.js proxy and App Router]
    N -->|user session| S[Supabase Auth and Data API]
    N -->|privileged server only| P[Postgres RPCs and RLS]
    S --> P
    N -->|approved text attempts| A[OpenAI or Gemini]
    B <-->|scoped room token| L[LiveKit]
    L <--> W[Node voice worker]
    W -->|private callback| N
    W -->|admitted realtime job| A
    N -->|orders and verification| R[Razorpay]
    R -->|signed events| N
    C[Scheduled reconciliation] -->|bearer| N
```

Next.js 16.4.6 and React 19.3.1 serve pages, server actions and HTTP routes. The proxy handles session refresh and nonce headers. Each sensitive entry point rechecks identity, current account, permission and target. A browser never chooses the trusted owner, price or credit movement. Privileged database calls bypass user policies and need explicit authorization. See [security model](../security/THREAT_MODEL.md).

The worker runs independently of web request lifetimes. Room identity and authenticated callbacks join it to the web-owned attempt. Provider credentials stay with their consuming service. See [AI lifecycle](AI_ARCHITECTURE.md). Payment settlement stays available while checkout or AI admission is paused. [Billing](../billing/BILLING_ARCHITECTURE.md) and [database](DATABASE_ARCHITECTURE.md) cover claims, constraints and recovery.

## Caching and capacity decisions

- Serve content-hashed Next static assets through the host CDN. A rebuild changes asset URLs. Keep previous assets reachable during a rolling release. Change filenames or revalidate mutable public assets on replacement. Verify response headers on the actual domain.
- Keep nonce HTML, session responses, exports, role decisions, signed callbacks and balances out of shared caches. Refresh from the database after writes. Switch accounts in the same browser and compare cache headers, navigation and back/forward history during staging. Owner-scoped completed artifacts can be reused through the normal access checks. Shared model-response caching would cross ownership and billing boundaries.
- The server uses HTTPS to the Data API. Keep reconciliation checkpoints in Postgres and retry signed deliveries through Razorpay. A separate broker adds operational cost and a second recovery path. Revisit if failures exceed one schedule window or processing regularly approaches the execution deadline. Preserve idempotency and fencing during any transition.
- Scale web and workers separately. Compare active rooms, dispatch delay, provider saturation, Data API latency and connection headroom under authorized staged traffic. Reduce admission first if queues grow. Add capacity only with cost approval. Local [measurements](../production-readiness/FINAL_REPORT.md) cover anonymous traffic only.

See [configuration](CONFIGURATION.md), [operations](../operations/MONITORING.md) and [release gates](../operations/DEPLOYMENT.md).
