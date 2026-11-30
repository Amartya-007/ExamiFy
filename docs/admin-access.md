# Examify staff access

## Account and role inventory

Supabase Auth owns identities and credentials. Every new identity starts with User, including email registrations and first-time Google sign-ins. The role assignment is the foreign key on the existing billing account. Account origin (customer or staff) is tracked separately. An inactive custom role confers no permissions. Account suspension continues to allow the existing receipt, subscription cancellation and account deletion flows.

| Initial role | Access |
| --- | --- |
| Super Admin | All current permissions, including Super Admin succession and configuration of department system roles |
| Admin | All current operational permissions, including management of custom roles |
| HR | Staff directory and eligible staff profile names |
| Employee | Ordinary signed-in app features |
| Support | User directory and per-user subscription history |
| Finance | Payments and pricing, with subscription read permission |
| User | Ordinary signed-in app features |

| Module | Permission identifiers |
| --- | --- |
| Panel | `admin.access` |
| Directory and invitations | `users.view`, `users.create`, `users.update`, `users.block`, `users.delete`, `users.invite` |
| Employee directory | `employees.view`, `employees.manage` |
| Roles and delegation | `roles.view`, `roles.create`, `roles.update`, `roles.delete`, `roles.assign`, `permissions.manage` |
| Billing and credits | `billing.view`, `payments.view`, `credits.manage`, `billing.reconcile` |
| Subscriptions | `subscriptions.view`, `subscriptions.cancel` |
| Account audit and activity | `audit.view`, `analytics.view` |

The combined analytics and revenue dashboard requires both analytics and billing read access. A directory reader needs the corresponding module permission for financial records, subscriptions, audit history and interview activity. The HR directory is restricted to staff. Refund processing remains part of the existing Razorpay event workflow.

## Staff onboarding

1. Open **Admin → Users → Add user**. Enter the staff member’s name and email, select a role and account status, and optionally supply their employee ID and department.
2. The server records the invitation intent and validates the administrator’s current permissions. Supabase sends its setup email. The database binds the new identity to the short-lived invitation and checks the grant again when Supabase marks it invited.
3. The recipient opens the email and chooses their password. Pending invitations can be resent from the account details. Existing accounts use their own recovery or settings flow.

Custom roles start with an empty permission selection. Staff need `admin.access` plus permissions for the specific modules they use. Assignment is limited to roles whose permissions the actor holds. The User, Admin and Super Admin definitions are protected. A Super Admin can edit the other seeded roles. Custom roles can be deactivated while assigned. Deletion requires removing assignments and allowing outstanding invitation reservations to expire.

## Database and rollout

Apply the additive `20261130130000_centralized_rbac.sql` migration after `20261130120000_admin_user_controls.sql` and before switching application traffic to the new release. Coordinate this cutover with the application deployment because the old application assumes only two role values. Confirm a restorable backup and confirm the intended initial Super Admin before a hosted rollout.

The oldest active legacy administrator without a deletion lease or an unaccepted invitation becomes Super Admin, with identity UUID as the tie-breaker. Other legacy administrators retain Admin and their current account status. No public registration bootstraps a Super Admin. For an installation with no eligible active legacy administrator, a trusted database operator can bootstrap a verified account in the SQL editor using its confirmed identity UUID:

```sql
BEGIN;
SELECT pg_advisory_xact_lock(710031);
WITH promoted AS (
  UPDATE public.billing_accounts b SET role='super_admin', account_type='staff'
  FROM auth.users u
  WHERE b.owner_id=u.id AND u.id='<verified staff UUID>'::uuid
    AND u.email_confirmed_at IS NOT NULL AND b.status='active' AND b.deletion_token IS NULL
    AND NOT EXISTS (SELECT FROM public.billing_accounts WHERE role='super_admin' AND status='active')
  RETURNING b.owner_id
)
INSERT INTO public.admin_audit_log(affected_user_id,action,reason,new_state,result)
SELECT owner_id,'role.assign','Trusted operator bootstrap',jsonb_build_object('role','super_admin'),'success' FROM promoted
RETURNING affected_user_id;
COMMIT;
```

Retain the existing Supabase redirect allowlist entry for the application’s `/auth/callback`. The callback forwards fragment-based setup links to `/auth/accept-invite`. Verify the hosted site URL, SMTP sender and Google provider in the target environment.

## Enforcement and history

API handlers authenticate the Supabase identity and read its current effective permissions from `account_access` on each request. Protected pages check the same permissions. Database grants and RLS restrict direct browser access to administrative tables, views and RPCs. Account and role changes serialize delegation decisions, check the actor and target, and commit their audit entry in the same transaction. Service credentials remain server-side.

`admin_audit_log` also holds assignment history. Filter on an account and `role.assign` for previous and new assignments. Role changes retain before-and-after definitions, including grants. Credit adjustments write their before-and-after balance event in the same transaction as the ledger grant. Deletion preserves the audit identifiers and the existing financial retention workflow. The last active Super Admin guard also runs when a self-service deletion lease starts, before provider cancellation.
