BEGIN;

ALTER TABLE public.billing_accounts ADD COLUMN IF NOT EXISTS suspension_reason TEXT;
ALTER TABLE public.subscriptions ADD COLUMN IF NOT EXISTS cancel_reason TEXT;
ALTER TABLE public.subscriptions ADD COLUMN IF NOT EXISTS admin_cancel_token UUID;
ALTER TABLE public.subscriptions ADD COLUMN IF NOT EXISTS admin_cancel_requested_at TIMESTAMPTZ;

-- A durable claim prevents parallel admin requests from sending duplicate provider writes.
CREATE FUNCTION public.claim_admin_subscription_cancel(
    p_owner UUID,
    p_razorpay_id TEXT,
    p_token UUID,
    p_allow_scheduled BOOLEAN DEFAULT FALSE
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    UPDATE public.subscriptions
    SET admin_cancel_token = p_token,
        admin_cancel_requested_at = clock_timestamp()
    WHERE owner_id = p_owner
      AND razorpay_id = p_razorpay_id
      AND admin_cancel_token IS NULL
      AND (p_allow_scheduled OR NOT cancel_scheduled)
      AND status NOT IN ('cancelled', 'completed', 'expired');
    RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.claim_admin_subscription_cancel(UUID, TEXT, UUID, BOOLEAN)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_admin_subscription_cancel(UUID, TEXT, UUID, BOOLEAN) TO service_role;

-- The admin list supports filtering and sorting on provider subscription state without
-- fetching every account and filtering it in the browser.
DROP FUNCTION public.admin_users(TEXT, TEXT, TEXT, TEXT, BOOLEAN, INTEGER, INTEGER, UUID);
CREATE FUNCTION public.admin_users (
    p_q      TEXT DEFAULT NULL,
    p_plan   TEXT DEFAULT 'all',
    p_status TEXT DEFAULT 'all',
    p_sort   TEXT DEFAULT 'created_at',
    p_desc   BOOLEAN DEFAULT TRUE,
    p_limit  INTEGER DEFAULT 12,
    p_offset INTEGER DEFAULT 0,
    p_id     UUID DEFAULT NULL,
    p_subscription_status TEXT DEFAULT 'all'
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
                COALESCE(b.last_active_at, u.created_at) AS last_active_at
            FROM auth.users AS u
            LEFT JOIN public.profiles AS p ON p.id = u.id
            LEFT JOIN public.billing_accounts AS b ON b.owner_id = u.id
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
          AND ($7 = 'all' OR b.subscription_status = $7)
        ORDER BY b.%I %s, b.id
        LIMIT LEAST(GREATEST($4, 1), 100) OFFSET GREATEST($5, 0)
    $q$, v_sort, CASE WHEN p_desc THEN 'DESC' ELSE 'ASC' END)
    USING p_q, p_plan, p_status, LEAST(GREATEST(p_limit, 1), 100), GREATEST(p_offset, 0), p_id, p_subscription_status;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_users(TEXT, TEXT, TEXT, TEXT, BOOLEAN, INTEGER, INTEGER, UUID, TEXT)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_users(TEXT, TEXT, TEXT, TEXT, BOOLEAN, INTEGER, INTEGER, UUID, TEXT)
    TO service_role;

CREATE TABLE public.admin_audit_log (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    admin_id UUID NOT NULL,
    affected_user_id UUID,
    action TEXT NOT NULL CHECK (action IN (
        'user.create','user.invite','user.update','user.password_set','user.block','user.unblock','user.delete','subscription.cancel'
    )),
    reason TEXT,
    previous_state JSONB,
    new_state JSONB,
    result TEXT NOT NULL CHECK (result IN ('pending','success','failure')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX admin_audit_log_user_created ON public.admin_audit_log(affected_user_id, created_at DESC);
ALTER TABLE public.admin_audit_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admin_audit_log FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.admin_audit_log TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.admin_audit_log_id_seq TO service_role;

CREATE FUNCTION private.guard_last_active_admin()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF OLD.role = 'admin' AND OLD.status = 'active'
     AND (TG_OP = 'DELETE' OR NEW.status <> 'active' OR NEW.role <> 'admin') THEN
    PERFORM pg_advisory_xact_lock(710031);
    IF (SELECT COUNT(*) FROM public.billing_accounts WHERE role='admin' AND status='active'
        AND owner_id <> OLD.owner_id) = 0 THEN
      RAISE EXCEPTION 'cannot remove the last active administrator';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.guard_last_active_admin() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER protect_last_active_admin
BEFORE UPDATE OF role,status OR DELETE ON public.billing_accounts
FOR EACH ROW EXECUTE FUNCTION private.guard_last_active_admin();

COMMIT;
