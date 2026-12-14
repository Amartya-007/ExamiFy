# Examify threat model

## Scope

This model follows the web app, Supabase Auth and PostgreSQL, the separate voice worker, payment processing, optional analytics and repository automation in the working tree based on `068fcfc`. The cases below describe what could go wrong and how to check the boundary. They do not imply that a hosted incident occurred. The [security guide](SECURITY.md) covers operating procedures and [the tracker](../production-readiness/TRACKER.md) records verification status.

The most consequential failures would give another person access to private practice data, allow unauthorized charges or credit changes, corrupt retained payment records, remove the last administrator, or allow unbounded provider spend. Treat a signed-in customer, staff member and external integration as separate actors with different permissions. Input from each can be stale, malformed or intended for a different account.

## Boundaries and data flows

```mermaid
flowchart TD
  Browser[Visitor, candidate or staff browser] -->|Pages, actions and API requests| Web[Next.js web service]
  Browser -->|Invite fragment handling| Auth[Supabase Auth]
  Web -->|Session and MFA| Auth
  Web -->|User session subject to RLS| DB[(PostgreSQL)]
  Web -->|Server credentials and guarded RPCs| DB
  Browser -->|Audio and room token| Room[LiveKit room]
  Room --> Worker[Voice worker]
  Worker -->|Authenticated attempt updates| Web
  Web -->|Question and grading context| AI[Configured AI providers]
  Worker -->|Realtime audio and context| AI
  Browser -->|Checkout| Payments[Razorpay]
  Payments -->|Signed webhooks| Web
  Web -->|Verify, cancel and reconcile| Payments
  Browser -->|Home page opt-in| Metrics[Speed Insights]
```

The web service holds privileges above those of a user session. RLS protects normal user reads, while service requests depend on the handler and database procedure checking the right actor, resource and action. The worker uses a dedicated shared credential and an attempt-specific worker identifier. The identifier alone proves no authority. Web and worker deploy separately, so compatibility and credential changes need coordination.

## Scenarios and checks

| Boundary and asset | Failure to guard against | Control in this tree | Required denial or recovery check |
| --- | --- | --- | --- |
| Browser → web, identity and session | An unrelated site initiates a state change or a signed-out session reaches private data | `lib/http.ts` checks write origins for cookie requests. `proxy.ts` refreshes cookies. `verifiedSession` checks current Auth user and account state. | Reject invalid origins, missing origin with cookies and expired credentials. Confirm private responses remain uncached. |
| Auth → web and PostgreSQL, second factor | A lower-assurance session reads data after enrollment or removes protection | `app/api/auth/mfa/route.ts` checks current factors, recent setup and fresh removal code. `private.current_account_active()` checks enrollment for restrictive policies. | Deny AAL1 after enrollment, including old JWTs. Deny foreign factors, mandatory removal and suspended setup. Recheck provider policies for direct Auth changes. |
| Staff → service client, roles and money | A suspended or demoted operator changes a protected target | `lib/rbac.ts`, server-side target checks, role RPCs and `lib/billing/admin-audit.ts` separate permissions and record sensitive changes. | Verify missing permission, forbidden target, self-change and last-admin denial. Inspect a redacted audit sample for both success and failure. |
| User → data and export, practice records | A discoverable question set or a supplied identifier reveals someone else’s answers | RLS permits finalized question sets by design. Attempts and feedback use ownership. `app/api/settings/export/route.ts` filters by the session owner and checks returned IDs. | Use two accounts with a shared set and distinct reports. Check nested refunds, wrong owner, suspension and a pending MFA challenge. |
| Browser or provider → web, payment history | A stale, duplicate or invalid event changes balances or receipt facts | `app/api/billing/webhook/route.ts` checks exact-byte HMAC, event claim and lease. `lib/billing/settle.ts` and database procedures reconcile provider facts and grants. | Reject invalid signatures and mismatched ownership, amount and currency. Confirm replay grants once, cancellation leaves credits intact and refunds remain distinct. |
| Deletion → billing and Auth, retention | Identity deletion leaves recurring charges or destroys receipt evidence | `lib/billing/account-deletion.ts` checks recent authentication, a database lease and terminal provider subscription state before deletion. | Simulate provider outage and overlapping checkout. Verify recovery and retained restricted financial records. |
| Candidate or model → worker and web, transcript and spend | A malformed turn, repeated command or stale worker changes a session or incurs extra spend | `agent/src/main.ts` requests opening admission. The internal voice handler verifies the callback bearer, validates commands and checks worker assignment. `lib/ai-spend.ts` and database procedures guard admission. | Reject a missing credential, stale worker, invalid model and exhausted budget. Check repeated completion and failed reservations with synthetic data. |
| Page content → browser and external hosts, privacy | Diagnostic text, URLs, model content or telemetry discloses private data | `lib/browser-security.ts`, React text rendering, bounded avatar validation, neutral fallbacks, `lib/telemetry.ts` and `publicVital` limit exposure. | Check private paths, URL fragments, withdrawn consent, error pages and deployment logs. Review CSP enforcement separately. |
| Repository → build and deployment, secrets | A changed dependency or build step gains production authority | Web and worker have separate lockfiles. `.github/workflows/quality.yml` requests read access, uses local configuration and runs audits and tests. A separate workflow scans secrets. | Inspect workflow permissions, install scripts, generated bundles and scan results. Verify protected environments and deployed revisions separately. |

## Assumptions that need independent verification

- The intended hosted project applies the reviewed migration prefix, grants and restrictive policies. PostgreSQL fixtures do not prove live Auth privileges, JWT claims or session revocation timing. A compromised service key remains a high-impact incident.
- Only approved operators have access to provider consoles, deployment settings and logs. A worker credential is shared across jobs. Restrict its distribution and rotate it on both services after suspected disclosure.
- The browser is trusted to protect intentionally displayed setup keys and downloaded files. A user can retain a private export after account deletion. No server-side expiry can recall those copies.
- Report-only CSP does not block all violations. Provider-side content retention, payment reconciliation, consent telemetry, incident response and administrator recovery still require staging exercises and owner decisions.

Revisit this model when changing data visibility, privileged RPCs, authentication factors, provider integrations, worker callbacks, billing settlement or release permissions. Preserve separate evidence for local tests, independent review and each deployed environment.
