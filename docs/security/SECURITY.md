# Examify security guide

This guide covers the web and worker changes based on `068fcfc`. Use the [readiness tracker](../production-readiness/TRACKER.md) for release status and the [security remediation tracker](../security-remediation/task-tracker.md) for prior findings. The [threat model](THREAT_MODEL.md) explains which controls depend on the deployment, and the [cryptography guide](CRYPTOGRAPHY.md) documents AES-256-GCM field encryption, AAD bindings, key rotation, and secret lifecycle management.

## Signing in and controlling access

Supabase Auth handles passwords and identity verification. Examify never needs a local password hash. Keep entered passwords, temporary passwords, invite URLs and authentication responses out of logs, tickets, model prompts and audit records. Check the project's [password policy](https://supabase.com/docs/guides/auth/password-security) and [session settings](https://supabase.com/docs/guides/auth/sessions) before release.

1. In the intended Supabase project, verify Authentication → URL Configuration against the exact HTTPS `APP_URL` and the allowed `/auth/callback` URL. Test invitation, password reset and sign-in from the same browser with an isolated account. The Google sign-in route requests no extra scopes. Check actual consent and redirect URIs in the provider console.
2. Verify the project’s access token lifetime, refresh rotation, reuse interval, inactivity timeout and maximum session lifetime. Record actual values and any plan limitations. Check successful refresh, expired and revoked sessions, and the period during which an issued JWT may remain usable. A successful sign-out call alone cannot prove immediate invalidation of issued tokens.
3. `proxy.ts` refreshes Supabase cookies. `lib/db.ts` uses HTTP-only cookies, marked secure on HTTPS. `lib/http.ts` verifies identity and reads current status and permissions through `account_access`. Missing account state blocks access. Suspended users retain receipt access, cancellation and account deletion after any required challenge. They may also sign out. See [SEC-008](../security-remediation/account-suspension.md).
4. Check each [staff role and permission](../admin-access.md) with allowed, absent, wrong-target, suspended and last-admin fixtures. Enforce every operation in the handler or action, including background work triggered by UI actions. Actor permissions do not imply permission over every target. The service client in `lib/db.ts` can bypass RLS. Restrict its use to explicit server-side queries and guarded RPCs.

## Authenticator rollout and recovery · PR-058

The application supports [Supabase TOTP](https://supabase.com/docs/guides/auth/auth-mfa/totp). The local Auth configuration enables enrollment and verification. Hosted settings require separate verification.

1. Check Authentication → Multi-Factor Authentication for the target project. In an isolated staging project, verify the migration `20261213063126_mfa_assurance.sql` and the privileges of the owner of `private.current_account_active()` on `auth.mfa_factors`. Check that anonymous users cannot call the helper. Test old, newly issued and refreshed tokens through the Data API. Existing restrictive policies on six tables require AAL2 for accounts with a verified factor.
2. Sign in and open **Settings → Security → Manage authenticator** within ten minutes. Scan the QR image or enter the setup key, back up the authenticator securely and verify a six-digit code. Confirm that an interrupted setup can be restarted and a wrong code leaves protected routes inaccessible. Never capture the QR image, setup key or code in evidence.
3. With an enrolled account, verify that a fresh AAL1 session goes to `/auth/mfa` and that protected API calls return 403 with `MFA_REQUIRED`. Verify normal access after challenge, plus the password reset continuation. Test a second staff account and a recovery drill before enabling `REQUIRE_ADMIN_MFA=true`. This web setting defaults to false. When enabled it also requires enrollment for active accounts with `admin.access`. It does not change database grants or provider-level enrollment policy for accounts without a verified factor.
4. For optional removal, start with an AAL2 session, select the verified authenticator and enter a fresh code. The server rechecks ownership, verifies the code, removes the factor and requests global sign-out. A mandatory staff account cannot remove its factor through this route. If sign-out fails after removal, treat revocation as incomplete and involve the identity administrator.
5. For a lost device, recover from the authenticator backup first. Otherwise contact support through `/contact`. Do not disclose any codes. There is no support bypass in the web application. Until the owner approves an identity verification process, escalate lost-factor requests without changing access. For an approved recovery, the identity administrator must verify the requester independently, protect staff privileges and the last active administrator, revoke sessions and account for JWT expiry before removing the lost factor through authorized Supabase administration. Require immediate re-enrollment and verify protected access again. Record only the case reference, approvers, time and outcome in a restricted log.

## Requests, rendering and failure handling · PR-039–040, PR-048–053, PR-059–060

- The `endpoint` wrapper requires the configured origin for cookie-bearing writes and rejects cross-site writes. It does not enable credentialed CORS. Provider requests without browser cookies need their own signature or bearer credential. Server Actions use the framework’s request checks plus application-level authorization.
- `lib/request-body.ts` bounds JSON objects by bytes while reading the stream. Ordinary requests allow 256 KiB and the internal voice callback allows 4 MiB. `lib/billing/webhook-body.ts` preserves up to 256 KiB of exact bytes for Razorpay HMAC verification. Check malformed, oversized, invalid signature and duplicate deliveries. See [SEC-010 and SEC-011](../security-remediation/task-tracker.md).
- Validate route input with schemas, pass values to typed query methods or RPC arguments, and keep table names, selected columns and sort keys server-owned. Profile photos accept credential-free HTTPS URLs or bounded JPEG, PNG and WebP data with format checks. These checks do not fully decode images. A remote image can disclose a visitor’s IP address to its host. The profile validator performs no server download.
- `next.config.ts` sets baseline browser headers. `proxy.ts` creates per-request nonces for matched document routes and starts the fuller policy in report-only mode. Test sign-in, invite fragments, authenticator images, voice, checkout and receipts on staging before setting `CSP_ENFORCE=true`. Check the actual deployment headers, including any CDN changes.
- Use the same missing-page guidance for absent and inaccessible resources. Sign-in callback failures negotiate browser HTML or JSON while retaining the failure status. Route error boundaries offer a fresh render. A separate document handles root layout failure. They omit exception text and arbitrary digests. Streaming responses can already have sent a success status when rendering fails. Check the UI and the server event separately.

## Download, deletion and browser storage · PR-084–088

**Download my data** in Security settings streams a private JSON attachment from `/api/settings/export`. The route derives the owner from the current session, ignores requested owner IDs and filters and checks each collection. Billing reads use a service client. Nested reports and refunds are joined through the owner’s attempts and payments. It exports account details, profile, preferences, owned interview sets, attempts, feedback, payments, refunds and subscriptions. It omits authentication factors, service metadata and internal audit records. No server file or reusable download token is created. The downloaded copy remains under the user’s control. On interruption, discard incomplete JSON and retry. Concurrent changes can span pages because this is a live export.

Account deletion requires recent authentication. The service checks the deletion lease, open billing work and provider cancellation before deleting the identity. Verify historical subscriptions and retained payment snapshots using isolated fixtures. Financial retention and legal policy require owner sign-off. See [SEC-002 and SEC-012](../security-remediation/task-tracker.md).

| Browser state | Purpose and lifetime |
| --- | --- |
| Supabase auth and flow cookies | Session and sign-in continuity. Inspect attributes and expiry on the deployed origin. |
| Theme and `examify:prefs` in local storage | Appearance and device choices persist in the browser until changed or cleared. |
| `examify:admin-credit:…` in session storage | Adjustment reason, amount and request ID support an uncertain retry in the same tab. Success clears the entry. Keep personal data out of reasons. |
| `examify-performance-v1` in local storage | Only an explicit yes loads Speed Insights on the home page. Missing or blocked storage leaves it off. The footer toggle withdraws consent and reloads the page. |

Test consent in a clean browser. Check for no optional requests before opting in, then inspect the accepted event and repeat after withdrawal, including another tab. `lib/public-pages.ts` drops non-home events and strips query strings and fragments. Confirm actual vendor traffic, retention, third-party checkout storage and the [privacy page](../../app/(legal)/privacy/page.tsx) with the owner before release.

## Local checks and release gates

Run from the repository root with synthetic inputs.

```sh
node --import tsx --test tests/rbac.test.ts tests/account-access.test.ts tests/admin-users.test.ts tests/mfa-db.test.ts tests/security-ux.test.ts tests/error-pages.test.ts
npm audit --audit-level=high
npm --prefix agent audit --audit-level=high
```

On 2026-12-13 the focused command passed 47 tests with no skips, including mocked Auth and REST calls, migrated PGlite role checks and React static rendering. The four rendering tests passed again after the home link changed. These checks leave deployed cookies, provider configuration, assistive technology, lost-device recovery and hosted RLS verification open. Require an independent review of the final diff and denial cases before release.

Keep web, worker, webhook, cron and database secrets separate. When exposure is suspected, restrict access, identify affected services, replace the affected credential in each consumer and verify both service recovery and rejection of the old credential. Keep logs restricted and check provider usage separately. Do not paste live credentials or private exports into reports.
