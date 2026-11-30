-- =====================================================================
-- BILLING, CREDIT COSTS AND ADMIN
-- =====================================================================
-- Credits stay in private.ai_credit_grants (added) and public.ai_credit_usage
-- (spent). This migration adds per-reservation cost, purchase/admin grants,
-- payments, billing accounts and the admin reporting functions.
-- Everything here is reachable by the trusted backend (service_role) only.
-- =====================================================================
-- 01. COST PER RESERVATION AND SIGNED GRANTS
-- =====================================================================
-- Existing rows cost one credit each. New rows default to free; the
-- application passes the real cost when it reserves a voice interview.
ALTER TABLE public.ai_credit_usage
    ADD COLUMN cost INTEGER NOT NULL DEFAULT 1 CHECK (cost >= 0);
ALTER TABLE public.ai_credit_usage
    ALTER COLUMN cost SET DEFAULT 0;
ALTER TABLE private.ai_credit_grants
    ADD COLUMN note TEXT;
-- Grants may now be negative (refunds and admin deductions).
DO $$
DECLARE
    c TEXT;
BEGIN
    FOR c IN
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'private.ai_credit_grants'::regclass
          AND contype = 'c'
          AND pg_get_constraintdef(oid) LIKE '%amount > 0%'
    LOOP
        EXECUTE format('ALTER TABLE private.ai_credit_grants DROP CONSTRAINT %I', c);
    END LOOP;
END
$$;
ALTER TABLE private.ai_credit_grants
    ADD CONSTRAINT ai_credit_grants_amount_nonzero CHECK (amount <> 0);
-- =====================================================================
-- 02. BILLING ACCOUNTS
-- =====================================================================
CREATE TABLE public.billing_accounts (
    owner_id                 UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    role                     TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
    status                   TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
    plan                     TEXT NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'pro_month', 'pro_year')),
    plan_status              TEXT CHECK (plan_status IN ('active', 'cancelled', 'past_due')),
    plan_renews_at           TIMESTAMPTZ,
    razorpay_subscription_id TEXT,
    last_active_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE FUNCTION private.create_billing_account()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    INSERT INTO public.billing_accounts (owner_id)
    VALUES (NEW.id)
    ON CONFLICT (owner_id) DO NOTHING;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.create_billing_account() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER create_examify_billing_account
AFTER INSERT ON auth.users
FOR EACH ROW
EXECUTE FUNCTION private.create_billing_account();
INSERT INTO public.billing_accounts (owner_id)
SELECT id FROM auth.users
ON CONFLICT (owner_id) DO NOTHING;
-- =====================================================================
-- 03. PAYMENTS
-- =====================================================================
-- One row per Razorpay payment. The Razorpay payment id is the primary key,
-- which makes /verify and the webhooks idempotent.
CREATE TABLE public.payments (
    id                       TEXT PRIMARY KEY,
    owner_id                 UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    kind                     TEXT NOT NULL CHECK (kind IN ('pack', 'plan')),
    product_id               TEXT NOT NULL,
    amount                   INTEGER NOT NULL CHECK (amount >= 0),
    currency                 TEXT NOT NULL CHECK (currency IN ('INR', 'USD')),
    credits                  INTEGER NOT NULL CHECK (credits >= 0),
    status                   TEXT NOT NULL CHECK (status IN ('captured', 'failed', 'refunded', 'pending')),
    razorpay_order_id        TEXT,
    razorpay_subscription_id TEXT,
    method                   TEXT,
    created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX payments_owner_created ON public.payments (owner_id, created_at DESC);
CREATE INDEX payments_created ON public.payments (created_at DESC);
-- Backend-only tables.
ALTER TABLE public.billing_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.billing_accounts, public.payments FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.billing_accounts, public.payments TO service_role;
-- =====================================================================
-- 04. BALANCE AND RESERVATION WITH COST
-- =====================================================================
CREATE OR REPLACE FUNCTION public.ai_credit_balance (
    p_owner UUID
)
RETURNS INTEGER
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
    SELECT (
        COALESCE((
            SELECT SUM(amount)
            FROM private.ai_credit_grants
            WHERE owner_id = p_owner
        ), 0)
        -
        COALESCE((
            SELECT SUM(cost)
            FROM public.ai_credit_usage
            WHERE owner_id = p_owner
              AND (
                  state = 'consumed'
                  OR (state = 'reserved' AND expires_at > NOW())
              )
        ), 0)
    )::INTEGER;
$$;
DROP FUNCTION public.reserve_ai_credit(UUID, UUID, TEXT);
-- Reserve p_cost credits for an operation with a five-minute expiry.
-- A cost of 0 is free but still requires an account and an active status.
CREATE FUNCTION public.reserve_ai_credit (
    p_owner     UUID,
    p_id        UUID,
    p_operation TEXT,
    p_cost      INTEGER DEFAULT 0
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_now      TIMESTAMPTZ;
    v_existing public.ai_credit_usage%ROWTYPE;
BEGIN
    -- Serialize this owner's balance decisions on the signup grant row.
    PERFORM 1
    FROM private.ai_credit_grants
    WHERE owner_id = p_owner
      AND source = 'complimentary'
      AND external_reference = 'signup'
    FOR UPDATE;
    IF NOT FOUND THEN
        RETURN FALSE;
    END IF;
    -- Suspended accounts cannot start paid or free operations.
    IF EXISTS (
        SELECT 1
        FROM public.billing_accounts
        WHERE owner_id = p_owner
          AND status = 'suspended'
    ) THEN
        RETURN FALSE;
    END IF;
    v_now := clock_timestamp();
    -- Validate existing reservations to support safe retries.
    SELECT *
    INTO v_existing
    FROM public.ai_credit_usage
    WHERE id = p_id;
    IF FOUND THEN
        RETURN
            v_existing.owner_id = p_owner
            AND v_existing.operation = p_operation
            AND v_existing.state = 'reserved'
            AND v_existing.expires_at > v_now;
    END IF;
    IF public.ai_credit_balance(p_owner) < p_cost THEN
        RETURN FALSE;
    END IF;
    INSERT INTO public.ai_credit_usage (
        id,
        owner_id,
        operation,
        cost,
        expires_at
    )
    VALUES (
        p_id,
        p_owner,
        p_operation,
        p_cost,
        v_now + INTERVAL '5 minutes'
    );
    RETURN TRUE;
END;
$$;
-- =====================================================================
-- 05. GRANTS, PAYMENTS AND REFUNDS
-- =====================================================================
-- Add (or remove, when negative) credits. Idempotent per (owner, source, reference).
CREATE FUNCTION public.add_credit_grant (
    p_owner     UUID,
    p_source    TEXT,
    p_reference TEXT,
    p_amount    INTEGER,
    p_note      TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    INSERT INTO private.ai_credit_grants (owner_id, source, external_reference, amount, note)
    VALUES (p_owner, p_source, p_reference, p_amount, p_note)
    ON CONFLICT (owner_id, source, external_reference) DO NOTHING;
    RETURN FOUND;
END;
$$;
-- Record a payment once and credit the account. Returns FALSE when the
-- payment was already applied (or is not a successful payment).
CREATE FUNCTION public.apply_payment (
    p_payment    JSONB,
    p_renews_at  TIMESTAMPTZ DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v public.payments;
BEGIN
    v := jsonb_populate_record(NULL::public.payments, p_payment);
    INSERT INTO public.payments (
        id, owner_id, kind, product_id, amount, currency, credits, status,
        razorpay_order_id, razorpay_subscription_id, method
    )
    VALUES (
        v.id, v.owner_id, v.kind, v.product_id, v.amount, v.currency, v.credits, v.status,
        v.razorpay_order_id, v.razorpay_subscription_id, v.method
    )
    ON CONFLICT (id) DO UPDATE
    SET status = EXCLUDED.status,
        method = COALESCE(EXCLUDED.method, public.payments.method)
    WHERE public.payments.status IN ('failed', 'pending')
      AND EXCLUDED.status = 'captured';
    IF NOT FOUND OR v.status <> 'captured' THEN
        RETURN FALSE;
    END IF;
    PERFORM public.add_credit_grant(
        v.owner_id,
        v.kind,
        v.id,
        v.credits,
        CASE v.kind WHEN 'pack' THEN 'Credit pack: ' ELSE 'Plan: ' END || v.product_id
    );
    IF v.kind = 'plan' THEN
        INSERT INTO public.billing_accounts (
            owner_id, plan, plan_status, plan_renews_at, razorpay_subscription_id
        )
        VALUES (
            v.owner_id, v.product_id, 'active', p_renews_at, v.razorpay_subscription_id
        )
        ON CONFLICT (owner_id) DO UPDATE
        SET plan = EXCLUDED.plan,
            plan_status = 'active',
            plan_renews_at = COALESCE(EXCLUDED.plan_renews_at, public.billing_accounts.plan_renews_at),
            razorpay_subscription_id = COALESCE(
                EXCLUDED.razorpay_subscription_id,
                public.billing_accounts.razorpay_subscription_id
            );
    END IF;
    RETURN TRUE;
END;
$$;
-- Mark a payment refunded and take back the credits that are still unused.
CREATE FUNCTION public.refund_payment (
    p_id TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_owner UUID;
    v_credits INTEGER;
    v_take INTEGER;
BEGIN
    UPDATE public.payments
    SET status = 'refunded'
    WHERE id = p_id
      AND status = 'captured'
    RETURNING owner_id, credits INTO v_owner, v_credits;
    IF NOT FOUND THEN
        RETURN FALSE;
    END IF;
    v_take := LEAST(v_credits, GREATEST(public.ai_credit_balance(v_owner), 0));
    IF v_take > 0 THEN
        PERFORM public.add_credit_grant(v_owner, 'refund', p_id, -v_take, 'Payment refunded');
    END IF;
    RETURN TRUE;
END;
$$;
-- =====================================================================
-- 06. CREDIT LEDGER
-- =====================================================================
-- Credit history derived from grants and consumed reservations, newest first.
CREATE FUNCTION public.credit_ledger (
    p_owner UUID,
    p_limit INTEGER DEFAULT 100
)
RETURNS TABLE (
    id            TEXT,
    delta         INTEGER,
    reason        TEXT,
    note          TEXT,
    balance_after INTEGER,
    created_at    TIMESTAMPTZ,
    interview_id  UUID,
    payment_id    TEXT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
    WITH entries AS (
        SELECT
            g.id::TEXT AS eid,
            g.amount AS edelta,
            CASE g.source
                WHEN 'complimentary' THEN 'signup_bonus'
                WHEN 'pack' THEN 'pack_purchase'
                WHEN 'plan' THEN 'plan_renewal'
                WHEN 'refund' THEN 'refund'
                ELSE 'admin_grant'
            END AS ereason,
            COALESCE(g.note, CASE g.source WHEN 'complimentary' THEN 'Welcome credits' END) AS enote,
            g.created_at AS ecreated,
            NULL::UUID AS einterview,
            CASE WHEN g.source IN ('pack', 'plan', 'refund') THEN g.external_reference END AS epayment
        FROM private.ai_credit_grants AS g
        WHERE g.owner_id = p_owner
        UNION ALL
        SELECT
            u.id::TEXT,
            -u.cost,
            'interview',
            'Interview',
            COALESCE(u.settled_at, u.created_at),
            a.interview_id,
            NULL
        FROM public.ai_credit_usage AS u
        LEFT JOIN public.attempts AS a ON a.id = u.id
        WHERE u.owner_id = p_owner
          AND u.state = 'consumed'
          AND u.cost > 0
    ),
    running AS (
        SELECT
            e.*,
            (SUM(e.edelta) OVER (ORDER BY e.ecreated, e.eid))::INTEGER AS ebalance
        FROM entries AS e
    )
    SELECT r.eid, r.edelta, r.ereason, r.enote, r.ebalance, r.ecreated, r.einterview, r.epayment
    FROM running AS r
    ORDER BY r.ecreated DESC, r.eid DESC
    LIMIT p_limit;
$$;
-- =====================================================================
-- 07. ADMIN REPORTING
-- =====================================================================
-- USD amounts are converted to INR at a fixed rate of 83 in every report.
CREATE FUNCTION public.admin_users (
    p_q      TEXT DEFAULT NULL,
    p_plan   TEXT DEFAULT 'all',
    p_status TEXT DEFAULT 'all',
    p_sort   TEXT DEFAULT 'created_at',
    p_desc   BOOLEAN DEFAULT TRUE,
    p_limit  INTEGER DEFAULT 12,
    p_offset INTEGER DEFAULT 0,
    p_id     UUID DEFAULT NULL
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
            LEFT JOIN (
                SELECT owner_id,
                       SUM(amount) AS total,
                       SUM(amount) FILTER (WHERE source IN ('pack', 'plan')) AS purchased
                FROM private.ai_credit_grants
                GROUP BY owner_id
            ) AS g ON g.owner_id = u.id
            LEFT JOIN (
                SELECT owner_id,
                       SUM(cost) FILTER (WHERE state = 'consumed') AS used,
                       SUM(cost) FILTER (WHERE state = 'reserved' AND expires_at > NOW()) AS held
                FROM public.ai_credit_usage
                GROUP BY owner_id
            ) AS us ON us.owner_id = u.id
            LEFT JOIN (
                SELECT owner_id, COUNT(*) AS n
                FROM public.interviews
                GROUP BY owner_id
            ) AS iv ON iv.owner_id = u.id
            LEFT JOIN (
                SELECT owner_id,
                       ROUND(SUM(CASE WHEN currency = 'INR' THEN amount / 100.0 ELSE amount / 100.0 * 83 END)) AS inr
                FROM public.payments
                WHERE status = 'captured'
                GROUP BY owner_id
            ) AS pay ON pay.owner_id = u.id
            WHERE ($7::UUID IS NULL OR u.id = $7)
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
        ORDER BY %I %s, b.id
        LIMIT $5 OFFSET $6
    $q$, v_sort, CASE WHEN p_desc THEN 'DESC' ELSE 'ASC' END)
    USING p_q, p_plan, p_status, NULL::TEXT, p_limit, p_offset, p_id;
END;
$$;
CREATE FUNCTION public.admin_payments (
    p_status TEXT DEFAULT 'all',
    p_q      TEXT DEFAULT NULL,
    p_limit  INTEGER DEFAULT 15,
    p_offset INTEGER DEFAULT 0
)
RETURNS TABLE (
    id                       TEXT,
    owner_id                 UUID,
    user_name                TEXT,
    user_email               TEXT,
    kind                     TEXT,
    product_id               TEXT,
    amount                   INTEGER,
    currency                 TEXT,
    credits                  INTEGER,
    status                   TEXT,
    razorpay_order_id        TEXT,
    razorpay_subscription_id TEXT,
    method                   TEXT,
    created_at               TIMESTAMPTZ,
    total                    BIGINT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT
        pay.id, pay.owner_id,
        COALESCE(p.name, split_part(u.email, '@', 1)) AS user_name,
        u.email::TEXT AS user_email,
        pay.kind, pay.product_id, pay.amount, pay.currency, pay.credits, pay.status,
        pay.razorpay_order_id, pay.razorpay_subscription_id, pay.method, pay.created_at,
        COUNT(*) OVER () AS total
    FROM public.payments AS pay
    JOIN auth.users AS u ON u.id = pay.owner_id
    LEFT JOIN public.profiles AS p ON p.id = pay.owner_id
    WHERE (p_status = 'all' OR pay.status = p_status)
      AND (
          p_q IS NULL OR p_q = ''
          OR p.name ILIKE '%' || p_q || '%'
          OR u.email ILIKE '%' || p_q || '%'
          OR pay.id ILIKE '%' || p_q || '%'
          OR pay.razorpay_order_id ILIKE '%' || p_q || '%'
      )
    ORDER BY pay.created_at DESC, pay.id
    LIMIT p_limit OFFSET p_offset;
$$;
CREATE FUNCTION public.admin_overview (
    p_days INTEGER DEFAULT 30
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_since TIMESTAMPTZ := NOW() - make_interval(days => p_days);
    v_result JSONB;
BEGIN
    SELECT jsonb_build_object(
        'totals', jsonb_build_object(
            'users', (SELECT COUNT(*) FROM auth.users),
            'newUsers', (SELECT COUNT(*) FROM auth.users WHERE created_at >= v_since),
            'activeUsers', (SELECT COUNT(*) FROM public.billing_accounts
                            WHERE last_active_at >= NOW() - INTERVAL '7 days'),
            'payingUsers', (SELECT COUNT(DISTINCT owner_id) FROM public.payments WHERE status = 'captured'),
            'activeSubscriptions', (SELECT COUNT(*) FROM public.billing_accounts
                                    WHERE plan <> 'free' AND plan_status = 'active'),
            'revenueINR', COALESCE((
                SELECT ROUND(SUM(CASE WHEN currency = 'INR' THEN amount / 100.0 ELSE amount / 100.0 * 83 END))
                FROM public.payments
                WHERE status = 'captured' AND created_at >= v_since
            ), 0),
            'creditsSold', COALESCE((
                SELECT SUM(amount) FROM private.ai_credit_grants
                WHERE source IN ('pack', 'plan') AND amount > 0 AND created_at >= v_since
            ), 0),
            'creditsUsed', COALESCE((
                SELECT SUM(cost) FROM public.ai_credit_usage
                WHERE state = 'consumed' AND settled_at >= v_since
            ), 0),
            'creditsOutstanding', GREATEST(COALESCE((
                SELECT SUM(amount) FROM private.ai_credit_grants
            ), 0) - COALESCE((
                SELECT SUM(cost) FROM public.ai_credit_usage
                WHERE state = 'consumed' OR (state = 'reserved' AND expires_at > NOW())
            ), 0), 0)
        ),
        'daily', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'date', to_char(d.day, 'YYYY-MM-DD'),
                'revenue', COALESCE(r.v, 0),
                'creditsSold', COALESCE(s.v, 0),
                'creditsUsed', COALESCE(c.v, 0),
                'signups', COALESCE(n.v, 0)
            ) ORDER BY d.day)
            FROM generate_series(
                (CURRENT_DATE - (p_days - 1))::TIMESTAMP,
                CURRENT_DATE::TIMESTAMP,
                INTERVAL '1 day'
            ) AS d(day)
            LEFT JOIN (
                SELECT created_at::DATE AS day,
                       ROUND(SUM(CASE WHEN currency = 'INR' THEN amount / 100.0 ELSE amount / 100.0 * 83 END)) AS v
                FROM public.payments WHERE status = 'captured' GROUP BY 1
            ) AS r ON r.day = d.day::DATE
            LEFT JOIN (
                SELECT created_at::DATE AS day, SUM(amount) AS v
                FROM private.ai_credit_grants
                WHERE source IN ('pack', 'plan') AND amount > 0 GROUP BY 1
            ) AS s ON s.day = d.day::DATE
            LEFT JOIN (
                SELECT settled_at::DATE AS day, SUM(cost) AS v
                FROM public.ai_credit_usage WHERE state = 'consumed' GROUP BY 1
            ) AS c ON c.day = d.day::DATE
            LEFT JOIN (
                SELECT created_at::DATE AS day, COUNT(*) AS v FROM auth.users GROUP BY 1
            ) AS n ON n.day = d.day::DATE
        ), '[]'::JSONB),
        'planMix', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('plan', m.plan, 'users', m.n))
            FROM (
                SELECT COALESCE(b.plan, 'free') AS plan, COUNT(*) AS n
                FROM auth.users AS u
                LEFT JOIN public.billing_accounts AS b ON b.owner_id = u.id
                GROUP BY 1
            ) AS m
        ), '[]'::JSONB),
        'topPacks', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'productId', k.product_id,
                'purchases', k.n,
                'revenueINR', k.inr
            ))
            FROM (
                SELECT product_id,
                       COUNT(*) AS n,
                       ROUND(SUM(CASE WHEN currency = 'INR' THEN amount / 100.0 ELSE amount / 100.0 * 83 END)) AS inr
                FROM public.payments
                WHERE status = 'captured' AND kind = 'pack' AND created_at >= v_since
                GROUP BY product_id
            ) AS k
        ), '[]'::JSONB)
    )
    INTO v_result;
    RETURN v_result;
END;
$$;
-- =====================================================================
-- 08. PERMISSIONS
-- =====================================================================
REVOKE ALL ON FUNCTION
    public.reserve_ai_credit(UUID, UUID, TEXT, INTEGER),
    public.add_credit_grant(UUID, TEXT, TEXT, INTEGER, TEXT),
    public.apply_payment(JSONB, TIMESTAMPTZ),
    public.refund_payment(TEXT),
    public.credit_ledger(UUID, INTEGER),
    public.admin_users(TEXT, TEXT, TEXT, TEXT, BOOLEAN, INTEGER, INTEGER, UUID),
    public.admin_payments(TEXT, TEXT, INTEGER, INTEGER),
    public.admin_overview(INTEGER)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION
    public.reserve_ai_credit(UUID, UUID, TEXT, INTEGER),
    public.add_credit_grant(UUID, TEXT, TEXT, INTEGER, TEXT),
    public.apply_payment(JSONB, TIMESTAMPTZ),
    public.refund_payment(TEXT),
    public.credit_ledger(UUID, INTEGER),
    public.admin_users(TEXT, TEXT, TEXT, TEXT, BOOLEAN, INTEGER, INTEGER, UUID),
    public.admin_payments(TEXT, TEXT, INTEGER, INTEGER),
    public.admin_overview(INTEGER)
TO service_role;
