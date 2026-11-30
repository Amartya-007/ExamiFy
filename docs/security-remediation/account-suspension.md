# Account suspension

An active account can use the application normally. An administrator can suspend or reactivate another account. A suspended account can authenticate with its usual method and reaches `/account-restricted`. The same restrictions apply to sessions issued before suspension and to refreshed sessions.

| Operation                                                 | Suspended account |
| --------------------------------------------------------- | ----------------- |
| Dashboard, settings, and administrative access            | Denied            |
| Creating, starting, or retaking an interview              | Denied            |
| Voice session creation and AI credit consumption          | Denied            |
| Profile, preference, and password changes through ExamiFy | Denied            |
| New credit purchases and subscriptions                    | Denied            |
| Viewing and downloading its own historical receipts       | Allowed           |
| Cancelling its own existing subscriptions                 | Allowed           |
| Deleting its own account after recent sign-in             | Allowed           |
| Signing out                                               | Allowed           |

Session authorization uses the authenticated Supabase user ID and the current status in `billing_accounts`. Normal APIs return `403 ACCOUNT_SUSPENDED`. Protected pages direct suspended users to the account page. The callback uses the same account status for password recovery, email confirmation, and OAuth exchanges. Supabase identity remains available to support the limited account operations. Account status checks run again after a session refresh, and database policies enforce status on authenticated reads and writes.

Receipt and cancellation operations scope every lookup to the authenticated owner. The restricted account page shows historical receipts and subscriptions eligible for cancellation. The ordinary billing and settings APIs require an active account. The account-deletion flow keeps its recent-sign-in requirement and must confirm that recurring charges have stopped before deleting the user.

Suspension preserves account data, credits, and billing records. Payables already issued and provider payment callbacks continue according to the billing rules. Suspension does not itself cancel a subscription. An already-connected LiveKit room remains subject to its normal worker limits. Reactivation restores normal access on the next authorized request.
