-- =====================================================================
-- EXAMIFY: FULL DATABASE SCHEMA (MERGED BASELINE)
-- =====================================================================
-- Final state of all migrations in supabase/migrations, merged into one
-- file with duplicate definitions collapsed (create_profile,
-- ai_credit_balance and reserve_ai_credit each appear once).
--
-- USE THIS FILE FOR
--   * a brand new, empty Supabase project (paste into the SQL editor)
--   * reading the whole schema in one place
--
-- DO NOT RUN IT on a database that already has the migrations applied.
-- The migrations folder stays the source of truth for upgrades. When a
-- migration changes the schema, update this file to match:
-- tests/baseline.test.ts fails if the two drift apart.
--
-- SECURITY MODEL
--   * Every table has Row Level Security enabled.
--   * Clients (authenticated) get SELECT on their own rows only.
--     All writes go through the backend (service_role, which bypasses RLS)
--     or through triggers.
--   * Internal tables live in the private schema, which clients cannot see.
--   * Every function is revoked from PUBLIC/anon/authenticated and granted
--     to service_role only.
-- =====================================================================
BEGIN;

-- =====================================================================
-- 01. SCHEMAS
-- =====================================================================
-- private holds internal tables and helper functions that must never be
-- reachable through the client-facing API.
CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA private TO service_role;

-- =====================================================================
-- 02. TABLES
-- =====================================================================

-- ---------------------------------------------------------------------
-- profiles: application data for each Supabase Auth user.
-- Created by trigger on sign-up (see private.create_profile).
-- ---------------------------------------------------------------------
CREATE TABLE public.profiles (
    id          UUID PRIMARY KEY REFERENCES auth.users ON DELETE CASCADE,
    name        TEXT NOT NULL,
    photo_url   TEXT,
    target_role TEXT,
    level       TEXT,
    techstack   TEXT[] NOT NULL DEFAULT '{}',
    onboarded   BOOLEAN NOT NULL DEFAULT FALSE
);
COMMENT ON TABLE public.profiles IS
    'Application profile for each auth user. Created by trigger; users may edit a fixed set of columns.';

-- ---------------------------------------------------------------------
-- user_preferences: per-user UI settings. Created by trigger.
-- ---------------------------------------------------------------------
CREATE TABLE public.user_preferences (
    user_id       UUID PRIMARY KEY REFERENCES auth.users ON DELETE CASCADE,
    live_captions BOOLEAN NOT NULL DEFAULT TRUE,
    theme         TEXT NOT NULL DEFAULT 'system' CHECK (theme IN ('light', 'dark', 'system'))
);
COMMENT ON TABLE public.user_preferences IS
    'Per-user settings (captions, theme). Created by trigger; written by the backend only.';

-- ---------------------------------------------------------------------
-- interviews: generated interview sets (3 to 10 questions each).
-- Finalized sets are visible to every signed-in user; the rest only to
-- their owner.
-- ---------------------------------------------------------------------
CREATE TABLE public.interviews (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id    UUID NOT NULL REFERENCES auth.users ON DELETE CASCADE,
    role        TEXT NOT NULL,
    level       TEXT NOT NULL,
    type        TEXT NOT NULL,
    techstack   TEXT[] NOT NULL,
    questions   TEXT[] NOT NULL,
    finalized   BOOLEAN NOT NULL DEFAULT TRUE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    -- How the set was created.
    source      TEXT NOT NULL DEFAULT 'form'
                CHECK (source IN ('form', 'voice', 'quick_start', 'retake')),
    CHECK (CARDINALITY(questions) BETWEEN 3 AND 10)
);
COMMENT ON TABLE public.interviews IS
    'Generated interview sets. Finalized sets are discoverable; writes are backend only.';

-- ---------------------------------------------------------------------
-- attempts: one interview session.
--   mode 'setup'    : voice session that generates the questions
--   mode 'practice' : the actual interview practice session
-- Also holds the transcript, the grading lease and the voice worker.
-- ---------------------------------------------------------------------
CREATE TABLE public.attempts (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id           UUID NOT NULL REFERENCES auth.users ON DELETE CASCADE,
    mode               TEXT NOT NULL CHECK (mode IN ('setup', 'practice')),
    interview_id       UUID REFERENCES public.interviews ON DELETE SET NULL,
    questions          TEXT[] NOT NULL DEFAULT '{}',
    transcript         JSONB NOT NULL DEFAULT '[]'
                       CHECK (JSONB_TYPEOF(transcript) = 'array'),
    transcript_enc     JSONB,
    scratchpad         TEXT NOT NULL DEFAULT '',
    scratchpad_enc     JSONB,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ended_at           TIMESTAMPTZ,
    -- Temporary lease that stops two workers grading the same attempt.
    grading_token      UUID,
    grading_started_at TIMESTAMPTZ,
    -- Voice worker currently assigned to the session.
    worker_id          UUID,
    last_activity_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT attempts_transcript_enc_format CHECK (
        transcript_enc IS NULL OR (
            JSONB_TYPEOF(transcript_enc) = 'object'
            AND transcript_enc ->> 'v' = '1'
            AND transcript_enc ->> 'alg' = 'A256GCM'
            AND NULLIF(btrim(transcript_enc ->> 'kid'), '') IS NOT NULL
            AND NULLIF(btrim(transcript_enc ->> 'iv'), '') IS NOT NULL
            AND NULLIF(btrim(transcript_enc ->> 'tag'), '') IS NOT NULL
            AND transcript_enc ? 'ct'
        )
    ),
    CONSTRAINT attempts_scratchpad_enc_format CHECK (
        scratchpad_enc IS NULL OR (
            JSONB_TYPEOF(scratchpad_enc) = 'object'
            AND scratchpad_enc ->> 'v' = '1'
            AND scratchpad_enc ->> 'alg' = 'A256GCM'
            AND NULLIF(btrim(scratchpad_enc ->> 'kid'), '') IS NOT NULL
            AND NULLIF(btrim(scratchpad_enc ->> 'iv'), '') IS NOT NULL
            AND NULLIF(btrim(scratchpad_enc ->> 'tag'), '') IS NOT NULL
            AND scratchpad_enc ? 'ct'
        )
    )
);
COMMENT ON TABLE public.attempts IS
    'Interview sessions with transcript, grading lease and voice worker. Writes are backend only.';

-- ---------------------------------------------------------------------
-- feedback: AI evaluation report. The attempt id is the primary key, so an
-- attempt has at most one report.
-- ---------------------------------------------------------------------
CREATE TABLE public.feedback (
    attempt_id UUID PRIMARY KEY REFERENCES public.attempts ON DELETE CASCADE,
    report     JSONB NOT NULL,
    report_enc JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT feedback_report_enc_format CHECK (
        report_enc IS NULL OR (
            JSONB_TYPEOF(report_enc) = 'object'
            AND report_enc ->> 'v' = '1'
            AND report_enc ->> 'alg' = 'A256GCM'
            AND NULLIF(btrim(report_enc ->> 'kid'), '') IS NOT NULL
            AND NULLIF(btrim(report_enc ->> 'iv'), '') IS NOT NULL
            AND NULLIF(btrim(report_enc ->> 'tag'), '') IS NOT NULL
            AND report_enc ? 'ct'
        )
    )
);
COMMENT ON TABLE public.feedback IS
    'One AI feedback report per attempt. Deleted with its attempt.';

-- ---------------------------------------------------------------------
-- private.usage_windows: hourly rate limit per user and operation, applied
-- on top of credits (lib/credits.ts calls reserve_ai_use after reserving).
-- ---------------------------------------------------------------------
CREATE TABLE private.usage_windows (
    owner_id     UUID REFERENCES auth.users ON DELETE CASCADE,
    operation    TEXT,
    window_start TIMESTAMPTZ,
    uses         INTEGER NOT NULL,
    PRIMARY KEY (owner_id, operation)
);

-- ---------------------------------------------------------------------
-- private.ai_credit_grants: credits added to an account.
-- amount is negative for refunds and admin deductions.
-- The unique key makes every grant idempotent per (owner, source, reference).
-- The CHECK pins the signup bonus to exactly 20 credits, once per user.
-- ---------------------------------------------------------------------
CREATE TABLE private.ai_credit_grants (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id           UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    source             TEXT NOT NULL,
    external_reference TEXT NOT NULL,
    amount             INTEGER NOT NULL,
    note               TEXT,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (owner_id, source, external_reference),
    CONSTRAINT ai_credit_grants_amount_nonzero CHECK (amount <> 0),
    CHECK (
        source <> 'complimentary'
        OR (amount = 20 AND external_reference = 'signup')
    )
);

-- ---------------------------------------------------------------------
-- public.ai_credit_usage: credits spent.
--   reserved : held for an operation, expires after 5 minutes
--   consumed : spent
--   released : given back unused
-- ---------------------------------------------------------------------
CREATE TABLE public.ai_credit_usage (
    id         UUID PRIMARY KEY,
    owner_id   UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    operation  TEXT NOT NULL CHECK (operation IN ('questions', 'grading', 'voice')),
    state      TEXT NOT NULL DEFAULT 'reserved'
               CHECK (state IN ('reserved', 'consumed', 'released')),
    -- Credits this operation costs. New rows are free unless the caller sets a cost.
    cost       INTEGER NOT NULL DEFAULT 0 CHECK (cost >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    settled_at TIMESTAMPTZ
);
COMMENT ON TABLE public.ai_credit_usage IS
    'Credit reservations and consumption. Users may read their own rows; writes are backend only.';

-- ---------------------------------------------------------------------
-- billing_accounts: role, suspension and subscription state per user.
-- Created by trigger so every user has exactly one row.
-- ---------------------------------------------------------------------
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
COMMENT ON TABLE public.billing_accounts IS
    'Per-user role, suspension status and subscription state. Backend only.';

-- ---------------------------------------------------------------------
-- payments: one row per Razorpay payment. The payment id is the primary
-- key, so verify calls and webhooks are idempotent.
-- amount is in the smallest currency unit (paise / cents).
-- ---------------------------------------------------------------------
CREATE TABLE public.payments (
    id                       TEXT PRIMARY KEY,
    owner_id                 UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    kind                     TEXT NOT NULL CHECK (kind IN ('pack', 'plan')),
    product_id               TEXT NOT NULL,
    amount                   INTEGER NOT NULL CHECK (amount >= 0),
    currency                 TEXT NOT NULL CHECK (currency IN ('INR', 'USD')),
    credits                  INTEGER NOT NULL CHECK (credits >= 0),
    status                   TEXT NOT NULL CHECK (status IN ('captured', 'failed', 'refunded', 'pending')),
    razorpay_order_id        TEXT,
    razorpay_subscription_id TEXT,
    method                   TEXT,
    created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    receipt_no               BIGINT UNIQUE,
    receipt_url              TEXT,
    invoice_id               TEXT,
    razorpay_invoice_url     TEXT,
    receipt_snapshot         JSONB,
    failure_reason           TEXT,
    captured_at              TIMESTAMPTZ,
    refunded_amount          INTEGER NOT NULL DEFAULT 0 CHECK (refunded_amount >= 0),
    CONSTRAINT payments_refund_within_amount CHECK (refunded_amount <= amount)
);
-- Receipt numbers are handed out when a payment is captured, in order.
CREATE SEQUENCE public.receipt_seq;
UPDATE public.payments
SET razorpay_invoice_url = receipt_url
WHERE receipt_url IS NOT NULL AND razorpay_invoice_url IS NULL;
UPDATE public.payments
SET receipt_snapshot = jsonb_strip_nulls(jsonb_build_object(
    'receipt_no', receipt_no, 'payment_id', id, 'order_id', razorpay_order_id,
    'subscription_id', razorpay_subscription_id, 'invoice_id', invoice_id,
    'kind', kind, 'product_id', product_id, 'description', product_id,
    'credits', credits, 'amount_minor', amount, 'currency', currency,
    'payment_method', method, 'payment_status', status,
    'payment_at', COALESCE(captured_at, created_at), 'tax_minor', NULL,
    'customer', '{}'::jsonb
))
WHERE status IN ('captured', 'refunded') AND receipt_snapshot IS NULL;
CREATE INDEX payments_subscription ON public.payments (razorpay_subscription_id)
    WHERE razorpay_subscription_id IS NOT NULL;
COMMENT ON TABLE public.payments IS
    'Razorpay payments. Primary key is the Razorpay payment id so retries are idempotent. Backend only.';
-- subscriptions, refunds, webhook events and job locks (backend only).
CREATE TABLE public.subscriptions (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id         UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    razorpay_id      TEXT UNIQUE,
    product_id       TEXT NOT NULL CHECK (product_id IN ('pro_month', 'pro_year')),
    currency         TEXT NOT NULL CHECK (currency IN ('INR', 'USD')),
    status           TEXT NOT NULL DEFAULT 'creating' CHECK (status IN (
                         'creating', 'created', 'authenticated', 'active', 'pending',
                         'halted', 'cancelled', 'completed', 'expired')),
    cancel_scheduled BOOLEAN NOT NULL DEFAULT FALSE,
    current_end      TIMESTAMPTZ,
    -- Time of the newest Razorpay event applied; -infinity until the first one, so clock skew cannot drop it.
    synced_at        TIMESTAMPTZ NOT NULL DEFAULT '-infinity',
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- A user can have one open subscription. One that is scheduled to cancel no
-- longer counts, so they can subscribe again for the period after it ends.
CREATE UNIQUE INDEX subscriptions_one_open
    ON public.subscriptions (owner_id)
    WHERE status IN ('creating', 'created', 'authenticated', 'active', 'pending')
      AND NOT cancel_scheduled;
CREATE INDEX subscriptions_owner_created ON public.subscriptions (owner_id, created_at DESC);
CREATE INDEX subscriptions_sync ON public.subscriptions (synced_at)
    WHERE status IN ('created', 'authenticated', 'active', 'pending', 'halted');
CREATE TABLE public.payment_refunds (
    id             TEXT PRIMARY KEY,
    payment_id     TEXT NOT NULL REFERENCES public.payments(id) ON DELETE CASCADE,
    amount         INTEGER NOT NULL CHECK (amount > 0),
    status         TEXT NOT NULL CHECK (status IN ('pending', 'processed', 'failed')),
    failure_reason TEXT,
    -- A processed partial refund does not change credits until a business rule exists.
    needs_review   BOOLEAN NOT NULL DEFAULT FALSE,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX payment_refunds_payment ON public.payment_refunds (payment_id);
CREATE TABLE public.webhook_events (
    id           TEXT PRIMARY KEY,
    event        TEXT NOT NULL,
    received_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processed_at TIMESTAMPTZ,
    error        TEXT
);
CREATE INDEX webhook_events_received ON public.webhook_events (received_at);
CREATE TABLE public.billing_jobs (
    name         TEXT PRIMARY KEY,
    locked_until TIMESTAMPTZ NOT NULL DEFAULT '-infinity'
);
CREATE TABLE public.billing_job_runs (
    id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    job         TEXT NOT NULL,
    started_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ,
    ok          BOOLEAN,
    summary     JSONB,
    error       TEXT
);
CREATE INDEX billing_job_runs_job ON public.billing_job_runs (job, started_at DESC);
ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_job_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON
    public.subscriptions, public.payment_refunds, public.webhook_events,
    public.billing_jobs, public.billing_job_runs
FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.receipt_seq FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON
    public.subscriptions, public.webhook_events, public.billing_jobs
TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.payment_refunds, public.billing_job_runs TO service_role;
GRANT USAGE ON SEQUENCE public.receipt_seq TO service_role;

-- =====================================================================
-- 03. INDEXES
-- =====================================================================
-- Foreign key columns are indexed so cascading deletes stay fast.

-- interviews: a user's sets, newest first (also covers the owner_id FK).
CREATE INDEX interviews_owner_created ON public.interviews (owner_id, created_at DESC);
-- interviews: recent finalized sets for discovery. Partial, so unfinalized
-- rows are not indexed.
CREATE INDEX interviews_recent ON public.interviews (created_at DESC) WHERE finalized;

-- attempts: a user's history, newest first (also covers the owner_id FK).
CREATE INDEX attempts_owner_created ON public.attempts (owner_id, created_at DESC);
-- attempts: lookups by interview, and the interview_id FK on delete.
CREATE INDEX attempts_interview ON public.attempts (interview_id);

-- ai_credit_usage: a user's credit history, newest first.
CREATE INDEX ai_credit_usage_owner_history ON public.ai_credit_usage (owner_id, created_at DESC);
-- ai_credit_usage: balance lookups. Index-only scan, no table access.
CREATE INDEX ai_credit_usage_owner_state
    ON public.ai_credit_usage (owner_id, state) INCLUDE (cost, expires_at);

-- billing_accounts: webhook lookup by Razorpay subscription id.
CREATE INDEX billing_accounts_subscription
    ON public.billing_accounts (razorpay_subscription_id)
    WHERE razorpay_subscription_id IS NOT NULL;
-- billing_accounts: counts of paid, active subscriptions.
CREATE INDEX billing_accounts_paid
    ON public.billing_accounts (plan)
    WHERE plan <> 'free' AND plan_status = 'active';

-- payments: a user's payment history, newest first.
CREATE INDEX payments_owner_created ON public.payments (owner_id, created_at DESC);
-- payments: admin list, newest first, with or without a status filter.
CREATE INDEX payments_created ON public.payments (created_at DESC);
CREATE INDEX payments_status_created ON public.payments (status, created_at DESC);
-- payments: revenue reports read captured rows only and need these columns.
CREATE INDEX payments_captured
    ON public.payments (created_at)
    INCLUDE (owner_id, kind, product_id, amount, currency)
    WHERE status = 'captured';
-- payments: lookup by Razorpay order id.
CREATE INDEX payments_order ON public.payments (razorpay_order_id) WHERE razorpay_order_id IS NOT NULL;

-- =====================================================================
-- 04. ROW LEVEL SECURITY AND GRANTS
-- =====================================================================
ALTER TABLE public.profiles           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_preferences   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.interviews         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attempts           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.feedback           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_credit_usage    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_accounts   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments           ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.usage_windows     ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.ai_credit_grants  ENABLE ROW LEVEL SECURITY;

-- Start from nothing, then grant only what is needed.
REVOKE ALL ON TABLE
    public.profiles,
    public.user_preferences,
    public.interviews,
    public.attempts,
    public.feedback,
    public.ai_credit_usage,
    public.billing_accounts,
    public.payments,
    private.usage_windows,
    private.ai_credit_grants
FROM PUBLIC, anon, authenticated;

-- Signed-in users can read rows allowed by the policies below.
GRANT SELECT ON TABLE
    public.profiles,
    public.user_preferences,
    public.interviews,
    public.attempts,
    public.feedback,
    public.ai_credit_usage
TO authenticated;

-- Users may edit only these profile columns (never id).
GRANT UPDATE (name, photo_url, target_role, level, techstack, onboarded)
ON public.profiles TO authenticated;

-- The backend has full access to the core tables.
GRANT ALL ON TABLE
    public.profiles,
    public.user_preferences,
    public.interviews,
    public.attempts,
    public.feedback,
    private.usage_windows
TO service_role;

-- Credit and billing tables: no deletes, so history cannot be erased.
GRANT SELECT, INSERT, UPDATE ON TABLE
    public.ai_credit_usage,
    public.billing_accounts,
    public.payments,
    private.ai_credit_grants
TO service_role;

-- ---------------------------------------------------------------------
-- Policies (SELECT only; there are no client INSERT/UPDATE/DELETE
-- policies except the profile update below).
-- (SELECT auth.uid()) is wrapped so Postgres evaluates it once per query
-- instead of once per row.
-- ---------------------------------------------------------------------
CREATE POLICY own_profile ON public.profiles
    FOR SELECT TO authenticated
    USING (id = (SELECT auth.uid()));

CREATE POLICY edit_profile ON public.profiles
    FOR UPDATE TO authenticated
    USING (id = (SELECT auth.uid()))
    WITH CHECK (id = (SELECT auth.uid()));

CREATE POLICY own_preferences ON public.user_preferences
    FOR SELECT TO authenticated
    USING (user_id = (SELECT auth.uid()));

-- Finalized sets from anyone, plus the user's own unfinalized sets.
CREATE POLICY discover_sets ON public.interviews
    FOR SELECT TO authenticated
    USING (finalized = TRUE OR owner_id = (SELECT auth.uid()));

CREATE POLICY own_attempts ON public.attempts
    FOR SELECT TO authenticated
    USING (owner_id = (SELECT auth.uid()));

-- Feedback is visible to the owner of its attempt.
CREATE POLICY own_feedback ON public.feedback
    FOR SELECT TO authenticated
    USING (
        EXISTS (
            SELECT 1
            FROM public.attempts AS a
            WHERE a.id = feedback.attempt_id
              AND a.owner_id = (SELECT auth.uid())
        )
    );

CREATE POLICY own_ai_credit_usage ON public.ai_credit_usage
    FOR SELECT TO authenticated
    USING (owner_id = (SELECT auth.uid()));

-- billing_accounts, payments, usage_windows and ai_credit_grants have RLS
-- on and no policies: only service_role can touch them.

-- =====================================================================
-- 05. HELPER FUNCTIONS
-- =====================================================================

-- Fixed USD to INR rate used by every report. Amounts are in paise/cents.
-- shortcut: fixed rate of 83, replace with a rates table if the rate must move.
CREATE FUNCTION private.to_inr (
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

-- =====================================================================
-- 06. USER INITIALIZATION TRIGGERS (run on auth.users INSERT)
-- =====================================================================
-- SECURITY DEFINER lets the auth system create these rows without giving
-- clients INSERT rights. ON CONFLICT DO NOTHING makes each safe to repeat.

-- Profile name: auth metadata name, then full_name, then the email
-- username, then 'Candidate' (empty strings are skipped), max 80 chars.
CREATE FUNCTION private.create_profile()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    INSERT INTO public.profiles (id, name, photo_url)
    VALUES (
        NEW.id,
        LEFT(COALESCE(
            NULLIF(NEW.raw_user_meta_data ->> 'name', ''),
            NULLIF(NEW.raw_user_meta_data ->> 'full_name', ''),
            NULLIF(SPLIT_PART(NEW.email, '@', 1), ''),
            'Candidate'
        ), 80),
        NEW.raw_user_meta_data ->> 'avatar_url'
    )
    ON CONFLICT (id) DO NOTHING;
    RETURN NEW;
END;
$$;

CREATE FUNCTION private.create_preferences()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    INSERT INTO public.user_preferences (user_id) VALUES (NEW.id)
    ON CONFLICT (user_id) DO NOTHING;
    RETURN NEW;
END;
$$;

CREATE FUNCTION private.create_billing_account()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    INSERT INTO public.billing_accounts (owner_id) VALUES (NEW.id)
    ON CONFLICT (owner_id) DO NOTHING;
    RETURN NEW;
END;
$$;

-- 20 complimentary credits for every new user.
CREATE FUNCTION private.grant_signup_credits()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    INSERT INTO private.ai_credit_grants (owner_id, source, external_reference, amount)
    VALUES (NEW.id, 'complimentary', 'signup', 20)
    ON CONFLICT (owner_id, source, external_reference) DO NOTHING;
    RETURN NEW;
END;
$$;

CREATE TRIGGER create_examify_profile
    AFTER INSERT ON auth.users
    FOR EACH ROW EXECUTE FUNCTION private.create_profile();
CREATE TRIGGER create_examify_preferences
    AFTER INSERT ON auth.users
    FOR EACH ROW EXECUTE FUNCTION private.create_preferences();
CREATE TRIGGER create_examify_billing_account
    AFTER INSERT ON auth.users
    FOR EACH ROW EXECUTE FUNCTION private.create_billing_account();
CREATE TRIGGER grant_examify_signup_credits
    AFTER INSERT ON auth.users
    FOR EACH ROW EXECUTE FUNCTION private.grant_signup_credits();

-- Repair users that exist before the triggers (no-op on an empty project).
INSERT INTO public.profiles (id, name, photo_url)
SELECT id,
       LEFT(COALESCE(NULLIF(raw_user_meta_data ->> 'name', ''),
                     NULLIF(raw_user_meta_data ->> 'full_name', ''),
                     NULLIF(SPLIT_PART(email, '@', 1), ''), 'Candidate'), 80),
       raw_user_meta_data ->> 'avatar_url'
FROM auth.users
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.user_preferences (user_id) SELECT id FROM auth.users ON CONFLICT (user_id) DO NOTHING;
INSERT INTO public.billing_accounts (owner_id) SELECT id FROM auth.users ON CONFLICT (owner_id) DO NOTHING;
INSERT INTO private.ai_credit_grants (owner_id, source, external_reference, amount)
SELECT id, 'complimentary', 'signup', 20 FROM auth.users
ON CONFLICT (owner_id, source, external_reference) DO NOTHING;

-- =====================================================================
-- 07. GRADING AND VOICE FUNCTIONS
-- =====================================================================

-- Take a 4-minute grading lease on a finished practice attempt that has no
-- feedback yet. Returns TRUE when the lease was acquired.
CREATE FUNCTION public.claim_grading (
    p_attempt UUID,
    p_token   UUID
)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
    WITH claimed AS (
        UPDATE public.attempts AS a
        SET grading_token = p_token,
            grading_started_at = NOW()
        WHERE a.id = p_attempt
          AND a.mode = 'practice'
          AND a.ended_at IS NOT NULL
          AND (a.grading_token IS NULL
               OR a.grading_started_at < NOW() - INTERVAL '4 minutes')
          AND NOT EXISTS (SELECT 1 FROM public.feedback AS f WHERE f.attempt_id = a.id)
        RETURNING 1
    )
    SELECT EXISTS (SELECT 1 FROM claimed);
$$;

-- Release a grading lease and, when p_report is not NULL, store the report.
-- The token must match, so a worker whose lease expired cannot finish after
-- another worker took over. An existing report is never overwritten.
-- Returns TRUE when the matching lease was released.
CREATE FUNCTION public.finish_grading (
    p_attempt    UUID,
    p_token      UUID,
    p_report     JSONB,
    p_report_enc JSONB DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
    WITH released AS (
        UPDATE public.attempts
        SET grading_token = NULL,
            grading_started_at = NULL
        WHERE id = p_attempt
          AND grading_token = p_token
        RETURNING id
    ),
    saved AS (
        INSERT INTO public.feedback (attempt_id, report, report_enc)
        SELECT id, COALESCE(p_report, '{}'::jsonb), p_report_enc
        FROM released
        WHERE p_report IS NOT NULL OR p_report_enc IS NOT NULL
        ON CONFLICT (attempt_id) DO NOTHING
        RETURNING 1
    )
    SELECT EXISTS (SELECT 1 FROM released);
$$;

-- Assign a voice worker to an attempt that has not ended and refresh its
-- activity time. An existing worker assignment is replaced. Returns the
-- updated row, or nothing when the attempt is missing or ended.
CREATE FUNCTION public.open_voice_job (
    p_attempt UUID,
    p_worker  UUID
)
RETURNS SETOF public.attempts
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
    UPDATE public.attempts
    SET worker_id = p_worker,
        last_activity_at = NOW()
    WHERE id = p_attempt
      AND ended_at IS NULL
    RETURNING *;
$$;

-- Hourly rate limit: at most 12 uses per user and operation per
-- clock hour. The single upsert makes concurrent calls safe.
-- Returns FALSE when the limit is reached.
CREATE FUNCTION public.reserve_ai_use (
    p_owner     UUID,
    p_operation TEXT
)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
    WITH reservation AS (
        INSERT INTO private.usage_windows AS w (owner_id, operation, window_start, uses)
        VALUES (p_owner, p_operation, DATE_TRUNC('hour', NOW()), 1)
        ON CONFLICT (owner_id, operation) DO UPDATE
        SET window_start = EXCLUDED.window_start,
            uses = CASE WHEN w.window_start = EXCLUDED.window_start THEN w.uses + 1 ELSE 1 END
        WHERE w.window_start <> EXCLUDED.window_start
           OR w.uses < 12
        RETURNING 1
    )
    SELECT EXISTS (SELECT 1 FROM reservation);
$$;

-- =====================================================================
-- 08. CREDIT FUNCTIONS
-- =====================================================================

-- Available credits = grants - consumed cost - cost of live reservations.
-- Expired reservations stop counting without any cleanup job.
CREATE FUNCTION public.ai_credit_balance (
    p_owner UUID
)
RETURNS INTEGER
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
    SELECT (
        COALESCE((SELECT SUM(amount) FROM private.ai_credit_grants WHERE owner_id = p_owner), 0)
        -
        COALESCE((
            SELECT SUM(cost)
            FROM public.ai_credit_usage
            WHERE owner_id = p_owner
              AND (state = 'consumed' OR (state = 'reserved' AND expires_at > NOW()))
        ), 0)
    )::INTEGER;
$$;

-- Reserve p_cost credits for 5 minutes. Cost 0 is free but still needs an
-- account in good standing. Returns TRUE when the reservation exists
-- afterwards (new, or a valid retry of the same id).
-- The signup grant row is locked so concurrent reservations for one user
-- cannot overspend.
CREATE FUNCTION public.reserve_ai_credit (
    p_owner      UUID,
    p_id         UUID,
    p_operation  TEXT,
    p_cost       INTEGER DEFAULT 0,
    p_expires_in INTERVAL DEFAULT INTERVAL '5 minutes'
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
    PERFORM 1
    FROM private.ai_credit_grants
    WHERE owner_id = p_owner
      AND source = 'complimentary'
      AND external_reference = 'signup'
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN FALSE;
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.billing_accounts
        WHERE owner_id = p_owner AND status = 'suspended'
    ) THEN
        RETURN FALSE;
    END IF;

    v_now := clock_timestamp();

    SELECT * INTO v_existing FROM public.ai_credit_usage WHERE id = p_id;
    IF FOUND THEN
        RETURN v_existing.owner_id = p_owner
           AND v_existing.operation = p_operation
           AND v_existing.state = 'reserved'
           AND v_existing.expires_at > v_now;
    END IF;

    IF public.ai_credit_balance(p_owner) < p_cost THEN
        RETURN FALSE;
    END IF;

    INSERT INTO public.ai_credit_usage (id, owner_id, operation, cost, expires_at)
    VALUES (p_id, p_owner, p_operation, p_cost, v_now + p_expires_in);

    RETURN TRUE;
END;
$$;

-- Consume (p_consume = TRUE) or release a reservation. An expired
-- reservation can be released but not consumed. Returns TRUE when the
-- reservation ends in the requested state.
CREATE FUNCTION public.settle_ai_credit (
    p_id      UUID,
    p_consume BOOLEAN
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_owner UUID;
    v_state TEXT;
BEGIN
    SELECT owner_id INTO v_owner FROM public.ai_credit_usage WHERE id = p_id;
    IF NOT FOUND THEN
        RETURN FALSE;
    END IF;

    -- Same lock as reserve_ai_credit, so settlement and reservation serialize.
    PERFORM 1
    FROM private.ai_credit_grants
    WHERE owner_id = v_owner
      AND source = 'complimentary'
      AND external_reference = 'signup'
    FOR UPDATE;

    UPDATE public.ai_credit_usage
    SET state = CASE WHEN p_consume THEN 'consumed' ELSE 'released' END,
        settled_at = clock_timestamp()
    WHERE id = p_id
      AND state = 'reserved'
      AND (NOT p_consume OR expires_at > clock_timestamp());

    SELECT state INTO v_state FROM public.ai_credit_usage WHERE id = p_id;

    RETURN v_state = CASE WHEN p_consume THEN 'consumed' ELSE 'released' END;
END;
$$;

-- Add (or remove, when negative) credits. Idempotent per (owner, source,
-- reference). Returns TRUE only when a new row was written.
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

-- Save an interview and consume its question-generation credit in one
-- transaction. Returns FALSE when the interview id already exists; raises
-- when the credit is missing, belongs to someone else, or cannot be consumed.
CREATE FUNCTION public.save_credited_interview (
    p_credit    UUID,
    p_interview JSONB
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_interview public.interviews;
BEGIN
    v_interview := jsonb_populate_record(NULL::public.interviews, p_interview);

    INSERT INTO public.interviews (id, owner_id, role, level, type, techstack, questions, source)
    VALUES (v_interview.id, v_interview.owner_id, v_interview.role, v_interview.level,
            v_interview.type, v_interview.techstack, v_interview.questions, v_interview.source)
    ON CONFLICT (id) DO NOTHING;

    IF NOT FOUND THEN
        RETURN FALSE;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.ai_credit_usage
        WHERE id = p_credit
          AND owner_id = v_interview.owner_id
          AND operation = 'questions'
    )
    OR NOT public.settle_ai_credit(p_credit, TRUE) THEN
        RAISE EXCEPTION 'Question credit unavailable';
    END IF;

    RETURN TRUE;
END;
$$;

-- Finish grading and consume the grading credit (whose id is the lease
-- token) when a report is saved. Raises if the credit is unavailable, which
-- rolls the whole call back.
CREATE FUNCTION public.finish_credited_grading (
    p_attempt    UUID,
    p_token      UUID,
    p_report     JSONB,
    p_report_enc JSONB DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    IF NOT public.finish_grading(p_attempt, p_token, p_report, p_report_enc) THEN
        RETURN FALSE;
    END IF;

    IF (p_report IS NOT NULL OR p_report_enc IS NOT NULL)
       AND (
           NOT EXISTS (
               SELECT 1
               FROM public.ai_credit_usage c
               JOIN public.attempts a ON a.owner_id = c.owner_id
               WHERE c.id = p_token
                 AND a.id = p_attempt
                 AND c.operation = 'grading'
           )
           OR NOT public.settle_ai_credit(p_token, TRUE)
       ) THEN
        RAISE EXCEPTION 'Grading credit unavailable';
    END IF;

    RETURN TRUE;
END;
$$;

-- Open a voice session only if its credit is consumed or still reserved and
-- the attempt is less than 30 minutes old. The attempt id is the credit id.
CREATE FUNCTION public.open_credited_voice_job (
    p_attempt UUID,
    p_worker  UUID
)
RETURNS SETOF public.attempts
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
    SELECT job.*
    FROM public.ai_credit_usage c
    CROSS JOIN LATERAL public.open_voice_job(c.id, p_worker) job
    WHERE c.id = p_attempt
      AND c.operation = 'voice'
      AND (c.state = 'consumed' OR (c.state = 'reserved' AND c.expires_at > NOW()))
      AND job.created_at > NOW() - INTERVAL '30 minutes';
$$;

-- Save the transcript and settle the voice credit.
--   The credit is consumed once the interviewer has said something.
--   It is released if the session ends before that.
-- Repeating the end request for an ended session returns TRUE.
CREATE FUNCTION public.checkpoint_credited_voice (
    p_attempt            UUID,
    p_worker             UUID,
    p_turns              JSONB,
    p_end                BOOLEAN,
    p_turns_enc          JSONB DEFAULT NULL,
    p_has_assistant_turn BOOLEAN DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    UPDATE public.attempts
    SET transcript = CASE WHEN p_turns_enc IS NOT NULL THEN '[]'::jsonb ELSE COALESCE(p_turns, '[]'::jsonb) END,
        transcript_enc = COALESCE(p_turns_enc, transcript_enc),
        last_activity_at = NOW(),
        ended_at = CASE WHEN p_end THEN NOW() ELSE NULL END
    WHERE id = p_attempt
      AND worker_id = p_worker
      AND ended_at IS NULL;

    IF NOT FOUND THEN
        RETURN p_end AND EXISTS (
            SELECT 1 FROM public.attempts
            WHERE id = p_attempt AND worker_id = p_worker AND ended_at IS NOT NULL
        );
    END IF;

    IF COALESCE(
        p_has_assistant_turn,
        EXISTS (
            SELECT 1
            FROM jsonb_array_elements(COALESCE(p_turns, '[]'::jsonb)) AS turn
            WHERE turn ->> 'role' = 'assistant'
              AND btrim(turn ->> 'content') <> ''
        )
    ) THEN
        IF NOT public.settle_ai_credit(p_attempt, TRUE) THEN
            RAISE EXCEPTION 'Voice credit unavailable';
        END IF;
    ELSIF p_end THEN
        PERFORM public.settle_ai_credit(p_attempt, FALSE);
    END IF;

    RETURN TRUE;
END;
$$;

-- Save the interview generated by a voice setup session, link it to the
-- attempt and settle the credit atomically. The attempt row is locked so
-- the worker lease, the interview and the credit always agree.
-- Returns 'stale' (lease lost or session ended), 'existing' (already saved,
-- link repaired), 'pending' (no credit yet) or 'saved'.
CREATE FUNCTION public.save_credited_voice_setup (
    p_attempt   UUID,
    p_worker    UUID,
    p_credit    UUID,
    p_interview JSONB
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_owner UUID;
BEGIN
    SELECT owner_id INTO v_owner
    FROM public.attempts
    WHERE id = p_attempt
      AND mode = 'setup'
      AND worker_id = p_worker
      AND ended_at IS NULL
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN 'stale';
    END IF;

    IF EXISTS (SELECT 1 FROM public.interviews WHERE id = p_attempt AND owner_id = v_owner) THEN
        UPDATE public.attempts SET interview_id = p_attempt WHERE id = p_attempt;
        RETURN 'existing';
    END IF;

    IF p_credit IS NULL THEN
        RETURN 'pending';
    END IF;

    IF NOT public.save_credited_interview(
        p_credit,
        p_interview || jsonb_build_object('id', p_attempt, 'owner_id', v_owner, 'source', 'voice')
    ) THEN
        RAISE EXCEPTION 'Could not save the voice setup interview';
    END IF;

    UPDATE public.attempts SET interview_id = p_attempt WHERE id = p_attempt;
    RETURN 'saved';
END;
$$;

-- Records a payment once and credits the account. Returns FALSE when the
-- payment was already applied (or is not a successful payment); a repeat
-- still fills in receipt details that were missing the first time.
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
    u auth.users;
BEGIN
    v := jsonb_populate_record(NULL::public.payments, p_payment);
    INSERT INTO public.payments (
        id, owner_id, kind, product_id, amount, currency, credits, status,
        razorpay_order_id, razorpay_subscription_id, method,
        receipt_url, invoice_id, razorpay_invoice_url, failure_reason, captured_at, created_at
    )
    VALUES (
        v.id, v.owner_id, v.kind, v.product_id, v.amount, v.currency, v.credits, v.status,
        v.razorpay_order_id, v.razorpay_subscription_id, v.method,
        v.receipt_url, v.invoice_id, COALESCE(v.razorpay_invoice_url, v.receipt_url), v.failure_reason,
        CASE WHEN v.status = 'captured' THEN COALESCE(v.created_at, NOW()) END,
        COALESCE(v.created_at, NOW())
    )
    ON CONFLICT (id) DO UPDATE
    SET status = EXCLUDED.status,
        method = COALESCE(EXCLUDED.method, public.payments.method),
        receipt_url = COALESCE(EXCLUDED.receipt_url, public.payments.receipt_url),
        invoice_id = COALESCE(EXCLUDED.invoice_id, public.payments.invoice_id),
        razorpay_invoice_url = COALESCE(EXCLUDED.razorpay_invoice_url, public.payments.razorpay_invoice_url),
        failure_reason = NULL,
        captured_at = EXCLUDED.captured_at
    WHERE public.payments.status IN ('failed', 'pending')
      AND EXCLUDED.status = 'captured';
    IF NOT FOUND OR v.status <> 'captured' THEN
        UPDATE public.payments
        SET receipt_url = COALESCE(receipt_url, v.receipt_url),
            invoice_id = COALESCE(invoice_id, v.invoice_id),
            razorpay_invoice_url = COALESCE(razorpay_invoice_url, v.razorpay_invoice_url, v.receipt_url)
        WHERE id = v.id;
        RETURN FALSE;
    END IF;
    UPDATE public.payments
    SET receipt_no = nextval('public.receipt_seq')
    WHERE id = v.id
      AND receipt_no IS NULL;
    SELECT * INTO u FROM auth.users WHERE id = v.owner_id;
    UPDATE public.payments AS p
    SET receipt_snapshot = COALESCE(p.receipt_snapshot, '{}'::jsonb)
        || COALESCE(v.receipt_snapshot, '{}'::jsonb)
        || jsonb_build_object(
            'receipt_no', p.receipt_no, 'payment_id', p.id,
            'order_id', p.razorpay_order_id, 'subscription_id', p.razorpay_subscription_id,
            'invoice_id', p.invoice_id, 'kind', p.kind, 'product_id', p.product_id,
            'credits', p.credits, 'amount_minor', p.amount, 'currency', p.currency,
            'payment_method', p.method, 'payment_status', p.status,
            'payment_at', COALESCE(p.captured_at, p.created_at),
            'customer', jsonb_strip_nulls(jsonb_build_object(
                'email', u.email,
                'name', COALESCE(u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name')
            )
        )
        )
    WHERE p.id = v.id AND p.receipt_snapshot IS NULL;
    PERFORM public.add_credit_grant(
        v.owner_id,
        v.kind,
        v.id,
        v.credits,
        CASE v.kind WHEN 'pack' THEN 'Credit pack: ' ELSE 'Plan: ' END || v.product_id
    );
    IF v.kind = 'plan' AND v.razorpay_subscription_id IS NOT NULL THEN
        PERFORM public.sync_subscription(
            v.razorpay_subscription_id, v.owner_id, v.product_id, v.currency,
            'active', p_renews_at, COALESCE(v.created_at, NOW())
        );
    END IF;
    RETURN TRUE;
END;
$$;
CREATE FUNCTION public.guard_payment_receipt_snapshot()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    IF OLD.receipt_snapshot IS NOT NULL
       AND NEW.receipt_snapshot IS DISTINCT FROM OLD.receipt_snapshot THEN
        RAISE EXCEPTION 'payment receipt snapshots are immutable';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER payments_receipt_snapshot_immutable
    BEFORE UPDATE OF receipt_snapshot ON public.payments
    FOR EACH ROW EXECUTE FUNCTION public.guard_payment_receipt_snapshot();
REVOKE ALL ON FUNCTION public.guard_payment_receipt_snapshot() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.guard_payment_receipt_snapshot() TO service_role;
-- =====================================================================
-- 05. SUBSCRIPTION STATE
-- =====================================================================
-- Applies what Razorpay says about a subscription. Terminal states stay
-- terminal and an event older than the last one applied is ignored, so
-- late or repeated deliveries cannot move a subscription backwards. The
-- user's current plan only follows this subscription when it is the
-- current one, or when the current one is over.
CREATE FUNCTION public.sync_subscription (
    p_razorpay_id TEXT,
    p_owner       UUID,
    p_product     TEXT,
    p_currency    TEXT,
    p_status      TEXT,
    p_current_end TIMESTAMPTZ,
    p_event_at    TIMESTAMPTZ DEFAULT NOW()
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    s     public.subscriptions;
    a     public.billing_accounts;
    v_cur public.subscriptions;
BEGIN
    SELECT * INTO a FROM public.billing_accounts WHERE owner_id = p_owner FOR UPDATE;
    IF NOT FOUND THEN
        RETURN FALSE;
    END IF;
    SELECT * INTO s FROM public.subscriptions WHERE razorpay_id = p_razorpay_id FOR UPDATE;
    IF NOT FOUND THEN
        BEGIN
            INSERT INTO public.subscriptions (
                owner_id, razorpay_id, product_id, currency, status, current_end, synced_at
            )
            VALUES (p_owner, p_razorpay_id, p_product, p_currency, p_status, p_current_end, p_event_at)
            RETURNING * INTO s;
        EXCEPTION WHEN unique_violation THEN
            RETURN FALSE;
        END;
    ELSIF s.owner_id <> p_owner
       OR s.status IN ('cancelled', 'completed', 'expired')
       OR p_event_at < s.synced_at THEN
        RETURN FALSE;
    ELSE
        UPDATE public.subscriptions
        SET status = p_status,
            current_end = COALESCE(p_current_end, current_end),
            synced_at = p_event_at,
            updated_at = NOW()
        WHERE id = s.id
        RETURNING * INTO s;
    END IF;
    IF s.status IN ('active', 'pending', 'halted') THEN
        SELECT * INTO v_cur
        FROM public.subscriptions
        WHERE razorpay_id = a.razorpay_subscription_id;
        IF a.razorpay_subscription_id IS NULL
           OR a.razorpay_subscription_id = s.razorpay_id
           OR a.plan = 'free'
           OR v_cur.id IS NULL
           OR v_cur.status IN ('halted', 'cancelled', 'completed', 'expired')
           OR v_cur.cancel_scheduled THEN
            UPDATE public.billing_accounts
            SET plan = s.product_id,
                plan_status = CASE
                    WHEN s.status = 'halted' THEN 'past_due'
                    WHEN s.cancel_scheduled THEN 'cancelled'
                    ELSE 'active'
                END,
                plan_renews_at = COALESCE(s.current_end, plan_renews_at),
                razorpay_subscription_id = s.razorpay_id
            WHERE owner_id = p_owner;
        END IF;
    ELSIF s.status IN ('cancelled', 'completed', 'expired')
      AND a.razorpay_subscription_id = s.razorpay_id THEN
        UPDATE public.billing_accounts
        SET plan_status = 'cancelled',
            plan_renews_at = COALESCE(s.current_end, plan_renews_at, NOW())
        WHERE owner_id = p_owner;
    END IF;
    RETURN TRUE;
END;
$$;
-- Records a cancellation Razorpay has accepted. Razorpay shows nothing for a
-- cancellation scheduled at the end of the period, so this table is the record.
CREATE FUNCTION public.schedule_subscription_cancel (
    p_razorpay_id TEXT,
    p_owner       UUID,
    p_immediate   BOOLEAN
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    PERFORM 1 FROM public.billing_accounts WHERE owner_id = p_owner FOR UPDATE;
    UPDATE public.subscriptions
    SET cancel_scheduled = TRUE,
        status = CASE WHEN p_immediate THEN 'cancelled' ELSE status END,
        updated_at = NOW()
    WHERE razorpay_id = p_razorpay_id
      AND owner_id = p_owner
      AND status NOT IN ('cancelled', 'completed', 'expired');
    IF NOT FOUND THEN
        RETURN FALSE;
    END IF;
    UPDATE public.billing_accounts
    SET plan_status = 'cancelled'
    WHERE owner_id = p_owner
      AND razorpay_subscription_id = p_razorpay_id;
    RETURN TRUE;
END;
$$;
-- Reserves the user's single open-subscription slot before Razorpay is called,
-- so repeated clicks and concurrent requests cannot create two subscriptions.
-- Returns {state: new | reuse | replace | busy | active, ...}.
CREATE FUNCTION public.claim_subscription_slot (
    p_owner    UUID,
    p_product  TEXT,
    p_currency TEXT,
    p_replace  TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    o public.subscriptions;
    v_id UUID;
BEGIN
    PERFORM 1 FROM public.billing_accounts WHERE owner_id = p_owner FOR UPDATE;
    DELETE FROM public.subscriptions
    WHERE owner_id = p_owner
      AND status = 'creating'
      AND created_at < NOW() - INTERVAL '2 minutes';
    SELECT * INTO o
    FROM public.subscriptions
    WHERE owner_id = p_owner
      AND status IN ('creating', 'created', 'authenticated', 'active', 'pending')
      AND NOT cancel_scheduled;
    IF FOUND THEN
        IF o.status = 'created' AND p_replace IS NOT NULL AND o.razorpay_id = p_replace THEN
            UPDATE public.subscriptions
            SET status = 'cancelled', updated_at = NOW()
            WHERE id = o.id;
        ELSIF o.status = 'created' AND o.product_id = p_product AND o.currency = p_currency THEN
            RETURN jsonb_build_object('state', 'reuse', 'razorpay_id', o.razorpay_id);
        ELSIF o.status = 'created' THEN
            RETURN jsonb_build_object('state', 'replace', 'razorpay_id', o.razorpay_id);
        ELSIF o.status = 'creating' THEN
            RETURN jsonb_build_object('state', 'busy');
        ELSE
            RETURN jsonb_build_object('state', 'active');
        END IF;
    END IF;
    INSERT INTO public.subscriptions (owner_id, product_id, currency)
    VALUES (p_owner, p_product, p_currency)
    RETURNING id INTO v_id;
    RETURN jsonb_build_object('state', 'new', 'id', v_id);
END;
$$;
-- =====================================================================
-- 06. REFUNDS
-- =====================================================================
-- Full refunds keep the existing rule: take back the credits that are still
-- unused (never below zero). Partial refunds are recorded and flagged for
-- review; credits change only once the refunds on a payment add up to the
-- whole amount. Returns unknown_payment, recorded or refunded.
CREATE FUNCTION public.apply_refund (
    p_refund JSONB
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    r        public.payment_refunds;
    p        public.payments;
    v_total  INTEGER;
    v_take   INTEGER;
BEGIN
    r := jsonb_populate_record(NULL::public.payment_refunds, p_refund);
    SELECT * INTO p FROM public.payments WHERE id = r.payment_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN 'unknown_payment';
    END IF;
    INSERT INTO public.payment_refunds (id, payment_id, amount, status, failure_reason)
    VALUES (r.id, r.payment_id, r.amount, r.status, r.failure_reason)
    ON CONFLICT (id) DO UPDATE
    SET status = EXCLUDED.status,
        failure_reason = EXCLUDED.failure_reason,
        updated_at = NOW()
    WHERE public.payment_refunds.status <> 'processed';
    SELECT COALESCE(SUM(amount), 0) INTO v_total
    FROM public.payment_refunds
    WHERE payment_id = p.id AND status = 'processed';
    UPDATE public.payments SET refunded_amount = LEAST(v_total, p.amount) WHERE id = p.id;
    IF p.status = 'captured' AND v_total >= p.amount THEN
        UPDATE public.payments SET status = 'refunded' WHERE id = p.id;
        v_take := LEAST(p.credits, GREATEST(public.ai_credit_balance(p.owner_id), 0));
        IF v_take > 0 THEN
            PERFORM public.add_credit_grant(p.owner_id, 'refund', p.id, -v_take, 'Payment refunded');
        END IF;
        RETURN 'refunded';
    END IF;
    IF p.status = 'captured' AND v_total > 0 THEN
        UPDATE public.payment_refunds SET needs_review = TRUE WHERE payment_id = p.id AND status = 'processed';
    END IF;
    RETURN 'recorded';
END;
$$;
-- =====================================================================
-- 07. WEBHOOK EVENTS AND JOB LOCKS
-- =====================================================================
-- TRUE when this delivery still needs processing (first time, or an earlier
-- attempt failed). A delivery already processed returns FALSE.
CREATE FUNCTION public.claim_webhook_event (
    p_id    TEXT,
    p_event TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    INSERT INTO public.webhook_events (id, event)
    VALUES (p_id, p_event)
    ON CONFLICT (id) DO NOTHING;
    IF FOUND THEN
        RETURN TRUE;
    END IF;
    RETURN EXISTS (SELECT 1 FROM public.webhook_events WHERE id = p_id AND processed_at IS NULL);
END;
$$;
-- TRUE when the caller got the lock. A crashed run frees itself after p_seconds.
CREATE FUNCTION public.try_lock_job (
    p_name    TEXT,
    p_seconds INTEGER
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    INSERT INTO public.billing_jobs (name, locked_until)
    VALUES (p_name, NOW() + make_interval(secs => p_seconds))
    ON CONFLICT (name) DO UPDATE
    SET locked_until = EXCLUDED.locked_until
    WHERE public.billing_jobs.locked_until < NOW();
    RETURN FOUND;
END;
$$;
-- Credit history (grants and consumed reservations) newest first, with a
-- running balance. p_limit is capped at 500.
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
            u.id::TEXT, -u.cost, 'interview', 'Interview',
            COALESCE(u.settled_at, u.created_at), a.interview_id, NULL
        FROM public.ai_credit_usage AS u
        LEFT JOIN public.attempts AS a ON a.id = u.id
        WHERE u.owner_id = p_owner
          AND u.state = 'consumed'
          AND u.cost > 0
    ),
    running AS (
        SELECT e.*, (SUM(e.edelta) OVER (ORDER BY e.ecreated, e.eid))::INTEGER AS ebalance
        FROM entries AS e
    )
    SELECT r.eid, r.edelta, r.ereason, r.enote, r.ebalance, r.ecreated, r.einterview, r.epayment
    FROM running AS r
    ORDER BY r.ecreated DESC, r.eid DESC
    LIMIT LEAST(GREATEST(p_limit, 1), 500);
$$;

-- =====================================================================
-- 09. ACCOUNT SESSIONS
-- =====================================================================
-- Active auth sessions for a user. The private function reads auth.sessions
-- (SECURITY DEFINER); the public wrapper exposes it to the backend as an RPC.
CREATE FUNCTION private.examify_sessions (
    p_owner UUID
)
RETURNS TABLE (
    id             UUID,
    device         TEXT,
    last_active_at TIMESTAMPTZ
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT
        s.id,
        COALESCE(NULLIF(LEFT(s.user_agent, 160), ''), 'Unknown device'),
        COALESCE(s.refreshed_at AT TIME ZONE 'UTC', s.created_at)
    FROM auth.sessions s
    WHERE s.user_id = p_owner
      AND (s.not_after IS NULL OR s.not_after > NOW())
    ORDER BY COALESCE(s.refreshed_at AT TIME ZONE 'UTC', s.created_at) DESC;
$$;

CREATE FUNCTION public.examify_sessions (
    p_owner UUID
)
RETURNS TABLE (
    id             UUID,
    device         TEXT,
    last_active_at TIMESTAMPTZ
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
    SELECT * FROM private.examify_sessions(p_owner);
$$;

-- =====================================================================
-- 10. ADMIN REPORTING
-- =====================================================================

-- Users list with search, filters, sorting and paging.
--   p_plan   : 'all', 'paid', or a plan name
--   p_status : 'all', 'low' (under 10 credits), or an account status
--   p_sort   : whitelisted column; anything else sorts by created_at
--   p_id     : return only this user
--   p_limit  : capped at 100
-- The sort column comes from a fixed list and is quoted with %I, so it
-- cannot inject SQL. Aggregate subqueries also filter by p_id, so a
-- single-user lookup does not aggregate every user.
-- shortcut: name/email search uses ILIKE '%q%' (no index), add pg_trgm
-- indexes if the user table grows beyond tens of thousands of rows.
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

    -- $1 q, $2 plan, $3 status, $4 limit, $5 offset, $6 user id.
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

-- Payments list with the buyer's name and email.
--   p_status : 'all' or a payment status
--   p_q      : matches name, email, payment id or Razorpay order id
--   p_limit  : capped at 100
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
    LIMIT LEAST(GREATEST(p_limit, 1), 100) OFFSET GREATEST(p_offset, 0);
$$;

-- Dashboard numbers for the last p_days days (1 to 366) as one JSON object:
--   totals   headline counts and sums
--   daily    per day: revenue, credits sold, credits used, signups
--   planMix  users per plan
--   topPacks credit packs by purchases and revenue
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
        COALESCE(p.name, pay.receipt_snapshot -> 'customer' ->> 'name', split_part(u.email, '@', 1)) AS user_name,
        COALESCE(u.email::TEXT, pay.receipt_snapshot -> 'customer' ->> 'email') AS user_email,
        pay.kind, pay.product_id, pay.amount, pay.currency, pay.credits, pay.status,
        pay.razorpay_order_id, pay.razorpay_subscription_id, pay.method, pay.created_at,
        COUNT(*) OVER () AS total
    FROM public.payments AS pay
    LEFT JOIN auth.users AS u ON u.id = pay.owner_id
    LEFT JOIN public.profiles AS p ON p.id = pay.owner_id
    WHERE (p_status = 'all' OR pay.status = p_status)
      AND (
          p_q IS NULL OR p_q = ''
          OR p.name ILIKE '%' || p_q || '%'
          OR u.email ILIKE '%' || p_q || '%'
          OR pay.receipt_snapshot -> 'customer' ->> 'name' ILIKE '%' || p_q || '%'
          OR pay.receipt_snapshot -> 'customer' ->> 'email' ILIKE '%' || p_q || '%'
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
    v_days   INTEGER := LEAST(GREATEST(COALESCE(p_days, 30), 1), 366);
    v_since  TIMESTAMPTZ := NOW() - make_interval(days => v_days);
    -- First day of the daily chart; the daily subqueries filter on it so
    -- they do not scan the full history.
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
                SELECT created_at::DATE AS day, ROUND(SUM(private.to_inr(amount, currency))) AS v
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
                SELECT product_id, COUNT(*) AS n, ROUND(SUM(private.to_inr(amount, currency))) AS inr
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
-- 11. FUNCTION PERMISSIONS
-- =====================================================================
-- Nothing is callable by clients. Only the trusted backend (service_role)
-- may execute these, so users cannot reserve credits, grant credits or
-- read admin reports directly.
REVOKE ALL ON FUNCTION
    private.to_inr(INTEGER, TEXT),
    private.create_profile(),
    private.create_preferences(),
    private.create_billing_account(),
    private.grant_signup_credits(),
    private.examify_sessions(UUID),
    public.claim_grading(UUID, UUID),
    public.finish_grading(UUID, UUID, JSONB, JSONB),
    public.open_voice_job(UUID, UUID),
    public.reserve_ai_use(UUID, TEXT),
    public.ai_credit_balance(UUID),
    public.reserve_ai_credit(UUID, UUID, TEXT, INTEGER, INTERVAL),
    public.settle_ai_credit(UUID, BOOLEAN),
    public.add_credit_grant(UUID, TEXT, TEXT, INTEGER, TEXT),
    public.save_credited_interview(UUID, JSONB),
    public.finish_credited_grading(UUID, UUID, JSONB, JSONB),
    public.open_credited_voice_job(UUID, UUID),
    public.checkpoint_credited_voice(UUID, UUID, JSONB, BOOLEAN, JSONB, BOOLEAN),
    public.save_credited_voice_setup(UUID, UUID, UUID, JSONB),
    public.apply_payment(JSONB, TIMESTAMPTZ),
    public.sync_subscription(TEXT, UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ),
    public.schedule_subscription_cancel(TEXT, UUID, BOOLEAN),
    public.claim_subscription_slot(UUID, TEXT, TEXT, TEXT),
    public.apply_refund(JSONB),
    public.claim_webhook_event(TEXT, TEXT),
    public.try_lock_job(TEXT, INTEGER),
    public.credit_ledger(UUID, INTEGER),
    public.examify_sessions(UUID),
    public.admin_users(TEXT, TEXT, TEXT, TEXT, BOOLEAN, INTEGER, INTEGER, UUID),
    public.admin_payments(TEXT, TEXT, INTEGER, INTEGER),
    public.admin_overview(INTEGER)
FROM PUBLIC, anon, authenticated;

-- The trigger functions and private.to_inr run as their owner, so they need
-- no grant. Everything else is granted to service_role.
GRANT EXECUTE ON FUNCTION
    private.examify_sessions(UUID),
    public.claim_grading(UUID, UUID),
    public.finish_grading(UUID, UUID, JSONB, JSONB),
    public.open_voice_job(UUID, UUID),
    public.reserve_ai_use(UUID, TEXT),
    public.ai_credit_balance(UUID),
    public.reserve_ai_credit(UUID, UUID, TEXT, INTEGER, INTERVAL),
    public.settle_ai_credit(UUID, BOOLEAN),
    public.add_credit_grant(UUID, TEXT, TEXT, INTEGER, TEXT),
    public.save_credited_interview(UUID, JSONB),
    public.finish_credited_grading(UUID, UUID, JSONB, JSONB),
    public.open_credited_voice_job(UUID, UUID),
    public.checkpoint_credited_voice(UUID, UUID, JSONB, BOOLEAN, JSONB, BOOLEAN),
    public.save_credited_voice_setup(UUID, UUID, UUID, JSONB),
    public.apply_payment(JSONB, TIMESTAMPTZ),
    public.sync_subscription(TEXT, UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ),
    public.schedule_subscription_cancel(TEXT, UUID, BOOLEAN),
    public.claim_subscription_slot(UUID, TEXT, TEXT, TEXT),
    public.apply_refund(JSONB),
    public.claim_webhook_event(TEXT, TEXT),
    public.try_lock_job(TEXT, INTEGER),
    public.credit_ledger(UUID, INTEGER),
    public.examify_sessions(UUID),
    public.admin_users(TEXT, TEXT, TEXT, TEXT, BOOLEAN, INTEGER, INTEGER, UUID),
    public.admin_payments(TEXT, TEXT, INTEGER, INTEGER),
    public.admin_overview(INTEGER)
TO service_role;


-- Phase 3 billing administration additions.
-- Admin filters and currency-preserving collection summaries.
ALTER TABLE public.payment_refunds
    ADD COLUMN razorpay_created_at TIMESTAMPTZ;

-- Every historical successful payment receives a permanent Examify receipt number.
UPDATE public.payments
SET receipt_no = nextval('public.receipt_seq')
WHERE status IN ('captured', 'refunded') AND receipt_no IS NULL;
SELECT setval(
    'public.receipt_seq',
    GREATEST(COALESCE((SELECT MAX(receipt_no) FROM public.payments), 0) + 1, 1),
    FALSE
);

DROP FUNCTION public.admin_payments(TEXT, TEXT, INTEGER, INTEGER);
CREATE FUNCTION public.admin_payments (
    p_status   TEXT DEFAULT 'all',
    p_q        TEXT DEFAULT NULL,
    p_currency TEXT DEFAULT NULL,
    p_from     TIMESTAMPTZ DEFAULT NULL,
    p_to       TIMESTAMPTZ DEFAULT NULL,
    p_limit    INTEGER DEFAULT 15,
    p_offset   INTEGER DEFAULT 0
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
    refunded_amount          INTEGER,
    receipt_no               BIGINT,
    invoice_id               TEXT,
    razorpay_invoice_url     TEXT,
    receipt_snapshot         JSONB,
    refunds                  JSONB,
    total                    BIGINT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT
        pay.id, pay.owner_id,
        COALESCE(p.name, pay.receipt_snapshot -> 'customer' ->> 'name', split_part(u.email, '@', 1)),
        COALESCE(u.email::TEXT, pay.receipt_snapshot -> 'customer' ->> 'email'),
        pay.kind, pay.product_id, pay.amount, pay.currency, pay.credits, pay.status,
        pay.razorpay_order_id, pay.razorpay_subscription_id, pay.method, pay.created_at,
        pay.refunded_amount, pay.receipt_no, pay.invoice_id, pay.razorpay_invoice_url,
        pay.receipt_snapshot, COALESCE(refunds.items, '[]'::JSONB),
        COUNT(*) OVER ()
    FROM public.payments AS pay
    LEFT JOIN auth.users AS u ON u.id = pay.owner_id
    LEFT JOIN public.profiles AS p ON p.id = pay.owner_id
    LEFT JOIN LATERAL (
        SELECT jsonb_agg(jsonb_build_object(
            'id', r.id,
            'amount', r.amount,
            'status', r.status,
            'created_at', COALESCE(r.razorpay_created_at, r.created_at)
        ) ORDER BY COALESCE(r.razorpay_created_at, r.created_at), r.id) AS items
        FROM public.payment_refunds AS r
        WHERE r.payment_id = pay.id
    ) AS refunds ON TRUE
    WHERE (p_status = 'all' OR pay.status = p_status)
      AND (p_currency IS NULL OR pay.currency = p_currency)
      AND (p_from IS NULL OR pay.created_at >= p_from)
      AND (p_to IS NULL OR pay.created_at < p_to)
      AND (
          p_q IS NULL OR p_q = ''
          OR p.name ILIKE '%' || p_q || '%'
          OR u.email ILIKE '%' || p_q || '%'
          OR pay.receipt_snapshot -> 'customer' ->> 'name' ILIKE '%' || p_q || '%'
          OR pay.receipt_snapshot -> 'customer' ->> 'email' ILIKE '%' || p_q || '%'
          OR pay.id ILIKE '%' || p_q || '%'
          OR pay.razorpay_order_id ILIKE '%' || p_q || '%'
          OR pay.razorpay_subscription_id ILIKE '%' || p_q || '%'
          OR pay.invoice_id ILIKE '%' || p_q || '%'
      )
    ORDER BY pay.created_at DESC, pay.id
    LIMIT LEAST(GREATEST(p_limit, 1), 100) OFFSET GREATEST(p_offset, 0);
$$;
REVOKE ALL ON FUNCTION public.admin_payments(TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, INTEGER, INTEGER)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_payments(TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, INTEGER, INTEGER)
    TO service_role;

CREATE FUNCTION public.admin_billing_summary(p_from TIMESTAMPTZ DEFAULT NULL)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT jsonb_build_object(
        'currencies', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'currency', c.currency,
                'capturedAmount', c.gross,
                'refundedAmount', c.refunds,
                'netCollections', c.gross - c.refunds,
                'packCollections', c.packs,
                'subscriptionCollections', c.plans,
                'capturedPayments', c.captured_count,
                'failedPayments', c.failed_count,
                'pendingPayments', c.pending_count,
                'creditsPurchased', c.credits
            ) ORDER BY c.currency)
            FROM (
                SELECT currency,
                    COALESCE(SUM(amount) FILTER (WHERE status IN ('captured','refunded')),0) AS gross,
                    COALESCE(SUM(refunded_amount),0) AS refunds,
                    COALESCE(SUM(amount - refunded_amount) FILTER (WHERE kind='pack' AND status IN ('captured','refunded')),0) AS packs,
                    COALESCE(SUM(amount - refunded_amount) FILTER (WHERE kind='plan' AND status IN ('captured','refunded')),0) AS plans,
                    COUNT(*) FILTER (WHERE status IN ('captured','refunded')) AS captured_count,
                    COUNT(*) FILTER (WHERE status='failed') AS failed_count,
                    COUNT(*) FILTER (WHERE status='pending') AS pending_count,
                    COALESCE(SUM(credits) FILTER (WHERE status IN ('captured','refunded')),0) AS credits
                FROM public.payments
                WHERE p_from IS NULL OR created_at >= p_from
                GROUP BY currency
            ) AS c
        ), '[]'::JSONB),
        'activeSubscriptions', (
            SELECT COUNT(*) FROM public.billing_accounts
            WHERE plan <> 'free' AND plan_status = 'active'
        ),
        'creditsAllocated', (
            SELECT COALESCE(SUM(amount),0) FROM private.ai_credit_grants
            WHERE source IN ('pack','plan') AND amount > 0
              AND (p_from IS NULL OR created_at >= p_from)
        ),
        'paymentsMissingCreditGrant', (
            SELECT COUNT(*) FROM public.payments AS p
            WHERE p.status = 'captured' AND p.owner_id IS NOT NULL
              AND (p_from IS NULL OR p.created_at >= p_from)
              AND NOT EXISTS (
                  SELECT 1 FROM private.ai_credit_grants AS g
                  WHERE g.owner_id = p.owner_id
                    AND g.source = p.kind
                    AND g.external_reference = p.id
                    AND g.amount = p.credits
              )
        ),
        'paymentsMissingReceiptNumber', (
            SELECT COUNT(*) FROM public.payments
            WHERE status IN ('captured','refunded') AND receipt_no IS NULL
              AND (p_from IS NULL OR created_at >= p_from)
        ),
        'duplicateCapturedOrders', (
            SELECT COUNT(*) FROM (
                SELECT razorpay_order_id
                FROM public.payments
                WHERE status IN ('captured','refunded') AND razorpay_order_id IS NOT NULL
                  AND (p_from IS NULL OR created_at >= p_from)
                GROUP BY razorpay_order_id
                HAVING COUNT(*) > 1
            ) AS duplicates
        ),
        'paymentsMissingProviderReference', (
            SELECT COUNT(*) FROM public.payments
            WHERE status IN ('captured','refunded')
              AND ((kind = 'pack' AND razorpay_order_id IS NULL)
                OR (kind = 'plan' AND razorpay_subscription_id IS NULL))
              AND (p_from IS NULL OR created_at >= p_from)
        )
    );
$$;
REVOKE ALL ON FUNCTION public.admin_billing_summary(TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_billing_summary(TIMESTAMPTZ) TO service_role;

CREATE FUNCTION public.ensure_payment_receipt(p_owner UUID, p_payment_id TEXT)
RETURNS BIGINT
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_receipt_no BIGINT;
BEGIN
    UPDATE public.payments
    SET receipt_no = nextval('public.receipt_seq')
    WHERE id = p_payment_id AND owner_id = p_owner
      AND status IN ('captured','refunded') AND receipt_no IS NULL
    RETURNING receipt_no INTO v_receipt_no;
    IF FOUND THEN RETURN v_receipt_no; END IF;
    SELECT receipt_no INTO v_receipt_no
    FROM public.payments
    WHERE id = p_payment_id AND owner_id = p_owner
      AND status IN ('captured','refunded');
    RETURN v_receipt_no;
END;
$$;
REVOKE ALL ON FUNCTION public.ensure_payment_receipt(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ensure_payment_receipt(UUID, TEXT) TO service_role;

-- A new adjustment carries the actor independently of its human-readable note.
ALTER TABLE private.ai_credit_grants ADD COLUMN admin_actor UUID;
CREATE UNIQUE INDEX ai_credit_admin_request ON private.ai_credit_grants (external_reference)
    WHERE source = 'admin' AND admin_actor IS NOT NULL;

CREATE FUNCTION public.adjust_admin_credits(
    p_owner UUID, p_admin UUID, p_request UUID, p_delta INTEGER, p_note TEXT
) RETURNS TEXT LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
    prior private.ai_credit_grants;
BEGIN
    PERFORM 1 FROM public.billing_accounts
    WHERE owner_id = p_admin AND role = 'admin' AND status = 'active' FOR SHARE;
    IF NOT FOUND THEN RETURN 'forbidden'; END IF;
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
    INSERT INTO private.ai_credit_grants (owner_id, source, external_reference, amount, note, admin_actor)
    VALUES (p_owner, 'admin', p_request::text, p_delta, btrim(p_note) || ' (admin ' || p_admin::text || ')', p_admin);
    RETURN 'applied';
END;
$$;

CREATE FUNCTION public.expire_cancelled_plan(
    p_owner UUID, p_subscription TEXT, p_plan TEXT, p_expiry TIMESTAMPTZ
) RETURNS public.billing_accounts LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
    account public.billing_accounts;
BEGIN
    SELECT * INTO STRICT account FROM public.billing_accounts WHERE owner_id = p_owner FOR UPDATE;
    IF account.plan_status = 'cancelled' AND account.plan <> 'free' AND account.plan = p_plan
       AND account.razorpay_subscription_id IS NOT DISTINCT FROM p_subscription
       AND account.plan_renews_at = p_expiry AND p_expiry <= clock_timestamp() THEN
        UPDATE public.billing_accounts SET plan = 'free', plan_status = NULL, plan_renews_at = NULL,
            razorpay_subscription_id = NULL WHERE owner_id = p_owner RETURNING * INTO account;
    END IF;
    RETURN account;
END;
$$;
REVOKE ALL ON FUNCTION public.adjust_admin_credits(UUID,UUID,UUID,INTEGER,TEXT),
    public.expire_cancelled_plan(UUID,TEXT,TEXT,TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.adjust_admin_credits(UUID,UUID,UUID,INTEGER,TEXT),
    public.expire_cancelled_plan(UUID,TEXT,TEXT,TIMESTAMPTZ) TO service_role;

-- Restrictive policies are ANDed with existing ownership/visibility policies.
-- This private function reads only the authenticated caller's current account state.
CREATE FUNCTION private.current_account_active() RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
    SELECT EXISTS (SELECT 1 FROM public.billing_accounts
        WHERE owner_id = (SELECT auth.uid()) AND status = 'active');
$$;
REVOKE ALL ON FUNCTION private.current_account_active() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.current_account_active() TO authenticated;
DO $$
DECLARE table_name TEXT;
BEGIN
    FOREACH table_name IN ARRAY ARRAY['profiles','user_preferences','interviews','attempts','feedback','ai_credit_usage'] LOOP
        EXECUTE format('CREATE POLICY active_account ON public.%I AS RESTRICTIVE FOR ALL TO authenticated
            USING ((SELECT private.current_account_active())) WITH CHECK ((SELECT private.current_account_active()))', table_name);
    END LOOP;
END;
$$;

ALTER TABLE public.billing_accounts
    ADD COLUMN deletion_pending BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN deletion_token UUID,
    ADD COLUMN deletion_lease_until TIMESTAMPTZ,
    ADD COLUMN deletion_confirmed_ids TEXT[];

CREATE TABLE public.pack_checkouts (
    token UUID PRIMARY KEY,
    owner_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    product_id TEXT NOT NULL,
    currency TEXT NOT NULL CHECK (currency IN ('INR','USD')),
    amount INTEGER NOT NULL CHECK (amount > 0),
    credits INTEGER NOT NULL CHECK (credits > 0),
    razorpay_order_id TEXT UNIQUE,
    lease_until TIMESTAMPTZ
);
CREATE INDEX pack_checkouts_owner ON public.pack_checkouts(owner_id);
ALTER TABLE public.pack_checkouts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pack_checkouts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.pack_checkouts TO service_role;

CREATE FUNCTION public.claim_pack_checkout(
    p_owner UUID, p_token UUID, p_product TEXT, p_currency TEXT, p_amount INTEGER, p_credits INTEGER
) RETURNS BOOLEAN LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
    PERFORM 1 FROM public.billing_accounts WHERE owner_id = p_owner
        AND status = 'active' AND NOT deletion_pending FOR UPDATE;
    IF NOT FOUND THEN RETURN FALSE; END IF;
    INSERT INTO public.pack_checkouts (token,owner_id,product_id,currency,amount,credits,lease_until)
    VALUES (p_token,p_owner,p_product,p_currency,p_amount,p_credits,clock_timestamp() + interval '5 minutes')
    ON CONFLICT (token) DO NOTHING;
    RETURN FOUND;
END;
$$;

CREATE FUNCTION public.finish_pack_checkout(p_owner UUID,p_token UUID,p_order_id TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE a public.billing_accounts;
BEGIN
    SELECT * INTO a FROM public.billing_accounts WHERE owner_id = p_owner FOR UPDATE;
    IF NOT FOUND THEN RETURN FALSE; END IF;
    UPDATE public.pack_checkouts SET lease_until = NULL, razorpay_order_id = p_order_id
    WHERE owner_id = p_owner AND token = p_token
      AND (razorpay_order_id = p_order_id OR (razorpay_order_id IS NULL AND lease_until IS NOT NULL));
    RETURN FOUND AND a.status = 'active' AND NOT a.deletion_pending;
END;
$$;

CREATE FUNCTION public.finish_subscription_slot(p_owner UUID,p_token UUID,p_razorpay_id TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE a public.billing_accounts;
BEGIN
    SELECT * INTO a FROM public.billing_accounts WHERE owner_id = p_owner FOR UPDATE;
    IF NOT FOUND OR NULLIF(btrim(p_razorpay_id),'') IS NULL THEN RETURN FALSE; END IF;
    UPDATE public.subscriptions SET razorpay_id = p_razorpay_id,
        status = CASE WHEN status = 'creating' THEN 'created' ELSE status END, updated_at = now()
    WHERE id = p_token AND owner_id = p_owner AND
        ((status = 'creating' AND razorpay_id IS NULL) OR razorpay_id = p_razorpay_id);
    RETURN FOUND AND a.status = 'active' AND NOT a.deletion_pending;
END;
$$;

-- Caller holds the owner's billing_accounts row lock for both of these reads.
CREATE FUNCTION private.recurring_ids(p_owner UUID) RETURNS TEXT[]
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
    SELECT ARRAY(SELECT id FROM (
        SELECT razorpay_id AS id FROM public.subscriptions WHERE owner_id = p_owner
        UNION SELECT razorpay_subscription_id FROM public.billing_accounts WHERE owner_id = p_owner
        UNION SELECT razorpay_subscription_id FROM public.payments WHERE owner_id = p_owner
    ) known WHERE id IS NOT NULL ORDER BY id);
$$;
CREATE FUNCTION private.checkout_in_progress(p_owner UUID) RETURNS BOOLEAN
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
    SELECT EXISTS(SELECT 1 FROM public.subscriptions WHERE owner_id = p_owner AND status = 'creating')
        OR EXISTS(SELECT 1 FROM public.pack_checkouts WHERE owner_id = p_owner AND razorpay_order_id IS NULL
            AND lease_until > clock_timestamp());
$$;

CREATE FUNCTION public.begin_account_deletion(p_owner UUID,p_token UUID) RETURNS JSONB
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE a public.billing_accounts;
BEGIN
    SELECT * INTO STRICT a FROM public.billing_accounts WHERE owner_id = p_owner FOR UPDATE;
    IF p_token IS NULL THEN RAISE EXCEPTION 'Missing deletion token'; END IF;
    IF a.deletion_token IS DISTINCT FROM p_token AND a.deletion_lease_until > clock_timestamp() THEN
        RETURN jsonb_build_object('state','busy');
    END IF;
    UPDATE public.billing_accounts SET deletion_pending = TRUE WHERE owner_id = p_owner;
    IF private.checkout_in_progress(p_owner) THEN RETURN jsonb_build_object('state','checkout'); END IF;
    UPDATE public.billing_accounts SET deletion_token = p_token,
        deletion_lease_until = clock_timestamp() + interval '5 minutes', deletion_confirmed_ids = NULL
    WHERE owner_id = p_owner;
    RETURN jsonb_build_object('state','ready','subscription_ids',private.recurring_ids(p_owner));
END;
$$;

CREATE FUNCTION public.release_account_deletion(p_owner UUID,p_token UUID) RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
    UPDATE public.billing_accounts SET deletion_token = NULL, deletion_lease_until = NULL, deletion_confirmed_ids = NULL
    WHERE owner_id = p_owner AND deletion_token = p_token;
    RETURN FOUND;
END;
$$;

CREATE FUNCTION public.authorize_account_deletion(p_owner UUID,p_token UUID,p_confirmed_ids TEXT[]) RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
    PERFORM 1 FROM public.billing_accounts WHERE owner_id = p_owner AND deletion_pending
        AND deletion_token = p_token AND deletion_lease_until > clock_timestamp() FOR UPDATE;
    IF NOT FOUND OR p_confirmed_ids IS NULL OR private.checkout_in_progress(p_owner)
       OR NOT (private.recurring_ids(p_owner) <@ p_confirmed_ids) THEN RETURN FALSE; END IF;
    UPDATE public.billing_accounts SET deletion_confirmed_ids = p_confirmed_ids,
        deletion_lease_until = clock_timestamp() + interval '5 minutes' WHERE owner_id = p_owner;
    RETURN TRUE;
END;
$$;

-- Supabase Auth deletes the row in a separate transaction. Recheck inside that transaction,
-- after serializing with checkouts and subscription synchronization.
CREATE FUNCTION private.guard_auth_user_deletion() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE a public.billing_accounts;
BEGIN
    SELECT * INTO a FROM public.billing_accounts WHERE owner_id = OLD.id FOR UPDATE;
    IF NOT FOUND THEN RETURN OLD; END IF;
    IF private.checkout_in_progress(OLD.id)
       OR ((a.deletion_pending OR cardinality(private.recurring_ids(OLD.id)) > 0)
           AND (a.deletion_token IS NULL OR a.deletion_lease_until IS NULL OR a.deletion_lease_until <= clock_timestamp()
                OR a.deletion_confirmed_ids IS NULL OR NOT (private.recurring_ids(OLD.id) <@ a.deletion_confirmed_ids))) THEN
        RAISE EXCEPTION 'Billing cancellation must be confirmed before deletion';
    END IF;
    RETURN OLD;
END;
$$;
CREATE TRIGGER require_billing_cancellation BEFORE DELETE ON auth.users
    FOR EACH ROW EXECUTE FUNCTION private.guard_auth_user_deletion();

REVOKE ALL ON FUNCTION private.recurring_ids(UUID),private.checkout_in_progress(UUID),
    private.guard_auth_user_deletion(),public.claim_pack_checkout(UUID,UUID,TEXT,TEXT,INTEGER,INTEGER),
    public.finish_pack_checkout(UUID,UUID,TEXT),public.finish_subscription_slot(UUID,UUID,TEXT),
    public.begin_account_deletion(UUID,UUID),public.release_account_deletion(UUID,UUID),
    public.authorize_account_deletion(UUID,UUID,TEXT[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.recurring_ids(UUID),private.checkout_in_progress(UUID),
    public.claim_pack_checkout(UUID,UUID,TEXT,TEXT,INTEGER,INTEGER),public.finish_pack_checkout(UUID,UUID,TEXT),
    public.finish_subscription_slot(UUID,UUID,TEXT),public.begin_account_deletion(UUID,UUID),
    public.release_account_deletion(UUID,UUID),public.authorize_account_deletion(UUID,UUID,TEXT[]) TO service_role;

CREATE OR REPLACE FUNCTION public.claim_subscription_slot (
    p_owner    UUID,
    p_product  TEXT,
    p_currency TEXT,
    p_replace  TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    o public.subscriptions;
    account public.billing_accounts;
    v_id UUID;
BEGIN
    SELECT * INTO account FROM public.billing_accounts WHERE owner_id = p_owner FOR UPDATE;
    IF NOT FOUND OR account.status <> 'active' THEN RETURN jsonb_build_object('state','suspended'); END IF;
    IF account.deletion_pending THEN RETURN jsonb_build_object('state','deleting'); END IF;
    -- A timed-out create can still correspond to a live Razorpay subscription. Recovery must resolve it.
    SELECT * INTO o
    FROM public.subscriptions
    WHERE owner_id = p_owner
      AND status IN ('creating', 'created', 'authenticated', 'active', 'pending')
      AND NOT cancel_scheduled;
    IF FOUND THEN
        IF o.status = 'created' AND p_replace IS NOT NULL AND o.razorpay_id = p_replace THEN
            UPDATE public.subscriptions
            SET status = 'cancelled', updated_at = NOW()
            WHERE id = o.id;
        ELSIF o.status = 'created' AND o.product_id = p_product AND o.currency = p_currency THEN
            RETURN jsonb_build_object('state', 'reuse', 'razorpay_id', o.razorpay_id);
        ELSIF o.status = 'created' THEN
            RETURN jsonb_build_object('state', 'replace', 'razorpay_id', o.razorpay_id);
        ELSIF o.status = 'creating' THEN
            RETURN jsonb_build_object('state', 'busy');
        ELSE
            RETURN jsonb_build_object('state', 'active');
        END IF;
    END IF;
    INSERT INTO public.subscriptions (owner_id, product_id, currency)
    VALUES (p_owner, p_product, p_currency)
    RETURNING id INTO v_id;
    RETURN jsonb_build_object('state', 'new', 'id', v_id);
END;
$$;
CREATE OR REPLACE FUNCTION public.apply_refund(p_refund JSONB)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    r public.payment_refunds;
    p public.payments;
    existing_refund public.payment_refunds;
    v_total INTEGER;
    v_take INTEGER;
BEGIN
    r := jsonb_populate_record(NULL::public.payment_refunds, p_refund);
    SELECT * INTO p FROM public.payments WHERE id = r.payment_id FOR UPDATE;
    IF NOT FOUND THEN RETURN 'unknown_payment'; END IF;
    IF p.status NOT IN ('captured','refunded') THEN RETURN 'uncaptured_payment'; END IF;
    INSERT INTO public.payment_refunds (id, payment_id, amount, status, failure_reason, razorpay_created_at)
    VALUES (r.id, r.payment_id, r.amount, r.status, r.failure_reason, r.razorpay_created_at)
    ON CONFLICT (id) DO UPDATE
    SET status = EXCLUDED.status,
        failure_reason = EXCLUDED.failure_reason,
        razorpay_created_at = COALESCE(public.payment_refunds.razorpay_created_at, EXCLUDED.razorpay_created_at),
        updated_at = NOW()
    WHERE public.payment_refunds.payment_id = EXCLUDED.payment_id
      AND public.payment_refunds.amount = EXCLUDED.amount
      AND public.payment_refunds.status <> 'processed';
    SELECT * INTO existing_refund FROM public.payment_refunds WHERE id = r.id;
    IF existing_refund.payment_id <> r.payment_id OR existing_refund.amount <> r.amount THEN
        RETURN 'refund_mismatch';
    END IF;
    SELECT COALESCE(SUM(amount),0) INTO v_total FROM public.payment_refunds
    WHERE payment_id = p.id AND status = 'processed';
    -- Provider-confirmed full refunds can arrive before their individual refund events.
    UPDATE public.payments SET refunded_amount = CASE WHEN p.status = 'refunded' THEN p.amount
        ELSE LEAST(v_total, p.amount) END WHERE id = p.id;
    IF p.status = 'captured' AND v_total >= p.amount THEN
        UPDATE public.payments SET status = 'refunded' WHERE id = p.id;
        PERFORM 1 FROM private.ai_credit_grants WHERE owner_id = p.owner_id
            AND source = 'complimentary' AND external_reference = 'signup' FOR UPDATE;
        v_take := LEAST(p.credits, GREATEST(public.ai_credit_balance(p.owner_id),0));
        IF v_take > 0 THEN PERFORM public.add_credit_grant(p.owner_id,'refund',p.id,-v_take,'Payment refunded'); END IF;
        RETURN 'refunded';
    END IF;
    IF p.status = 'captured' AND v_total > 0 THEN
        UPDATE public.payment_refunds SET needs_review = TRUE WHERE payment_id = p.id AND status = 'processed';
    END IF;
    RETURN 'recorded';
END;
$$;

CREATE OR REPLACE FUNCTION public.apply_payment (
    p_payment    JSONB,
    p_renews_at  TIMESTAMPTZ DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v public.payments;
    existing_payment public.payments;
    u auth.users;
    profile_name TEXT;
    grant_added BOOLEAN := FALSE;
BEGIN
    v := jsonb_populate_record(NULL::public.payments, p_payment);
    IF v.owner_id IS NULL AND NOT (
        v.kind = 'pack' AND v.razorpay_subscription_id IS NULL AND EXISTS (
            SELECT 1 FROM public.pack_checkouts AS c
            WHERE c.razorpay_order_id = v.razorpay_order_id AND c.owner_id IS NULL
              AND c.product_id = v.product_id AND c.amount = v.amount AND c.currency = v.currency
              AND c.credits = v.credits
        )
    ) THEN
        RAISE EXCEPTION 'Archived checkout does not match payment';
    END IF;
    INSERT INTO public.payments (
        id, owner_id, kind, product_id, amount, currency, credits, status,
        razorpay_order_id, razorpay_subscription_id, method,
        receipt_url, invoice_id, razorpay_invoice_url,
        failure_reason, captured_at, created_at, refunded_amount
    )
    VALUES (
        v.id, v.owner_id, v.kind, v.product_id, v.amount, v.currency, v.credits, v.status,
        v.razorpay_order_id, v.razorpay_subscription_id, v.method,
        v.receipt_url, v.invoice_id,
        COALESCE(v.razorpay_invoice_url, v.receipt_url),
        v.failure_reason,
        CASE WHEN v.status IN ('captured','refunded') THEN COALESCE(v.created_at, NOW()) END,
        COALESCE(v.created_at, NOW()),
        CASE WHEN v.status = 'refunded' THEN v.amount ELSE 0 END
    )
    ON CONFLICT (id) DO UPDATE
    SET status = EXCLUDED.status,
        method = COALESCE(EXCLUDED.method, public.payments.method),
        receipt_url = COALESCE(EXCLUDED.receipt_url, public.payments.receipt_url),
        invoice_id = COALESCE(EXCLUDED.invoice_id, public.payments.invoice_id),
        razorpay_invoice_url = COALESCE(EXCLUDED.razorpay_invoice_url, public.payments.razorpay_invoice_url),
        failure_reason = NULL,
        captured_at = EXCLUDED.captured_at,
        refunded_amount = EXCLUDED.refunded_amount
    WHERE public.payments.status IN ('failed', 'pending')
      AND EXCLUDED.status IN ('captured','refunded')
      AND public.payments.owner_id IS NOT DISTINCT FROM EXCLUDED.owner_id
      AND public.payments.kind = EXCLUDED.kind AND public.payments.product_id = EXCLUDED.product_id
      AND public.payments.amount = EXCLUDED.amount AND public.payments.currency = EXCLUDED.currency
      AND public.payments.credits = EXCLUDED.credits
      AND public.payments.razorpay_order_id IS NOT DISTINCT FROM EXCLUDED.razorpay_order_id
      AND public.payments.razorpay_subscription_id IS NOT DISTINCT FROM EXCLUDED.razorpay_subscription_id;

    IF NOT FOUND OR v.status NOT IN ('captured','refunded') THEN
        SELECT * INTO existing_payment FROM public.payments WHERE id = v.id FOR UPDATE;
        IF FOUND
           AND v.status IN ('captured','refunded')
           AND existing_payment.status IN ('captured','refunded')
           AND existing_payment.owner_id IS NOT DISTINCT FROM v.owner_id
           AND existing_payment.kind = v.kind
           AND existing_payment.product_id = v.product_id
           AND existing_payment.amount = v.amount
           AND existing_payment.currency = v.currency
           AND existing_payment.razorpay_order_id IS NOT DISTINCT FROM v.razorpay_order_id
           AND existing_payment.razorpay_subscription_id IS NOT DISTINCT FROM v.razorpay_subscription_id THEN
            UPDATE public.payments
            SET receipt_url = COALESCE(receipt_url, v.receipt_url),
                invoice_id = COALESCE(invoice_id, v.invoice_id),
                razorpay_invoice_url = COALESCE(razorpay_invoice_url, v.razorpay_invoice_url, v.receipt_url)
            WHERE id = v.id;
            IF v.status = 'captured' AND existing_payment.status = 'captured' AND existing_payment.owner_id IS NOT NULL THEN
                grant_added := public.add_credit_grant(
                    existing_payment.owner_id,
                    existing_payment.kind,
                    existing_payment.id,
                    existing_payment.credits,
                    CASE existing_payment.kind WHEN 'pack' THEN 'Credit pack: ' ELSE 'Plan: ' END
                        || existing_payment.product_id
                );
            END IF;
            RETURN grant_added;
        END IF;

        IF v.status IN ('captured','refunded') AND (existing_payment.owner_id IS NOT NULL OR v.owner_id IS NULL) THEN
            RAISE EXCEPTION 'Capture conflicts with recorded payment';
        END IF;
        RETURN FALSE;
    END IF;

    UPDATE public.payments
    SET receipt_no = nextval('public.receipt_seq')
    WHERE id = v.id AND receipt_no IS NULL;

    SELECT user_row.* INTO u
    FROM auth.users AS user_row
    WHERE user_row.id = v.owner_id;
    SELECT p.name INTO profile_name
    FROM public.profiles AS p
    WHERE p.id = v.owner_id;

    UPDATE public.payments AS p
    SET receipt_snapshot = COALESCE(p.receipt_snapshot, '{}'::JSONB)
        || COALESCE(v.receipt_snapshot, '{}'::JSONB)
        || jsonb_build_object(
            'receipt_no', p.receipt_no,
            'payment_id', p.id,
            'order_id', p.razorpay_order_id,
            'subscription_id', p.razorpay_subscription_id,
            'invoice_id', p.invoice_id,
            'kind', p.kind,
            'product_id', p.product_id,
            'credits', p.credits,
            'amount_minor', p.amount,
            'currency', p.currency,
            'payment_method', p.method,
            'payment_status', p.status,
            'payment_at', COALESCE(p.captured_at, p.created_at),
            'business', COALESCE(v.receipt_snapshot -> 'business', jsonb_build_object('name', 'Examify')),
            'customer', COALESCE(v.receipt_snapshot -> 'customer', jsonb_strip_nulls(jsonb_build_object(
                'email', u.email,
                'name', COALESCE(profile_name, u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name')
            )))
        )
    WHERE p.id = v.id AND p.receipt_snapshot IS NULL;

    -- Full refunds and post-deletion packs retain the financial record without issuing credits.
    IF v.status = 'refunded' OR v.owner_id IS NULL THEN RETURN FALSE; END IF;
    grant_added := public.add_credit_grant(
        v.owner_id,
        v.kind,
        v.id,
        v.credits,
        CASE v.kind WHEN 'pack' THEN 'Credit pack: ' ELSE 'Plan: ' END || v.product_id
    );
    IF v.kind = 'plan' AND v.razorpay_subscription_id IS NOT NULL THEN
        PERFORM public.sync_subscription(
            v.razorpay_subscription_id, v.owner_id, v.product_id, v.currency,
            'active', p_renews_at, COALESCE(v.created_at, NOW())
        );
    END IF;
    RETURN TRUE;
END;
$$;
GRANT EXECUTE ON FUNCTION public.apply_payment(JSONB, TIMESTAMPTZ) TO service_role;
REVOKE ALL ON FUNCTION public.apply_payment(JSONB,TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
COMMIT;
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

-- Centralized RBAC
BEGIN;

CREATE TABLE public.roles (
    id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
    name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
    description text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
    system_role boolean NOT NULL DEFAULT false,
    active boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX roles_unique_name ON public.roles(lower(trim(name)));
CREATE TABLE public.permissions (id text PRIMARY KEY, module text NOT NULL);
CREATE TABLE public.role_permissions (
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
('user','User','Public customer account.',true);
INSERT INTO public.permissions VALUES
('admin.access','Administration'),('users.view','User management'),('users.create','User management'),
('users.invite','User management'),('users.update','User management'),('users.block','User management'),
('users.delete','User management'),('roles.view','Roles'),('roles.assign','Roles'),('roles.create','Roles'),
('roles.update','Roles'),('roles.delete','Roles'),('permissions.manage','Roles'),
('employees.view','Employee management'),('employees.manage','Employee management'),
('billing.view','Billing'),('credits.manage','Billing'),('billing.reconcile','Billing'),
('payments.view','Billing'),('subscriptions.view','Subscriptions'),('subscriptions.cancel','Subscriptions'),
('audit.view','Security'),('analytics.view','Analytics');
INSERT INTO public.role_permissions
SELECT r.id,p.id FROM public.roles r CROSS JOIN public.permissions p WHERE r.id IN ('super_admin','admin');
INSERT INTO public.role_permissions VALUES
('hr','admin.access'),('hr','employees.view'),('hr','employees.manage'),
('support','admin.access'),('support','users.view'),('support','subscriptions.view'),
('finance','admin.access'),('finance','billing.view'),('finance','payments.view'),('finance','subscriptions.view');

DROP TRIGGER protect_last_active_admin ON public.billing_accounts;
DROP FUNCTION private.guard_last_active_admin();
INSERT INTO public.billing_accounts(owner_id)
SELECT id FROM auth.users
ON CONFLICT(owner_id) DO NOTHING;
ALTER TABLE public.billing_accounts DROP CONSTRAINT billing_accounts_role_check,
    ADD FOREIGN KEY(role) REFERENCES public.roles(id),
    ADD account_type text NOT NULL DEFAULT 'customer' CHECK(account_type IN ('customer','staff')),
    ADD employee_id text, ADD department text;
CREATE INDEX accounts_by_role ON public.billing_accounts(role,status);
CREATE UNIQUE INDEX employee_identifier ON public.billing_accounts(lower(trim(employee_id))) WHERE employee_id IS NOT NULL;
ALTER TABLE public.admin_audit_log DROP CONSTRAINT admin_audit_log_action_check;
-- NULL actor is reserved for the migration and automatic account initialization.
ALTER TABLE public.admin_audit_log ALTER COLUMN admin_id DROP NOT NULL;
CREATE INDEX admin_role_history ON public.admin_audit_log(affected_user_id,created_at) WHERE action='role.assign';
UPDATE public.billing_accounts SET account_type='staff' WHERE role='admin';
UPDATE public.billing_accounts SET role='super_admin' WHERE owner_id=(
    SELECT b.owner_id FROM public.billing_accounts b JOIN auth.users u ON u.id=b.owner_id
    WHERE b.role='admin' AND b.status='active' AND b.deletion_token IS NULL
      AND (u.invited_at IS NULL OR u.email_confirmed_at IS NOT NULL)
    ORDER BY u.created_at,u.id LIMIT 1
);
INSERT INTO public.admin_audit_log(affected_user_id,action,reason,previous_state,new_state,result)
SELECT owner_id,'role.assign','RBAC migration',jsonb_build_object('role',CASE WHEN role='super_admin' THEN 'admin' ELSE role END),jsonb_build_object('role',role),'success'
FROM public.billing_accounts WHERE account_type='staff';

CREATE VIEW public.account_access WITH (security_invoker=true) AS
SELECT b.owner_id,b.status,CASE WHEN r.active AND b.deletion_token IS NULL THEN b.role ELSE '' END AS role,b.account_type, ARRAY(
    SELECT p.permission_id FROM public.role_permissions p
    WHERE p.role_id=b.role AND r.active AND b.status='active' AND b.deletion_token IS NULL
) AS permissions FROM public.billing_accounts b JOIN public.roles r ON r.id=b.role;

CREATE VIEW public.role_directory WITH (security_invoker=true) AS
SELECT r.*, ARRAY(SELECT permission_id FROM public.role_permissions WHERE role_id=r.id ORDER BY permission_id) AS permissions,
    (SELECT count(*) FROM public.billing_accounts WHERE role=r.id) AS assigned
FROM public.roles r;

-- Delegation compares the complete assigned permission set, even for inactive roles.
CREATE FUNCTION private.can_delegate(actor uuid, target_role text) RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT EXISTS (SELECT 1 FROM public.account_access a JOIN public.role_directory r ON r.id=target_role
 WHERE a.owner_id=actor AND 'admin.access'=ANY(a.permissions)
 AND (r.id<>'super_admin' OR a.role='super_admin')
 AND (r.id<>'admin' OR a.role IN ('admin','super_admin'))
 AND r.permissions <@ a.permissions)
$$;

CREATE FUNCTION public.rbac_target(p_actor uuid,p_target uuid,p_permission text) RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM public.account_access a JOIN public.billing_accounts b ON b.owner_id=p_target
 WHERE a.owner_id=p_actor AND a.owner_id<>p_target AND p_permission=ANY(a.permissions)
 AND private.can_delegate(p_actor,b.role) AND (p_permission<>'employees.manage' OR b.account_type='staff'))
$$;

CREATE FUNCTION public.target_actions(p_actor uuid,p_target uuid) RETURNS text[]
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
CREATE FUNCTION private.guard_super_admin() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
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
CREATE TRIGGER protect_last_super BEFORE UPDATE OF role,status,deletion_token OR DELETE ON public.billing_accounts
FOR EACH ROW EXECUTE FUNCTION private.guard_super_admin();

CREATE TABLE private.staff_invitations (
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

CREATE FUNCTION private.require_grant(actor uuid,requested text[],new_role text) RETURNS void
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM public.account_access a WHERE a.owner_id=actor
    AND (requested || ARRAY['admin.access']) <@ a.permissions)
    OR NOT EXISTS(SELECT FROM public.roles WHERE id=new_role AND active)
    OR NOT private.can_delegate(actor,new_role) THEN
   RAISE EXCEPTION 'Access denied' USING ERRCODE='42501';
 END IF;
END $$;
CREATE FUNCTION public.prepare_staff_invitation(p_actor uuid,p_email text,p_role text,p_status text,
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
CREATE FUNCTION private.apply_staff_invitation(id_arg uuid,email_address text) RETURNS void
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
CREATE FUNCTION private.on_staff_invited() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 PERFORM private.apply_staff_invitation(NEW.id,NEW.email);
 RETURN NEW;
END $$;
CREATE TRIGGER apply_staff_invitation AFTER UPDATE OF invited_at ON auth.users FOR EACH ROW
WHEN (OLD.invited_at IS NULL AND NEW.invited_at IS NOT NULL) EXECUTE FUNCTION private.on_staff_invited();
REVOKE ALL ON FUNCTION private.apply_staff_invitation(uuid,text),private.on_staff_invited() FROM PUBLIC,anon,authenticated;

-- One transaction covers authorization, the account change and its history entry.
CREATE FUNCTION public.change_account_access(p_actor uuid,p_target uuid,p_action text,p_value text,p_reason text)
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

CREATE FUNCTION public.change_role(p_actor uuid,p_action text,p_id text,p_name text,p_description text,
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


DROP FUNCTION public.admin_users(TEXT,TEXT,TEXT,TEXT,BOOLEAN,INTEGER,INTEGER,UUID,TEXT);
CREATE FUNCTION public.admin_users (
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

CREATE FUNCTION public.begin_admin_deletion(p_actor uuid,p_owner uuid,p_token uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(710031);
 IF NOT public.rbac_target(p_actor,p_owner,'users.delete') THEN RAISE EXCEPTION 'Access denied' USING ERRCODE='42501'; END IF;
 RETURN public.begin_account_deletion(p_owner,p_token);
END $$;
CREATE FUNCTION public.claim_authorized_cancel(p_actor uuid,p_owner uuid,p_razorpay_id text,p_token uuid,p_allow_scheduled boolean) RETURNS boolean
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(710031);
 IF NOT public.rbac_target(p_actor,p_owner,'subscriptions.cancel') THEN RETURN false; END IF;
 RETURN public.claim_admin_subscription_cancel(p_owner,p_razorpay_id,p_token,p_allow_scheduled);
END $$;
REVOKE ALL ON FUNCTION public.begin_admin_deletion(uuid,uuid,uuid),public.claim_authorized_cancel(uuid,uuid,text,uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.begin_admin_deletion(uuid,uuid,uuid),public.claim_authorized_cancel(uuid,uuid,text,uuid,boolean) TO service_role;
COMMIT;
BEGIN;

-- Preserve small Razorpay card checks as financial records without granting plan credits.
CREATE FUNCTION public.record_subscription_authorization_payment(p_payment JSONB)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v public.payments;
    existing_payment public.payments;
    u auth.users;
    profile_name TEXT;
BEGIN
    v := jsonb_populate_record(NULL::public.payments, p_payment);
    IF v.owner_id IS NULL OR v.kind <> 'plan' OR v.credits <> 0 OR v.amount <= 0
       OR v.status NOT IN ('captured', 'refunded')
       OR v.razorpay_subscription_id IS NULL OR v.razorpay_order_id IS NOT NULL
       OR v.invoice_id IS NOT NULL THEN
        RAISE EXCEPTION 'Invalid subscription authorization payment';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM public.subscriptions s
        WHERE s.razorpay_id = v.razorpay_subscription_id
          AND s.owner_id = v.owner_id
          AND s.product_id = v.product_id
          AND s.currency = v.currency
    ) THEN
        RAISE EXCEPTION 'Subscription authorization does not match its owner';
    END IF;

    SELECT * INTO existing_payment FROM public.payments WHERE id = v.id FOR UPDATE;
    IF FOUND THEN
        IF existing_payment.owner_id IS DISTINCT FROM v.owner_id
           OR existing_payment.kind <> v.kind
           OR existing_payment.product_id <> v.product_id
           OR existing_payment.amount <> v.amount
           OR existing_payment.currency <> v.currency
           OR existing_payment.credits <> 0
           OR existing_payment.razorpay_subscription_id <> v.razorpay_subscription_id
           OR existing_payment.razorpay_order_id IS NOT NULL THEN
            RAISE EXCEPTION 'Subscription authorization conflicts with recorded payment';
        END IF;
        UPDATE public.payments
        SET status = CASE WHEN v.status = 'refunded' THEN 'refunded' ELSE status END,
            refunded_amount = CASE WHEN v.status = 'refunded' THEN amount ELSE refunded_amount END,
            method = COALESCE(method, v.method)
        WHERE id = v.id;
        RETURN TRUE;
    END IF;

    SELECT * INTO u FROM auth.users WHERE id = v.owner_id;
    SELECT p.name INTO profile_name FROM public.profiles p WHERE p.id = v.owner_id;
    v.receipt_no := nextval('public.receipt_seq');
    INSERT INTO public.payments (
        id, owner_id, kind, product_id, amount, currency, credits, status,
        razorpay_subscription_id, method, receipt_no, receipt_snapshot,
        captured_at, created_at, refunded_amount
    ) VALUES (
        v.id, v.owner_id, v.kind, v.product_id, v.amount, v.currency, 0, v.status,
        v.razorpay_subscription_id, v.method, v.receipt_no,
        COALESCE(v.receipt_snapshot, '{}'::JSONB) || jsonb_build_object(
            'receipt_no', v.receipt_no,
            'payment_id', v.id,
            'subscription_id', v.razorpay_subscription_id,
            'kind', v.kind,
            'product_id', v.product_id,
            'credits', 0,
            'amount_minor', v.amount,
            'currency', v.currency,
            'payment_method', v.method,
            'payment_status', v.status,
            'payment_at', COALESCE(v.created_at, NOW()),
            'customer', jsonb_strip_nulls(jsonb_build_object(
                'email', u.email,
                'name', COALESCE(profile_name, u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name')
            ))
        ),
        COALESCE(v.created_at, NOW()), COALESCE(v.created_at, NOW()),
        CASE WHEN v.status = 'refunded' THEN v.amount ELSE 0 END
    );
    RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.record_subscription_authorization_payment(JSONB)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_subscription_authorization_payment(JSONB)
TO service_role;

COMMIT;

-- Readiness migrations (December 2026)

-- 20261213010000_billing_delivery_leases.sql
-- Expand-only. Drain legacy cron and webhook workers before enabling the new writers.
-- Keep legacy RPCs callable until the application rollback window closes.
ALTER TABLE public.billing_jobs ADD COLUMN lease_token uuid;
ALTER TABLE public.webhook_events
    ADD COLUMN lease_token uuid,
    ADD COLUMN locked_until timestamptz NOT NULL DEFAULT '-infinity',
    ADD COLUMN attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0);

CREATE FUNCTION public.claim_billing_job(p_name text, p_token uuid, p_seconds integer)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
    IF p_token IS NULL OR p_seconds IS NULL OR p_seconds NOT BETWEEN 1 AND 600 THEN
        RAISE EXCEPTION 'Invalid billing lease';
    END IF;
    INSERT INTO public.billing_jobs AS j(name, locked_until, lease_token)
    VALUES (p_name, now() + make_interval(secs => p_seconds), p_token)
    ON CONFLICT (name) DO UPDATE
        SET locked_until = excluded.locked_until, lease_token = excluded.lease_token
        WHERE j.locked_until <= now();
    RETURN FOUND;
END;
$$;

-- An in-flight duplicate must retry. Only a completed event can safely return duplicate.
CREATE FUNCTION public.claim_billing_event(p_id text, p_event text, p_token uuid)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE result text;
BEGIN
    IF p_token IS NULL THEN RAISE EXCEPTION 'Missing event lease'; END IF;
    INSERT INTO public.webhook_events AS e(id, event, lease_token, locked_until, attempts)
    VALUES (p_id, p_event, p_token, now() + interval '2 minutes', 1)
    ON CONFLICT (id) DO UPDATE SET
        lease_token = excluded.lease_token, locked_until = excluded.locked_until,
        attempts = e.attempts + 1
    WHERE e.processed_at IS NULL AND e.event = excluded.event AND e.locked_until <= now();
    IF FOUND THEN RETURN 'claimed'; END IF;
    SELECT CASE WHEN event <> p_event THEN 'conflict'
                WHEN processed_at IS NOT NULL THEN 'duplicate' ELSE 'busy' END
      INTO result FROM public.webhook_events WHERE id = p_id;
    RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.claim_billing_job(text,uuid,integer),
    public.claim_billing_event(text,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_billing_job(text,uuid,integer),
    public.claim_billing_event(text,text,uuid) TO service_role;

-- 20261213020000_ai_spend.sql
BEGIN;

-- Provider exposure in USD millionths, independent of customer entitlements.
CREATE TABLE private.ai_gate (
    singleton boolean PRIMARY KEY CHECK (singleton),
    paused boolean NOT NULL DEFAULT false
);
INSERT INTO private.ai_gate(singleton) VALUES(true);
CREATE TABLE private.ai_attempts (
    request_id uuid PRIMARY KEY,
    owner_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
    credit_id uuid NOT NULL,
    purpose text NOT NULL CHECK (purpose IN ('questions','grading','voice')),
    provider text NOT NULL CHECK (provider IN ('openai','gemini')),
    model text NOT NULL CHECK (length(model) BETWEEN 1 AND 128),
    rate_version text NOT NULL CHECK (length(rate_version) BETWEEN 1 AND 64),
    reserved bigint NOT NULL CHECK (reserved > 0),
    estimated bigint CHECK (estimated >= 0),
    started_at timestamptz NOT NULL,
    lease_until timestamptz NOT NULL,
    finished_at timestamptz,
    retry_after timestamptz,
    outcome text CHECK (outcome IN ('success','invalid','failed','throttled','cancelled','timeout')),
    input_tokens integer CHECK (input_tokens >= 0),
    output_tokens integer CHECK (output_tokens >= 0),
    cached_tokens integer CHECK (cached_tokens BETWEEN 0 AND input_tokens)
);
CREATE INDEX ai_owner_usage ON private.ai_attempts(owner_id, started_at);
CREATE INDEX ai_spend_period ON private.ai_attempts(started_at);
CREATE INDEX ai_provider_rate ON private.ai_attempts(provider,started_at);
CREATE INDEX ai_provider_cooldown ON private.ai_attempts(provider,retry_after) WHERE retry_after IS NOT NULL;
CREATE INDEX ai_provider_active ON private.ai_attempts(provider,lease_until) WHERE finished_at IS NULL;
ALTER TABLE private.ai_gate ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.ai_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.ai_gate,private.ai_attempts FROM PUBLIC,anon,authenticated;
GRANT SELECT,UPDATE ON private.ai_gate TO service_role;
GRANT SELECT,INSERT,UPDATE ON private.ai_attempts TO service_role;

CREATE FUNCTION public.pause_ai_provider(p_actor uuid,p_paused boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE previous boolean;
BEGIN
    PERFORM pg_advisory_xact_lock(710031);
    IF NOT EXISTS (SELECT FROM public.account_access a JOIN public.billing_accounts b USING(owner_id)
        WHERE a.owner_id=p_actor AND a.role='super_admin' AND a.status='active'
          AND a.permissions @> ARRAY['admin.access','analytics.view','billing.view']
          AND b.deletion_token IS NULL) THEN
        RAISE EXCEPTION 'Access denied' USING ERRCODE='42501';
    END IF;
    SELECT paused INTO STRICT previous FROM private.ai_gate FOR UPDATE;
    UPDATE private.ai_gate SET paused=p_paused WHERE singleton;
    INSERT INTO public.admin_audit_log(admin_id,action,previous_state,new_state,result)
    VALUES(p_actor,'ai.pause',jsonb_build_object('paused',previous),jsonb_build_object('paused',p_paused),'success');
    RETURN p_paused;
END $$;

-- Serialize only admission and completion bookkeeping. Never hold a lock across network calls.
CREATE FUNCTION public.admit_ai_provider(p_owner uuid,p_credit uuid,p_request uuid,p_purpose text,
    p_provider text,p_model text,p_version text,p_reserve bigint,p_limits jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
    paused_now boolean;
    ts timestamptz;
    today timestamptz;
    month_start timestamptz;
    spend record;
    job public.attempts;
BEGIN
    SELECT paused INTO STRICT paused_now FROM private.ai_gate FOR UPDATE;
    ts := clock_timestamp();
    IF paused_now THEN RETURN '{"status":"paused"}'; END IF;
    IF p_reserve IS NULL OR p_reserve <= 0 OR EXISTS (
        SELECT FROM unnest(ARRAY['day','month','userDay','userMonth','rpm','concurrency']) AS k
        WHERE coalesce((p_limits->>k)::bigint,0) <= 0
    ) OR NOT EXISTS (
        SELECT FROM public.ai_credit_usage c JOIN public.billing_accounts a USING(owner_id)
        WHERE c.id=p_credit AND c.owner_id=p_owner AND c.operation=p_purpose
        AND a.status='active' AND a.deletion_token IS NULL AND (
            (c.state='reserved' AND c.expires_at>ts) OR (p_purpose='voice' AND c.state='consumed'))
    ) THEN RETURN '{"status":"invalid"}'; END IF;

    IF EXISTS (SELECT FROM private.ai_attempts WHERE request_id=p_request) THEN
        RETURN '{"status":"duplicate"}';
    END IF;
    IF EXISTS (SELECT FROM private.ai_attempts WHERE provider=p_provider AND retry_after>ts) THEN
        RETURN '{"status":"cooldown"}';
    END IF;
    IF (SELECT count(*) FROM private.ai_attempts WHERE provider=p_provider
        AND started_at>ts-interval '1 minute') >= (p_limits->>'rpm')::int OR
       (SELECT count(*) FROM private.ai_attempts WHERE provider=p_provider
        AND finished_at IS NULL AND lease_until>ts) >= (p_limits->>'concurrency')::int THEN
        RETURN '{"status":"busy"}';
    END IF;

    -- Account for every started call, including crashes and unknown outcomes, by UTC admission time.
    today := date_trunc('day',ts,'UTC');
    month_start := date_trunc('month',ts,'UTC');
    SELECT sum(charge) AS monthly,
           sum(charge) FILTER (WHERE started_at>=today) AS daily,
           sum(charge) FILTER (WHERE owner_id=p_owner) AS user_monthly,
           sum(charge) FILTER (WHERE owner_id=p_owner AND started_at>=today) AS user_daily
      INTO spend FROM (
        SELECT started_at,owner_id,coalesce(estimated,reserved) AS charge
        FROM private.ai_attempts WHERE started_at>=month_start
      ) AS costs;
    IF coalesce(spend.monthly,0)+p_reserve > (p_limits->>'month')::bigint
        OR coalesce(spend.daily,0)+p_reserve > (p_limits->>'day')::bigint
        OR coalesce(spend.user_monthly,0)+p_reserve > (p_limits->>'userMonth')::bigint
        OR coalesce(spend.user_daily,0)+p_reserve > (p_limits->>'userDay')::bigint THEN
        RETURN '{"status":"budget"}';
    END IF;
    IF p_purpose='voice' THEN
        SELECT * INTO job FROM public.open_credited_voice_job(p_credit,p_request);
        IF NOT FOUND OR job.owner_id<>p_owner THEN RAISE EXCEPTION 'Voice lease unavailable'; END IF;
    END IF;
    INSERT INTO private.ai_attempts(request_id,owner_id,credit_id,purpose,provider,model,rate_version,reserved,started_at,lease_until)
    VALUES (p_request,p_owner,p_credit,p_purpose,p_provider,p_model,p_version,p_reserve,ts,
            ts + CASE WHEN p_purpose='voice' THEN interval '31 minutes' ELSE interval '2 minutes' END);
    RETURN jsonb_build_object('status','ok','job',CASE WHEN p_purpose='voice' THEN
        jsonb_build_object('owner_id',job.owner_id,'mode',job.mode,'questions',job.questions,
                           'transcript',job.transcript,'transcript_enc',job.transcript_enc,
                           'created_at',job.created_at) END);
END $$;

CREATE FUNCTION public.finish_ai_provider(p_request uuid,p_credit uuid,p_outcome text,p_input int,
    p_output int,p_cached int,p_estimate bigint,p_backoff int)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE ts timestamptz;
BEGIN
    PERFORM 1 FROM private.ai_gate FOR UPDATE;
    ts := clock_timestamp();
    UPDATE private.ai_attempts SET finished_at=ts,outcome=p_outcome,input_tokens=p_input,
        output_tokens=p_output,cached_tokens=p_cached,
        estimated=CASE WHEN purpose='voice' AND p_outcome='success'
            THEN ceil(reserved * least(1,extract(epoch FROM ts-started_at)/1800))
            ELSE p_estimate END,
        retry_after=CASE WHEN p_backoff>0 THEN ts + make_interval(secs=>p_backoff) END
    WHERE request_id=p_request AND credit_id=p_credit AND finished_at IS NULL;
    RETURN FOUND OR EXISTS (SELECT FROM private.ai_attempts WHERE request_id=p_request AND credit_id=p_credit);
END $$;

CREATE FUNCTION public.ai_usage_summary() RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
    SELECT jsonb_build_object('paused',(SELECT paused FROM private.ai_gate),
        'rows',coalesce(jsonb_agg(t ORDER BY t.provider,t.model,t.purpose),'[]')) FROM (
        SELECT provider,model,purpose,count(*) AS attempts,
           count(*) FILTER(WHERE (outcome IS NOT NULL AND outcome<>'success')
                OR (finished_at IS NULL AND lease_until<now())) AS failed,
           count(*) FILTER(WHERE finished_at IS NULL AND lease_until>=now()) AS active,
           count(*) FILTER(WHERE estimated IS NULL) AS uncertain,
           sum(input_tokens) AS input,sum(output_tokens) AS output,sum(cached_tokens) AS cached,
           sum(coalesce(estimated,reserved)) AS monthly,
           coalesce(sum(coalesce(estimated,reserved)) FILTER(WHERE started_at>=date_trunc('day',now(),'UTC')),0) AS daily,
           max(retry_after)>now() AS cooling
        FROM private.ai_attempts WHERE started_at>=date_trunc('month',now(),'UTC')
        GROUP BY provider,model,purpose
    ) AS t
$$;

REVOKE ALL ON FUNCTION public.pause_ai_provider(uuid,boolean),
    public.admit_ai_provider(uuid,uuid,uuid,text,text,text,text,bigint,jsonb),
    public.finish_ai_provider(uuid,uuid,text,int,int,int,bigint,int),
    public.ai_usage_summary() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pause_ai_provider(uuid,boolean),
    public.admit_ai_provider(uuid,uuid,uuid,text,text,text,text,bigint,jsonb),
    public.finish_ai_provider(uuid,uuid,text,int,int,int,bigint,int),
    public.ai_usage_summary() TO service_role;
COMMIT;

-- 20261213063126_mfa_assurance.sql
BEGIN;

-- The six active_account RLS policies already invoke this helper once per statement.
-- Check current enrollment, including for JWTs issued before enrollment.
CREATE OR REPLACE FUNCTION private.current_account_active() RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.billing_accounts AS b
        WHERE b.owner_id = (SELECT auth.uid()) AND b.status = 'active'
          AND (
              (SELECT auth.jwt() ->> 'aal') = 'aal2'
              OR NOT EXISTS (
                  SELECT 1 FROM auth.mfa_factors AS f
                  WHERE f.user_id = b.owner_id AND f.status = 'verified'
              )
          )
    );
$$;
REVOKE ALL ON FUNCTION private.current_account_active() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.current_account_active() TO authenticated;

COMMIT;

-- 20261214010000_encrypted_backfill_guard.sql
BEGIN;

-- Revision tokens are valid only for the immediate page read / conditional write.
-- Checkpoints retain IDs only. Never put prior field values in a URL or a filter.
CREATE FUNCTION public.crypto_backfill_page(p_scope text, p_after uuid, p_limit integer)
RETURNS TABLE(id uuid, owner_id uuid, revision text, fields jsonb)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
BEGIN
    IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 200 THEN
        RAISE EXCEPTION 'Invalid page size';
    END IF;
    IF p_scope = 'attempts' THEN
        RETURN QUERY
        SELECT a.id, a.owner_id, a.xmin::text,
               jsonb_build_object('transcript',a.transcript,'transcript_enc',a.transcript_enc,
                                  'scratchpad',a.scratchpad,'scratchpad_enc',a.scratchpad_enc)
        FROM public.attempts a
        WHERE p_after IS NULL OR a.id > p_after
        ORDER BY a.id LIMIT p_limit;
    ELSIF p_scope = 'feedback' THEN
        RETURN QUERY
        SELECT f.attempt_id, a.owner_id, f.xmin::text,
               jsonb_build_object('report',f.report,'report_enc',f.report_enc)
        FROM public.feedback f JOIN public.attempts a ON a.id=f.attempt_id
        WHERE p_after IS NULL OR f.attempt_id > p_after
        ORDER BY f.attempt_id LIMIT p_limit;
    ELSE
        RAISE EXCEPTION 'Invalid backfill scope';
    END IF;
END $$;

CREATE FUNCTION public.crypto_backfill_replace(
    p_scope text, p_id uuid, p_owner uuid, p_revision text, p_patch jsonb
) RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
    IF jsonb_typeof(p_patch) IS DISTINCT FROM 'object' OR p_patch = '{}'::jsonb
       OR EXISTS (SELECT 1 FROM jsonb_each(p_patch) entry WHERE jsonb_typeof(entry.value) <> 'object') THEN
        RAISE EXCEPTION 'Invalid encrypted replacement';
    END IF;
    IF p_scope = 'attempts' AND p_patch - 'transcript_enc' - 'scratchpad_enc' = '{}'::jsonb THEN
        UPDATE public.attempts a SET
            transcript = CASE WHEN p_patch ? 'transcript_enc' THEN '[]'::jsonb ELSE a.transcript END,
            transcript_enc = COALESCE(p_patch->'transcript_enc',a.transcript_enc),
            scratchpad = CASE WHEN p_patch ? 'scratchpad_enc' THEN '' ELSE a.scratchpad END,
            scratchpad_enc = COALESCE(p_patch->'scratchpad_enc',a.scratchpad_enc)
        WHERE a.id=p_id AND a.owner_id=p_owner AND a.xmin::text=p_revision;
        RETURN FOUND;
    ELSIF p_scope = 'feedback' AND p_patch - 'report_enc' = '{}'::jsonb THEN
        PERFORM 1 FROM public.attempts a WHERE a.id=p_id AND a.owner_id=p_owner FOR SHARE;
        IF NOT FOUND THEN RETURN FALSE; END IF;
        UPDATE public.feedback f SET report='{}'::jsonb, report_enc=p_patch->'report_enc'
        WHERE f.attempt_id=p_id AND f.xmin::text=p_revision;
        RETURN FOUND;
    ELSE
        RAISE EXCEPTION 'Invalid backfill fields';
    END IF;
END $$;

REVOKE ALL ON FUNCTION public.crypto_backfill_page(text,uuid,integer),
    public.crypto_backfill_replace(text,uuid,uuid,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crypto_backfill_page(text,uuid,integer),
    public.crypto_backfill_replace(text,uuid,uuid,text,jsonb) TO service_role;

COMMIT;
