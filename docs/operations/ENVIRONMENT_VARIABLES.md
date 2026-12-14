# Environment inventory

Start from [web](../../.env.example) and [worker](../../agent/.env.example) templates. A service entry applies in every environment using that feature unless qualified. Only NEXT_PUBLIC values are client safe. Store private material separately per target in the host secret manager. Examples marked private, blank or placeholder require substitution. Never use the example domain as a real provider endpoint.

| Variable | Scope and requirement | Purpose and safe example |
| --- | --- | --- |
| APP_URL | Web required, worker for voice | Same canonical origin for callbacks, local http://localhost:3000 |
| NEXT_PUBLIC_SITE_URL | Web release required | Canonical and receipt website, https://example.test |
| NEXT_PUBLIC_BILLING_SUPPORT_EMAIL | Web release required | Public support, help@example.test |
| NEXT_PUBLIC_SUPABASE_URL | Web required | Project origin, https://project.example.test |
| NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY | Web required | Browser project identifier, placeholder |
| SUPABASE_SECRET_KEY | Web required | Privileged Data API, private |
| OPENAI_API_KEY | Web or worker when enabled | OpenAI account, private |
| GEMINI_API_KEY | Web or worker when enabled | Gemini account, private |
| OPENAI_TEXT_MODEL | Web local optional | Local text override, gpt-4.1-mini |
| GEMINI_TEXT_MODEL | Web local optional | Local text override, gemini-3.1-flash-lite |
| AI_POLICY_JSON | Web production AI required | Approved versioned [policy](../ai/AI_COST_MANAGEMENT.md), blank blocks production AI |
| LIVEKIT_AGENT_NAME | Both optional | Matching dispatch name, examify-interviewer |
| LIVEKIT_URL | Both for voice | Room endpoint, wss://voice.example.test |
| LIVEKIT_API_KEY | Both for voice | Private project identifier |
| LIVEKIT_API_SECRET | Both for voice | Private room credential |
| AGENT_CALLBACK_SECRET | Both for voice | Same private random callback credential on each side |
| VOICE_AI_PROVIDER | Worker for explicit routing | openai or gemini |
| OPENAI_REALTIME_MODEL | Worker for OpenAI | Match web voice policy, gpt-realtime |
| GEMINI_REALTIME_MODEL | Worker for Gemini | Match web voice policy, gemini-3.8-live |
| RAZORPAY_KEY_ID | Web billing | Server account identifier, Test Mode placeholder |
| NEXT_PUBLIC_RAZORPAY_KEY_ID | Web checkout | Same public key ID as server, placeholder |
| RAZORPAY_KEY_SECRET | Web billing | Private API credential |
| RAZORPAY_WEBHOOK_SECRET | Web events | Independent private signing credential |
| RAZORPAY_PLAN_PRO_MONTH | Web monthly INR | Matching Test Mode plan identifier |
| RAZORPAY_PLAN_PRO_YEAR | Web yearly INR | Matching Test Mode plan identifier |
| RAZORPAY_PLAN_PRO_MONTH_USD | Web optional | Blank until USD enabled |
| RAZORPAY_PLAN_PRO_YEAR_USD | Web optional | Blank until USD enabled |
| CRON_SECRET | Web scheduled billing | Independent private random bearer |
| READINESS_SECRET | Web optional protected probe | Independent private random bearer, blank denies all |
| EXAMIFY_CRYPTO_PROVIDER | Web optional | env (default) |
| EXAMIFY_DATA_ACTIVE_KID | Web production required | Active key ID in keyring, e.g. v1 |
| EXAMIFY_DATA_KEYRING_JSON | Web production required | Private JSON map of kid to 32-byte base64 AES-256-GCM key; never in worker |
| EXAMIFY_BLIND_INDEX_ACTIVE_KID | Web optional | Active HMAC blind index key ID, e.g. b1 |
| EXAMIFY_BLIND_INDEX_KEYRING_JSON | Web optional | Private JSON map of kid to 32-byte base64 HMAC key; distinct from data keys |
| CSP_ENFORCE | Web optional | false for compatibility rehearsal, then true after checks |
| REQUIRE_ADMIN_MFA | Web optional | false until staff enrollment and recovery tested |
| CHECKOUT_PAUSED | Web optional | true during release hold, defaults false |
| CHECKOUT_PILOT_IDS | Web optional | Comma-separated approved UUIDs, maximum 100. Blank permits all otherwise eligible accounts |
| DB_TIMEOUT_MS | Web optional | 15000 per Data API or auth request |
| PAYMENT_TIMEOUT_MS | Web optional | 20000 per payment API request within outer deadline |
| PAYMENT_RETRY_BASE_MS | Web optional | 300 for retry jitter |
| PAYMENT_RETRY_LIMIT | Web optional | 2 additional eligible read attempts, maximum 4 |
| LOG_SUCCESSFUL_REQUESTS | Web optional | false, enable briefly to measure success latency |
| WEBHOOK_ALERT_MINUTES | Web optional | 15 for delayed events |
| RECONCILE_ALERT_HOURS | Web optional | 26 for last reconciliation start |
| VERCEL_ENV | Vercel supplied | preview or production |
| VERCEL_GIT_COMMIT_SHA | Vercel supplied | Release revision, abbreviated for display |
| NODE_ENV | Runtime supplied | production for production server and worker |
| MONITOR_ORIGIN | GitHub Actions variable optional | Approved HTTPS origin without trailing slash, https://example.test |
| BROWSER_CHANNEL | Local browser tooling optional | chrome |
| BETTERLEAKS_BIN | Local scan tooling optional | Path to verified scanner executable |
| NEXT_TELEMETRY_DISABLED | CI optional | 1 disables framework telemetry |

Use separate keys and isolated projects across development, preview, staging and production. Do not inject production credentials into fork checks or automatic previews. Track steward, last validation and rotation dates privately. Rebuild for public changes. Verify webhook and callback pairings before retiring prior settings. For dual-key transitions follow the provider's documented rotation procedure. Keep billing and AI independently pausable.
