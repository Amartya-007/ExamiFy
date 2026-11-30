BEGIN;

CREATE TABLE IF NOT EXISTS public.roles (
    id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
    name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
    description text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
    system_role boolean NOT NULL DEFAULT false,
    active boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX IF NOT EXISTS roles_unique_name ON public.roles(lower(trim(name)));
CREATE TABLE IF NOT EXISTS public.permissions (id text PRIMARY KEY, module text NOT NULL);
CREATE TABLE IF NOT EXISTS public.role_permissions (
    role_id text REFERENCES public.roles(id) ON DELETE CASCADE,
    permission_id text REFERENCES public.permissions(id),
    PRIMARY KEY(role_id,permission_id)
);
INSERT INTO public.roles(id,name,description,system_role) VALUES
('super_admin','Super Admin','Manages system-wide access and succession.',true),
('admin','Admin','Manages accounts, roles and operations.',true),
('hr','HR','Manages the internal employee directory.',true),
('employee','Employee','Internal staff account.',true),
('support','Support','Reviews customer accounts and subscription history.',true),
('finance','Finance','Reviews payments, plans and subscriptions.',true),
('user','User','Public customer account.',true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.permissions VALUES
('admin.access','Administration'),('users.view','User management'),('users.create','User management'),
('users.invite','User management'),('users.update','User management'),('users.block','User management'),
('users.delete','User management'),('roles.view','Roles'),('roles.assign','Roles'),('roles.create','Roles'),
('roles.update','Roles'),('roles.delete','Roles'),('permissions.manage','Roles'),
('employees.view','Employee management'),('employees.manage','Employee management'),
('billing.view','Billing'),('credits.manage','Billing'),('billing.reconcile','Billing'),
('payments.view','Billing'),('subscriptions.view','Subscriptions'),('subscriptions.cancel','Subscriptions'),
('audit.view','Security'),('analytics.view','Analytics')
ON CONFLICT (id) DO UPDATE SET module=EXCLUDED.module;
INSERT INTO public.role_permissions
SELECT r.id,p.id FROM public.roles r CROSS JOIN public.permissions p WHERE r.id IN ('super_admin','admin')
ON CONFLICT (role_id,permission_id) DO NOTHING;
INSERT INTO public.role_permissions VALUES
('hr','admin.access'),('hr','employees.view'),('hr','employees.manage'),
('support','admin.access'),('support','users.view'),('support','subscriptions.view'),
('finance','admin.access'),('finance','billing.view'),('finance','payments.view'),('finance','subscriptions.view')
ON CONFLICT (role_id,permission_id) DO NOTHING;

DROP TRIGGER IF EXISTS protect_last_active_admin ON public.billing_accounts;
DROP FUNCTION IF EXISTS private.guard_last_active_admin();
INSERT INTO public.billing_accounts(owner_id)
SELECT id FROM auth.users
ON CONFLICT(owner_id) DO NOTHING;
ALTER TABLE public.billing_accounts DROP CONSTRAINT IF EXISTS billing_accounts_role_check;
ALTER TABLE public.billing_accounts
    ADD COLUMN IF NOT EXISTS account_type text NOT NULL DEFAULT 'customer'
        CHECK(account_type IN ('customer','staff')),
    ADD COLUMN IF NOT EXISTS employee_id text,
    ADD COLUMN IF NOT EXISTS department text;
DO $$ BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid='public.billing_accounts'::regclass AND contype='f'
          AND pg_get_constraintdef(oid)='FOREIGN KEY (role) REFERENCES roles(id)'
    ) THEN
        ALTER TABLE public.billing_accounts ADD CONSTRAINT billing_accounts_role_fkey
            FOREIGN KEY(role) REFERENCES public.roles(id);
    END IF;
END $$;
CREATE INDEX IF NOT EXISTS accounts_by_role ON public.billing_accounts(role,status);
CREATE UNIQUE INDEX IF NOT EXISTS employee_identifier ON public.billing_accounts(lower(trim(employee_id))) WHERE employee_id IS NOT NULL;
ALTER TABLE public.admin_audit_log DROP CONSTRAINT IF EXISTS admin_audit_log_action_check;
-- NULL actor is reserved for the migration and automatic account initialization.
ALTER TABLE public.admin_audit_log ALTER COLUMN admin_id DROP NOT NULL;
CREATE INDEX IF NOT EXISTS admin_role_history ON public.admin_audit_log(affected_user_id,created_at) WHERE action='role.assign';
WITH changed AS (
    UPDATE public.billing_accounts
       SET account_type='staff'
     WHERE role='admin' AND account_type IS DISTINCT FROM 'staff'
    RETURNING owner_id
)
INSERT INTO public.admin_audit_log(affected_user_id,action,reason,previous_state,new_state,result)
SELECT owner_id,'account.type.update','RBAC migration',jsonb_build_object('accountType','customer'),
       jsonb_build_object('accountType','staff'),'success'
FROM changed;
WITH candidate AS (
    SELECT b.owner_id,b.role
    FROM public.billing_accounts b
    JOIN auth.users u ON u.id=b.owner_id
    WHERE b.role='admin' AND b.status='active' AND b.deletion_token IS NULL
      AND (u.invited_at IS NULL OR u.email_confirmed_at IS NOT NULL)
      AND NOT EXISTS (
          SELECT 1 FROM public.billing_accounts active_sa
          WHERE active_sa.role='super_admin' AND active_sa.status='active'
            AND active_sa.deletion_token IS NULL
      )
    ORDER BY u.created_at,u.id
    LIMIT 1
), promoted AS (
    UPDATE public.billing_accounts b
       SET role='super_admin'
      FROM candidate c
     WHERE b.owner_id=c.owner_id
    RETURNING b.owner_id,c.role AS previous_role
)
INSERT INTO public.admin_audit_log(affected_user_id,action,reason,previous_state,new_state,result)
SELECT owner_id,'role.assign','RBAC migration',jsonb_build_object('role',previous_role),
       jsonb_build_object('role','super_admin'),'success'
FROM promoted;

CREATE OR REPLACE VIEW public.account_access WITH (security_invoker=true) AS
SELECT b.owner_id,b.status,CASE WHEN r.active AND b.deletion_token IS NULL THEN b.role ELSE '' END AS role,b.account_type, ARRAY(
    SELECT p.permission_id FROM public.role_permissions p
    WHERE p.role_id=b.role AND r.active AND b.status='active' AND b.deletion_token IS NULL
) AS permissions FROM public.billing_accounts b JOIN public.roles r ON r.id=b.role;

CREATE OR REPLACE VIEW public.role_directory WITH (security_invoker=true) AS
SELECT r.*, ARRAY(SELECT permission_id FROM public.role_permissions WHERE role_id=r.id ORDER BY permission_id) AS permissions,
    (SELECT count(*) FROM public.billing_accounts WHERE role=r.id) AS assigned
FROM public.roles r;

-- Delegation compares the complete assigned permission set, even for inactive roles.
CREATE OR REPLACE FUNCTION private.can_delegate(actor uuid, target_role text) RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT EXISTS (SELECT 1 FROM public.account_access a JOIN public.role_directory r ON r.id=target_role
 WHERE a.owner_id=actor AND 'admin.access'=ANY(a.permissions)
 AND (r.id<>'super_admin' OR a.role='super_admin')
 AND (r.id<>'admin' OR a.role IN ('admin','super_admin'))
 AND r.permissions <@ a.permissions)
$$;

CREATE OR REPLACE FUNCTION public.rbac_target(p_actor uuid,p_target uuid,p_permission text) RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM public.account_access a JOIN public.billing_accounts b ON b.owner_id=p_target
 WHERE a.owner_id=p_actor AND a.owner_id<>p_target AND p_permission=ANY(a.permissions)
 AND private.can_delegate(p_actor,b.role) AND (p_permission<>'employees.manage' OR b.account_type='staff'))
$$;

CREATE OR REPLACE FUNCTION public.target_actions(p_actor uuid,p_target uuid) RETURNS text[]
LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT ARRAY(SELECT permission FROM public.account_access a
 CROSS JOIN LATERAL unnest(a.permissions) permission
 JOIN public.billing_accounts b ON b.owner_id=p_target
 WHERE a.owner_id=p_actor AND a.owner_id<>p_target AND private.can_delegate(p_actor,b.role)
 AND (permission<>'employees.manage' OR b.account_type='staff'));
$$;
REVOKE ALL ON FUNCTION public.target_actions(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.target_actions(uuid,uuid) TO service_role;

-- Serialize changes to the active Super Admin set, including self-service deletion leases.
CREATE OR REPLACE FUNCTION private.guard_super_admin() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF OLD.role='super_admin' AND OLD.status='active' AND OLD.deletion_token IS NULL AND
   (TG_OP='DELETE' OR NEW.role<>'super_admin' OR NEW.status<>'active' OR NEW.deletion_token IS NOT NULL) THEN
   PERFORM pg_advisory_xact_lock(710031);
   IF NOT EXISTS(SELECT FROM public.billing_accounts b JOIN auth.users u ON u.id=b.owner_id WHERE b.owner_id<>OLD.owner_id AND b.role='super_admin'
       AND (u.invited_at IS NULL OR u.email_confirmed_at IS NOT NULL)
       AND status='active' AND deletion_token IS NULL) THEN
     RAISE EXCEPTION 'cannot remove the last active administrator' USING ERRCODE='23514';
   END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS protect_last_super ON public.billing_accounts;
CREATE TRIGGER protect_last_super BEFORE UPDATE OF role,status,deletion_token OR DELETE ON public.billing_accounts
FOR EACH ROW EXECUTE FUNCTION private.guard_super_admin();

CREATE TABLE IF NOT EXISTS private.staff_invitations (
    token uuid PRIMARY KEY, new_user_id uuid UNIQUE, audit_id bigint REFERENCES public.admin_audit_log(id), actor uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    email text NOT NULL, role_id text NOT NULL REFERENCES public.roles(id) ON DELETE CASCADE,
    status text NOT NULL CHECK(status IN ('active','suspended')), employee_id text, department text,
    reason text NOT NULL, expires_at timestamptz NOT NULL DEFAULT now()+interval '10 minutes'
);
ALTER TABLE public.roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.staff_invitations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.roles,public.permissions,public.role_permissions,public.role_directory,public.account_access,
 private.staff_invitations FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.roles,public.permissions,public.role_permissions,public.role_directory,public.account_access TO service_role;

CREATE OR REPLACE FUNCTION private.require_grant(actor uuid,requested text[],new_role text) RETURNS void
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM public.account_access a WHERE a.owner_id=actor
    AND (requested || ARRAY['admin.access']) <@ a.permissions)
    OR NOT EXISTS(SELECT FROM public.roles WHERE id=new_role AND active)
    OR NOT private.can_delegate(actor,new_role) THEN
   RAISE EXCEPTION 'Access denied' USING ERRCODE='42501';
 END IF;
END $$;
CREATE OR REPLACE FUNCTION public.prepare_staff_invitation(p_actor uuid,p_email text,p_role text,p_status text,
    p_employee text,p_department text,p_reason text,p_audit bigint) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE ticket uuid:=gen_random_uuid();
BEGIN
 PERFORM pg_advisory_xact_lock(710031);
 PERFORM private.require_grant(p_actor,ARRAY['users.create','users.invite','roles.assign'],p_role);
 IF EXISTS(SELECT FROM auth.users WHERE lower(email)=lower(p_email)) THEN
   RAISE EXCEPTION 'Email already registered' USING ERRCODE='23505';
 END IF;
 DELETE FROM private.staff_invitations WHERE expires_at<now();
 IF NOT EXISTS(SELECT FROM public.admin_audit_log WHERE id=p_audit AND admin_id=p_actor
    AND action='user.invite' AND result='pending') THEN RAISE EXCEPTION 'Invalid audit reference'; END IF;
 INSERT INTO private.staff_invitations(token,audit_id,actor,email,role_id,status,employee_id,department,reason)
 VALUES(ticket,p_audit,p_actor,lower(p_email),p_role,p_status,p_employee,p_department,p_reason);
 RETURN ticket;
END $$;
-- GoTrue may stamp invited_at after inserting the identity, in the same transaction.
-- Bind the opaque server ticket only at INSERT. Later user metadata changes never bind an account.
CREATE OR REPLACE FUNCTION private.apply_staff_invitation(id_arg uuid,email_address text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE ticket private.staff_invitations;
BEGIN
 DELETE FROM private.staff_invitations WHERE new_user_id=id_arg AND email=lower(email_address)
 RETURNING * INTO ticket;
 IF NOT FOUND THEN RETURN; END IF;
 PERFORM pg_advisory_xact_lock(710031);
 IF ticket.expires_at<=now() THEN RAISE EXCEPTION 'Expired invitation'; END IF;
 PERFORM private.require_grant(ticket.actor,ARRAY['users.create','users.invite','roles.assign'],ticket.role_id);
 UPDATE public.billing_accounts SET role=ticket.role_id,status=ticket.status,account_type='staff',
   employee_id=ticket.employee_id,department=ticket.department WHERE owner_id=id_arg;
 UPDATE public.admin_audit_log SET affected_user_id=id_arg,result='success',
   new_state=new_state || jsonb_build_object('invitationSent',true)
   WHERE admin_audit_log.id=ticket.audit_id;
 INSERT INTO public.admin_audit_log(admin_id,affected_user_id,action,reason,new_state,result)
 VALUES(ticket.actor,id_arg,'user.create',ticket.reason,jsonb_build_object('accountType','staff','status',ticket.status),'success');
 INSERT INTO public.admin_audit_log(admin_id,affected_user_id,action,reason,previous_state,new_state,result)
 VALUES(ticket.actor,id_arg,'role.assign',ticket.reason,jsonb_build_object('role','user'),
    jsonb_build_object('role',ticket.role_id,'status',ticket.status),'success');
END $$;
CREATE OR REPLACE FUNCTION private.create_billing_account() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
    INSERT INTO public.billing_accounts(owner_id) VALUES(NEW.id) ON CONFLICT(owner_id) DO NOTHING;
 IF NEW.raw_user_meta_data ? 'staff_invitation' THEN
    UPDATE private.staff_invitations SET new_user_id=NEW.id
    WHERE token::text=NEW.raw_user_meta_data->>'staff_invitation' AND email=lower(NEW.email)
      AND new_user_id IS NULL AND expires_at>now();
 END IF;
 IF NEW.invited_at IS NOT NULL THEN PERFORM private.apply_staff_invitation(NEW.id,NEW.email); END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION private.on_staff_invited() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 PERFORM private.apply_staff_invitation(NEW.id,NEW.email);
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS apply_staff_invitation ON auth.users;
CREATE TRIGGER apply_staff_invitation AFTER UPDATE OF invited_at ON auth.users FOR EACH ROW
WHEN (OLD.invited_at IS NULL AND NEW.invited_at IS NOT NULL) EXECUTE FUNCTION private.on_staff_invited();
REVOKE ALL ON FUNCTION private.apply_staff_invitation(uuid,text),private.on_staff_invited() FROM PUBLIC,anon,authenticated;

-- One transaction covers authorization, the account change and its history entry.
CREATE OR REPLACE FUNCTION public.change_account_access(p_actor uuid,p_target uuid,p_action text,p_value text,p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE b public.billing_accounts; perm text; previous text;
BEGIN
 PERFORM pg_advisory_xact_lock(710031);
 SELECT * INTO STRICT b FROM public.billing_accounts WHERE owner_id=p_target FOR UPDATE;
 perm:=CASE p_action WHEN 'role.assign' THEN 'roles.assign' WHEN 'user.block' THEN 'users.block'
     WHEN 'user.unblock' THEN 'users.block' WHEN 'user.update' THEN 'users.update' END;
 IF p_action='user.update' AND NOT public.rbac_target(p_actor,p_target,perm) THEN perm:='employees.manage'; END IF;
 IF NOT public.rbac_target(p_actor,p_target,perm) OR b.deletion_token IS NOT NULL THEN
    RAISE EXCEPTION 'Access denied' USING ERRCODE='42501';
 END IF;
 CASE p_action
 WHEN 'role.assign' THEN
    PERFORM private.require_grant(p_actor,ARRAY['roles.assign'],p_value);
    previous:=b.role;
    UPDATE public.billing_accounts SET role=p_value,
      account_type=CASE WHEN p_value='user' THEN account_type ELSE 'staff' END WHERE owner_id=p_target;
 WHEN 'user.update' THEN
    SELECT name INTO previous FROM public.profiles WHERE id=p_target;
    UPDATE public.profiles SET name=p_value WHERE id=p_target;
 WHEN 'user.block','user.unblock' THEN
    previous:=b.status;
    IF (p_action='user.block')<>(p_value='suspended') THEN RAISE EXCEPTION 'Invalid status'; END IF;
    UPDATE public.billing_accounts SET status=p_value,suspension_reason=CASE WHEN p_value='suspended' THEN p_reason END
      WHERE owner_id=p_target;
 ELSE RAISE EXCEPTION 'Invalid operation';
 END CASE;
 INSERT INTO public.admin_audit_log(admin_id,affected_user_id,action,reason,previous_state,new_state,result)
 VALUES(p_actor,p_target,p_action,p_reason,
   CASE WHEN p_action='role.assign' THEN jsonb_build_object('role',previous,'accountType',b.account_type)
     ELSE jsonb_build_object('value',previous) END,
   CASE WHEN p_action='role.assign' THEN jsonb_build_object('role',p_value,'accountType',
       CASE WHEN p_value='user' THEN b.account_type ELSE 'staff' END)
     ELSE jsonb_build_object('value',p_value) END,'success');
END $$;

CREATE OR REPLACE FUNCTION public.change_role(p_actor uuid,p_action text,p_id text,p_name text,p_description text,
 p_active boolean,p_permissions text[],p_reason text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE old_role public.role_directory; actor public.account_access; required text; new_id text;
BEGIN
 PERFORM pg_advisory_xact_lock(710031);
 SELECT * INTO STRICT actor FROM public.account_access WHERE owner_id=p_actor;
 required:=CASE p_action WHEN 'role.create' THEN 'roles.create' WHEN 'role.update' THEN 'roles.update' WHEN 'role.delete' THEN 'roles.delete' END;
 IF required IS NULL OR NOT ARRAY[required,'admin.access'] <@ actor.permissions THEN
   RAISE EXCEPTION 'Access denied' USING ERRCODE='42501';
 END IF;
 IF p_action<>'role.create' THEN
   SELECT * INTO STRICT old_role FROM public.role_directory WHERE id=p_id;
   IF (old_role.system_role AND (actor.role<>'super_admin' OR p_id IN ('super_admin','admin','user')
      OR p_action='role.delete' OR NOT p_active)) OR actor.role=p_id OR NOT private.can_delegate(p_actor,p_id) THEN
     RAISE EXCEPTION 'Protected role' USING ERRCODE='42501';
   END IF;
 END IF;
 IF p_action='role.delete' THEN
   IF old_role.assigned>0 OR EXISTS(SELECT FROM private.staff_invitations WHERE role_id=p_id AND expires_at>now()) THEN
      RAISE EXCEPTION 'Role in use' USING ERRCODE='23503';
   END IF;
   DELETE FROM public.roles WHERE id=p_id;
   new_id:=p_id;
 ELSE
   IF p_permissions IS NULL OR NOT p_permissions <@ actor.permissions OR
      (NOT old_role.active AND p_active AND cardinality(p_permissions)>0 AND NOT 'permissions.manage'=ANY(actor.permissions)) OR
      (NOT (coalesce(old_role.permissions,'{}') @> p_permissions AND coalesce(old_role.permissions,'{}') <@ p_permissions)
       AND NOT 'permissions.manage'=ANY(actor.permissions)) THEN
      RAISE EXCEPTION 'Permission delegation denied' USING ERRCODE='42501';
   END IF;
   IF p_action='role.create' THEN
      INSERT INTO public.roles(name,description,active) VALUES(p_name,p_description,p_active) RETURNING id INTO new_id;
   ELSE
      new_id:=p_id;
      UPDATE public.roles SET name=p_name,description=p_description,active=p_active WHERE id=p_id;
      DELETE FROM public.role_permissions WHERE role_id=p_id;
   END IF;
   INSERT INTO public.role_permissions SELECT DISTINCT new_id,unnest(p_permissions);
 END IF;
 INSERT INTO public.admin_audit_log(admin_id,action,reason,previous_state,new_state,result)
 VALUES(p_actor,p_action,p_reason,to_jsonb(old_role),(SELECT to_jsonb(r) FROM public.role_directory r WHERE r.id=new_id),'success');
 RETURN new_id;
END $$;

REVOKE ALL ON FUNCTION public.change_role(uuid,text,text,text,text,boolean,text[],text),
 public.change_account_access(uuid,uuid,text,text,text),public.prepare_staff_invitation(uuid,text,text,text,text,text,text,bigint),
 public.rbac_target(uuid,uuid,text),private.require_grant(uuid,text[],text),private.can_delegate(uuid,text),
 private.guard_super_admin() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.change_role(uuid,text,text,text,text,boolean,text[],text),
 public.change_account_access(uuid,uuid,text,text,text),public.prepare_staff_invitation(uuid,text,text,text,text,text,text,bigint),
 public.rbac_target(uuid,uuid,text),private.can_delegate(uuid,text) TO service_role;


DROP FUNCTION IF EXISTS public.admin_users(TEXT,TEXT,TEXT,TEXT,BOOLEAN,INTEGER,INTEGER,UUID,TEXT);
CREATE OR REPLACE FUNCTION public.admin_users (
    p_q      TEXT DEFAULT NULL,
    p_plan   TEXT DEFAULT 'all',
    p_status TEXT DEFAULT 'all',
    p_sort   TEXT DEFAULT 'created_at',
    p_desc   BOOLEAN DEFAULT TRUE,
    p_limit  INTEGER DEFAULT 12,
    p_offset INTEGER DEFAULT 0,
    p_id     UUID DEFAULT NULL,
    p_subscription_status TEXT DEFAULT 'all', p_role text DEFAULT NULL, p_staff_only boolean DEFAULT false
)
RETURNS TABLE (
    id                UUID,
    name              TEXT,
    email             TEXT,
    photo_url         TEXT,
    role              TEXT,
    status            TEXT,
    plan              TEXT,
    plan_status       TEXT,
    subscription_status TEXT,
    plan_renews_at    TIMESTAMPTZ,
    credits           INTEGER,
    credits_purchased INTEGER,
    credits_used      INTEGER,
    interviews        INTEGER,
    revenue_inr       INTEGER,
    created_at        TIMESTAMPTZ,
    last_active_at    TIMESTAMPTZ,
    role_name text, account_type text, employee_id text, department text,
    total             BIGINT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_sort TEXT;
BEGIN
    v_sort := CASE p_sort
        WHEN 'name' THEN 'name'
        WHEN 'email' THEN 'email'
        WHEN 'plan' THEN 'plan'
        WHEN 'status' THEN 'status'
        WHEN 'subscription_status' THEN 'subscription_status'
        WHEN 'credits' THEN 'credits'
        WHEN 'credits_purchased' THEN 'credits_purchased'
        WHEN 'credits_used' THEN 'credits_used'
        WHEN 'interviews' THEN 'interviews'
        WHEN 'revenue_inr' THEN 'revenue_inr'
        WHEN 'last_active_at' THEN 'last_active_at'
        ELSE 'created_at'
    END;

    RETURN QUERY EXECUTE format($q$
        WITH base AS (
            SELECT
                u.id,
                COALESCE(p.name, split_part(u.email, '@', 1)) AS name,
                u.email::TEXT AS email,
                p.photo_url,
                COALESCE(b.role, 'user') AS role,
                COALESCE(b.status, 'active') AS status,
                COALESCE(b.plan, 'free') AS plan,
                b.plan_status,
                CASE
                    WHEN s.cancel_scheduled THEN 'cancelled'
                    WHEN s.admin_cancel_token IS NOT NULL THEN 'pending'
                    ELSE COALESCE(s.status, 'none')
                END AS subscription_status,
                b.plan_renews_at,
                (COALESCE(g.total, 0) - COALESCE(us.used, 0) - COALESCE(us.held, 0))::INTEGER AS credits,
                COALESCE(g.purchased, 0)::INTEGER AS credits_purchased,
                COALESCE(us.used, 0)::INTEGER AS credits_used,
                COALESCE(iv.n, 0)::INTEGER AS interviews,
                COALESCE(pay.inr, 0)::INTEGER AS revenue_inr,
                u.created_at,
                COALESCE(b.last_active_at, u.created_at) AS last_active_at, r.name AS role_name, b.account_type, b.employee_id, b.department
            FROM auth.users AS u
            LEFT JOIN public.profiles AS p ON p.id = u.id
            LEFT JOIN public.billing_accounts AS b ON b.owner_id = u.id
            JOIN public.roles r ON r.id=b.role
            LEFT JOIN public.subscriptions AS s ON s.razorpay_id = b.razorpay_subscription_id
            LEFT JOIN (
                SELECT owner_id,
                       SUM(amount) AS total,
                       SUM(amount) FILTER (WHERE source IN ('pack', 'plan')) AS purchased
                FROM private.ai_credit_grants
                WHERE ($6::UUID IS NULL OR owner_id = $6)
                GROUP BY owner_id
            ) AS g ON g.owner_id = u.id
            LEFT JOIN (
                SELECT owner_id,
                       SUM(cost) FILTER (WHERE state = 'consumed') AS used,
                       SUM(cost) FILTER (WHERE state = 'reserved' AND expires_at > NOW()) AS held
                FROM public.ai_credit_usage
                WHERE ($6::UUID IS NULL OR owner_id = $6)
                GROUP BY owner_id
            ) AS us ON us.owner_id = u.id
            LEFT JOIN (
                SELECT owner_id, COUNT(*) AS n
                FROM public.interviews
                WHERE ($6::UUID IS NULL OR owner_id = $6)
                GROUP BY owner_id
            ) AS iv ON iv.owner_id = u.id
            LEFT JOIN (
                SELECT owner_id, ROUND(SUM(private.to_inr(amount, currency))) AS inr
                FROM public.payments
                WHERE status = 'captured'
                  AND ($6::UUID IS NULL OR owner_id = $6)
                GROUP BY owner_id
            ) AS pay ON pay.owner_id = u.id
            WHERE ($6::UUID IS NULL OR u.id = $6)
        )
        SELECT b.*, COUNT(*) OVER () AS total
        FROM base AS b
        WHERE ($1::TEXT IS NULL OR $1 = ''
               OR b.name ILIKE '%%' || $1 || '%%'
               OR b.email ILIKE '%%' || $1 || '%%'
               OR b.id::TEXT = $1)
          AND ($2 = 'all' OR ($2 = 'paid' AND b.plan <> 'free') OR b.plan = $2)
          AND ($3 = 'all'
               OR ($3 = 'low' AND b.credits < 10)
               OR b.status = $3)
          AND ($8 IS NULL OR b.role = $8) AND (NOT $9 OR b.account_type='staff')
          AND ($7 = 'all' OR b.subscription_status = $7)
        ORDER BY b.%I %s, b.id
        LIMIT LEAST(GREATEST($4, 1), 100) OFFSET GREATEST($5, 0)
    $q$, v_sort, CASE WHEN p_desc THEN 'DESC' ELSE 'ASC' END)
    USING p_q, p_plan, p_status, LEAST(GREATEST(p_limit, 1), 100), GREATEST(p_offset, 0), p_id, p_subscription_status, p_role, p_staff_only;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_users(TEXT, TEXT, TEXT, TEXT, BOOLEAN, INTEGER, INTEGER, UUID, TEXT, TEXT, BOOLEAN)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_users(TEXT, TEXT, TEXT, TEXT, BOOLEAN, INTEGER, INTEGER, UUID, TEXT, TEXT, BOOLEAN)
    TO service_role;

CREATE OR REPLACE FUNCTION public.adjust_admin_credits(
    p_owner UUID, p_admin UUID, p_request UUID, p_delta INTEGER, p_note TEXT
) RETURNS TEXT LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
    prior private.ai_credit_grants;
    balance_before INTEGER;
BEGIN
    PERFORM pg_advisory_xact_lock_shared(710031);
    IF NOT public.rbac_target(p_admin,p_owner,'credits.manage') THEN RETURN 'forbidden'; END IF;
    IF p_request IS NULL OR p_delta IS NULL OR p_delta = 0 OR p_delta NOT BETWEEN -100000 AND 100000
       OR p_note IS NULL OR length(btrim(p_note)) NOT BETWEEN 3 AND 200 OR p_note ~ '[[:cntrl:]]' THEN
        RETURN 'invalid';
    END IF;
    -- Serialize the same request even when two callers supply different target accounts.
    PERFORM pg_advisory_xact_lock(hashtextextended(p_request::text, 0));
    SELECT * INTO prior FROM private.ai_credit_grants
    WHERE source = 'admin' AND external_reference = p_request::text AND admin_actor IS NOT NULL;
    IF FOUND THEN
        IF prior.owner_id = p_owner AND prior.admin_actor = p_admin AND prior.amount = p_delta
           AND prior.note = btrim(p_note) || ' (admin ' || p_admin::text || ')' THEN RETURN 'applied'; END IF;
        RETURN 'conflict';
    END IF;
    -- Matches reserve_ai_credit and settle_ai_credit. Re-read the balance after acquiring it.
    PERFORM 1 FROM private.ai_credit_grants
    WHERE owner_id = p_owner AND source = 'complimentary' AND external_reference = 'signup' FOR UPDATE;
    IF NOT FOUND THEN RETURN 'missing'; END IF;
    IF p_delta < 0 AND public.ai_credit_balance(p_owner) < -p_delta THEN RETURN 'insufficient'; END IF;
    balance_before := public.ai_credit_balance(p_owner);
    INSERT INTO private.ai_credit_grants (owner_id, source, external_reference, amount, note, admin_actor)
    VALUES (p_owner, 'admin', p_request::text, p_delta, btrim(p_note) || ' (admin ' || p_admin::text || ')', p_admin);
    INSERT INTO public.admin_audit_log(admin_id,affected_user_id,action,reason,previous_state,new_state,result)
    VALUES (p_admin,p_owner,'credit.adjust',btrim(p_note),jsonb_build_object('credits',balance_before),
      jsonb_build_object('credits',balance_before+p_delta,'delta',p_delta),'success');
    RETURN 'applied';
END;
$$;

CREATE OR REPLACE FUNCTION public.begin_admin_deletion(p_actor uuid,p_owner uuid,p_token uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(710031);
 IF NOT public.rbac_target(p_actor,p_owner,'users.delete') THEN RAISE EXCEPTION 'Access denied' USING ERRCODE='42501'; END IF;
 RETURN public.begin_account_deletion(p_owner,p_token);
END $$;
CREATE OR REPLACE FUNCTION public.claim_authorized_cancel(p_actor uuid,p_owner uuid,p_razorpay_id text,p_token uuid,p_allow_scheduled boolean) RETURNS boolean
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(710031);
 IF NOT public.rbac_target(p_actor,p_owner,'subscriptions.cancel') THEN RETURN false; END IF;
 RETURN public.claim_admin_subscription_cancel(p_owner,p_razorpay_id,p_token,p_allow_scheduled);
END $$;
REVOKE ALL ON FUNCTION public.begin_admin_deletion(uuid,uuid,uuid),public.claim_authorized_cancel(uuid,uuid,text,uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.begin_admin_deletion(uuid,uuid,uuid),public.claim_authorized_cancel(uuid,uuid,text,uuid,boolean) TO service_role;
COMMIT;
