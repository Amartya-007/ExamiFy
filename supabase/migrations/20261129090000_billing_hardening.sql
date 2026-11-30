-- =====================================================================
-- BILLING HARDENING
-- =====================================================================
-- Receipts and refund tracking on payments, a registry of every Razorpay
-- subscription (one open subscription per user, ordered events), partial
-- refunds, webhook de-duplication and a lock plus run log for the daily
-- reconciliation job. Backend-only (service_role), like the earlier billing
-- migration. Existing payments, accounts and credit balances are preserved.
-- =====================================================================
-- 01. PAYMENTS: RECEIPTS AND REFUNDS
-- =====================================================================
ALTER TABLE public.payments
    ADD COLUMN receipt_no      BIGINT UNIQUE,
    ADD COLUMN receipt_url     TEXT,
    ADD COLUMN invoice_id      TEXT,
    ADD COLUMN failure_reason  TEXT,
    ADD COLUMN captured_at     TIMESTAMPTZ,
    ADD COLUMN refunded_amount INTEGER NOT NULL DEFAULT 0 CHECK (refunded_amount >= 0);
UPDATE public.payments SET refunded_amount = amount WHERE status = 'refunded';
ALTER TABLE public.payments
    ADD CONSTRAINT payments_refund_within_amount CHECK (refunded_amount <= amount);
-- Receipt numbers are handed out when a payment is captured, in order.
CREATE SEQUENCE public.receipt_seq;
UPDATE public.payments
SET captured_at = created_at
WHERE status IN ('captured', 'refunded');
WITH numbered AS (
    SELECT id, ROW_NUMBER() OVER (ORDER BY created_at, id) AS n
    FROM public.payments
    WHERE status IN ('captured', 'refunded')
)
UPDATE public.payments AS p
SET receipt_no = numbered.n
FROM numbered
WHERE numbered.id = p.id;
SELECT setval('public.receipt_seq', COALESCE((SELECT MAX(receipt_no) FROM public.payments), 0) + 1, FALSE);
CREATE INDEX payments_subscription ON public.payments (razorpay_subscription_id)
    WHERE razorpay_subscription_id IS NOT NULL;
-- =====================================================================
-- 02. SUBSCRIPTIONS REGISTRY
-- =====================================================================
-- One row per Razorpay subscription we created. billing_accounts keeps
-- pointing at the user's current one; this table is what events are checked
-- against (ownership, ordering, "is this still the live subscription").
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
INSERT INTO public.subscriptions (owner_id, razorpay_id, product_id, currency, status, cancel_scheduled, current_end)
SELECT
    b.owner_id,
    b.razorpay_subscription_id,
    b.plan,
    COALESCE((
        SELECT p.currency
        FROM public.payments AS p
        WHERE p.razorpay_subscription_id = b.razorpay_subscription_id
        ORDER BY p.created_at DESC
        LIMIT 1
    ), 'INR'),
    CASE b.plan_status WHEN 'past_due' THEN 'halted' ELSE 'active' END,
    COALESCE(b.plan_status = 'cancelled', FALSE),
    b.plan_renews_at
FROM public.billing_accounts AS b
WHERE b.razorpay_subscription_id IS NOT NULL
  AND b.plan <> 'free';
-- =====================================================================
-- 03. REFUNDS, WEBHOOK EVENTS, JOB LOCKS
-- =====================================================================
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
-- 04. PAYMENTS (receipts, Razorpay time, subscription registry)
-- =====================================================================
-- Records a payment once and credits the account. Returns FALSE when the
-- payment was already applied (or is not a successful payment); a repeat
-- still fills in receipt details that were missing the first time.
CREATE OR REPLACE FUNCTION public.apply_payment (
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
        razorpay_order_id, razorpay_subscription_id, method,
        receipt_url, invoice_id, failure_reason, captured_at, created_at
    )
    VALUES (
        v.id, v.owner_id, v.kind, v.product_id, v.amount, v.currency, v.credits, v.status,
        v.razorpay_order_id, v.razorpay_subscription_id, v.method,
        v.receipt_url, v.invoice_id, v.failure_reason,
        CASE WHEN v.status = 'captured' THEN COALESCE(v.created_at, NOW()) END,
        COALESCE(v.created_at, NOW())
    )
    ON CONFLICT (id) DO UPDATE
    SET status = EXCLUDED.status,
        method = COALESCE(EXCLUDED.method, public.payments.method),
        receipt_url = COALESCE(EXCLUDED.receipt_url, public.payments.receipt_url),
        invoice_id = COALESCE(EXCLUDED.invoice_id, public.payments.invoice_id),
        failure_reason = NULL,
        captured_at = EXCLUDED.captured_at
    WHERE public.payments.status IN ('failed', 'pending')
      AND EXCLUDED.status = 'captured';
    IF NOT FOUND OR v.status <> 'captured' THEN
        UPDATE public.payments
        SET receipt_url = COALESCE(receipt_url, v.receipt_url),
            invoice_id = COALESCE(invoice_id, v.invoice_id)
        WHERE id = v.id;
        RETURN FALSE;
    END IF;
    UPDATE public.payments
    SET receipt_no = nextval('public.receipt_seq')
    WHERE id = v.id
      AND receipt_no IS NULL;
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
DROP FUNCTION public.refund_payment(TEXT);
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
-- =====================================================================
-- 08. PERMISSIONS
-- =====================================================================
REVOKE ALL ON FUNCTION
    public.apply_payment(JSONB, TIMESTAMPTZ),
    public.sync_subscription(TEXT, UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ),
    public.schedule_subscription_cancel(TEXT, UUID, BOOLEAN),
    public.claim_subscription_slot(UUID, TEXT, TEXT, TEXT),
    public.apply_refund(JSONB),
    public.claim_webhook_event(TEXT, TEXT),
    public.try_lock_job(TEXT, INTEGER)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION
    public.apply_payment(JSONB, TIMESTAMPTZ),
    public.sync_subscription(TEXT, UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ),
    public.schedule_subscription_cancel(TEXT, UUID, BOOLEAN),
    public.claim_subscription_slot(UUID, TEXT, TEXT, TEXT),
    public.apply_refund(JSONB),
    public.claim_webhook_event(TEXT, TEXT),
    public.try_lock_job(TEXT, INTEGER)
TO service_role;
