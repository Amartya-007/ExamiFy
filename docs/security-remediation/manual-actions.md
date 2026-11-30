# Owner actions before release

## Credential rotation and repository access

1. Open the [Google AI Studio API key page](https://aistudio.google.com/app/apikey). Select the Google Cloud project used for ExamiFy and create a replacement Gemini key restricted to the Gemini API.
2. Replace `GEMINI_API_KEY` in the ignored web `.env`, the worker's actual runtime environment and any ignored worker `.env` or `.env.local` you use. Set the same replacement in the web and worker deployment secret stores for the corresponding environment. Keep it server-side.
3. Use a synthetic account in staging to check both Gemini text output and the configured voice provider. Force or select the Gemini code path for each check so an OpenAI fallback cannot hide a failed rotation.
4. Revoke the exposed key promptly after replacement. Revoke it immediately if you suspect misuse. Review API usage and Cloud Billing for unexpected activity. Record only the rotation date, project and success of the checks.
5. Keep local checkpoint cleanup separate from rotation. The old key was reachable in local Codex refs. Confirm which chats and recovery data rely on those refs, back up anything you need in a restricted location, and have the owner approve cleanup through the supported Codex/Git workflow. Scan branch, tag, remote-tracking and checkpoint refs again after any cleanup. The prior inspection found no confirmed remote exposure.

## Staging configuration

1. Set separate staging and production credentials for Supabase, Razorpay, LiveKit and the AI providers. Keep `SUPABASE_SECRET_KEY`, `OPENAI_API_KEY`, `LIVEKIT_API_SECRET`, `AGENT_CALLBACK_SECRET`, `GEMINI_API_KEY`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, and `CRON_SECRET` server-side. Configure matching callback secrets on the web and worker.
2. Generate a unique `CRON_SECRET` for each deployment in its secret manager. For a local PowerShell session, `[Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32))` generates a value. Store the generated value privately.
3. In a dedicated Razorpay Test Mode account, create recurring plans that exactly match the application's configured currency, interval and amount. Set the corresponding `RAZORPAY_PLAN_PRO_*` IDs. Configure the signing secret and events for the staging webhook and use only synthetic billing data.
4. Reconcile historical subscriptions against the Razorpay inventory before enabling account deletion in the target deployment. For an unresolved creating slot, match the provider subscription to its checkout token, owner and product. Legacy rows may require operator verification of the owner note and creation time. Attach the confirmed provider ID through the reviewed operational procedure. Close a slot only after confirming no provider subscription was created or that its state is terminal. A missing lookup is insufficient.
5. Confirm an appropriate Supabase backup or restore point. Verify target history before applying pending migrations in order. Check that Supabase Auth can delete a synthetic account through the guarded deletion flow on staging.
6. Set a verified support and privacy contact in `NEXT_PUBLIC_BILLING_SUPPORT_EMAIL`. Confirm the project's refund terms, applicable age and jurisdiction terms, financial-record retention period, and provider-side retention. Review the two audio fixtures and any personal operational details before publishing.
7. Exercise browser flows under report-only CSP and then with `CSP_ENFORCE=true` on staging. Confirm Razorpay iframe and payment flow, OAuth and password recovery, LiveKit audio and local camera preview, receipt links, PDF downloads and page navigation. Check headers from the actual host before enabling enforcement in production.

Review owner-detached captured pack payments in staging. Reconcile the provider payment to the retained order and follow the operator-approved accounting or refund process where appropriate. Verify legacy captures without a local purchase token separately.
