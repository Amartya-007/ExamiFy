-- =====================================================================
-- BILLING PERFORMANCE AND HARDENING
-- =====================================================================
-- Follow-up to 20261128090000_billing_and_admin.sql, which stays unchanged.
-- Everything here is safe to run whether or not an earlier version of the
-- billing objects exists (CREATE OR REPLACE, IF NOT EXISTS).
--
--   * private.to_inr: one definition of the fixed USD to INR rate
--   * indexes for balance, payment, webhook and admin queries
--   * admin_users: single-user lookups no longer aggregate every user
--   * admin_overview: daily series only reads the requested date range
--   * row limits and day ranges are capped in the reporting functions
-- =====================================================================
BEGIN;

-- =====================================================================
-- 02. CURRENCY CONVERSION
-- =====================================================================
-- Single place for the fixed USD to INR rate used by every report.
-- Payment amounts are stored in the smallest unit (paise / cents).
-- shortcut: fixed rate of 83, replace with a rates table if the rate must move.
CREATE OR REPLACE FUNCTION private.to_inr (
    p_amount   INTEGER,
    p_currency TEXT
)
RETURNS NUMERIC
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = ''
AS $$
    SELECT CASE WHEN p_currency = 'INR' THEN p_amount / 100.0 ELSE p_amount / 100.0 * 83 END;
$$;

REVOKE ALL ON FUNCTION private.to_inr(INTEGER, TEXT) FROM PUBLIC, anon, authenticated;


-- =====================================================================
-- INDEXES
-- =====================================================================
-- Balance lookups filter by owner and state, then add up cost. This index
-- answers them without touching the table (index-only scan).
CREATE INDEX IF NOT EXISTS ai_credit_usage_owner_state
    ON public.ai_credit_usage (owner_id, state)
    INCLUDE (cost, expires_at);

-- Subscription webhooks find the account by Razorpay subscription id.
CREATE INDEX IF NOT EXISTS billing_accounts_subscription
    ON public.billing_accounts (razorpay_subscription_id)
    WHERE razorpay_subscription_id IS NOT NULL;

-- Counts of paid, active subscriptions. Only paid rows are indexed.
CREATE INDEX IF NOT EXISTS billing_accounts_paid
    ON public.billing_accounts (plan)
    WHERE plan <> 'free' AND plan_status = 'active';

-- Admin payment list with a status filter, newest first.
CREATE INDEX IF NOT EXISTS payments_status_created
    ON public.payments (status, created_at DESC);

-- Revenue reports read captured payments only. The partial index also
-- carries the columns they add up, so no table lookups are needed.
CREATE INDEX IF NOT EXISTS payments_captured
    ON public.payments (created_at)
    INCLUDE (owner_id, kind, product_id, amount, currency)
    WHERE status = 'captured';

-- Admin search by Razorpay order id.
CREATE INDEX IF NOT EXISTS payments_order
    ON public.payments (razorpay_order_id)
    WHERE razorpay_order_id IS NOT NULL;

COMMENT ON TABLE public.billing_accounts IS
    'Per-user role, suspension status and subscription state. Backend only.';
COMMENT ON TABLE public.payments IS
    'Razorpay payments. Primary key is the Razorpay payment id so retries are idempotent. Backend only.';
COMMENT ON TABLE public.ai_credit_usage IS
    'Credit reservations and consumption. Users may read their own rows; writes are backend only.';

-- =====================================================================
-- 07. CREDIT LEDGER
-- =====================================================================
-- Credit history built from grants and consumed reservations, newest first,
-- with a running balance. p_limit is capped at 500 rows.
CREATE OR REPLACE FUNCTION public.credit_ledger (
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
        -- Credits added.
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
        -- Credits spent. Free (cost 0) operations are not listed.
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
    LIMIT LEAST(GREATEST(p_limit, 1), 500);
$$;

-- =====================================================================
-- 08. ADMIN REPORTING
-- =====================================================================
-- Admin users list with search, filters, sorting and paging in one call.
--
-- p_plan   : 'all', 'paid', or a plan name.
-- p_status : 'all', 'low' (fewer than 10 credits), or an account status.
-- p_sort   : whitelisted column name; anything else sorts by created_at.
-- p_id     : return only this user (used by the user detail page).
-- p_limit  : capped at 100 rows.
--
-- SECURITY DEFINER because it reads auth.users. The sort column is chosen
-- from a fixed list and quoted with %I, so it cannot inject SQL.
-- shortcut: name/email search uses ILIKE '%q%' (no index), add pg_trgm
-- indexes if the user table grows beyond tens of thousands of rows.
CREATE OR REPLACE FUNCTION public.admin_users (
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

    -- $1 q, $2 plan, $3 status, $4 limit, $5 offset, $6 user id.
    -- Each aggregate subquery also filters by $6 so a single-user lookup
    -- does not aggregate every user's rows first.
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
        ORDER BY b.%I %s, b.id
        LIMIT $4 OFFSET $5
    $q$, v_sort, CASE WHEN p_desc THEN 'DESC' ELSE 'ASC' END)
    USING p_q, p_plan, p_status, LEAST(GREATEST(p_limit, 1), 100), GREATEST(p_offset, 0), p_id;
END;
$$;

-- Admin payment list with the buyer's name and email.
-- p_status : 'all' or a payment status.
-- p_q      : matches buyer name, email, payment id or Razorpay order id.
-- p_limit  : capped at 100 rows.
CREATE OR REPLACE FUNCTION public.admin_payments (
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
    LIMIT LEAST(GREATEST(p_limit, 1), 100) OFFSET GREATEST(p_offset, 0);
$$;

-- Dashboard numbers for the last p_days days (1 to 366) as one JSON object:
--   totals   headline counts and sums
--   daily    one row per day: revenue, credits sold, credits used, signups
--   planMix  users per plan
--   topPacks credit packs by purchases and revenue
-- Revenue is in INR (see private.to_inr).
CREATE OR REPLACE FUNCTION public.admin_overview (
    p_days INTEGER DEFAULT 30
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_days   INTEGER := LEAST(GREATEST(COALESCE(p_days, 30), 1), 366);
    v_since  TIMESTAMPTZ := NOW() - make_interval(days => v_days);
    -- First day shown in the daily chart. The daily subqueries filter on it
    -- so they do not scan the full history.
    v_from   TIMESTAMPTZ := (CURRENT_DATE - (v_days - 1))::TIMESTAMPTZ;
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
                SELECT ROUND(SUM(private.to_inr(amount, currency)))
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
                (CURRENT_DATE - (v_days - 1))::TIMESTAMP,
                CURRENT_DATE::TIMESTAMP,
                INTERVAL '1 day'
            ) AS d(day)
            LEFT JOIN (
                SELECT created_at::DATE AS day,
                       ROUND(SUM(private.to_inr(amount, currency))) AS v
                FROM public.payments
                WHERE status = 'captured' AND created_at >= v_from
                GROUP BY 1
            ) AS r ON r.day = d.day::DATE
            LEFT JOIN (
                SELECT created_at::DATE AS day, SUM(amount) AS v
                FROM private.ai_credit_grants
                WHERE source IN ('pack', 'plan') AND amount > 0 AND created_at >= v_from
                GROUP BY 1
            ) AS s ON s.day = d.day::DATE
            LEFT JOIN (
                SELECT settled_at::DATE AS day, SUM(cost) AS v
                FROM public.ai_credit_usage
                WHERE state = 'consumed' AND settled_at >= v_from
                GROUP BY 1
            ) AS c ON c.day = d.day::DATE
            LEFT JOIN (
                SELECT created_at::DATE AS day, COUNT(*) AS v
                FROM auth.users
                WHERE created_at >= v_from
                GROUP BY 1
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
                       ROUND(SUM(private.to_inr(amount, currency))) AS inr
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


COMMIT;
