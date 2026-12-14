BEGIN;

-- A new adjustment carries the actor independently of its human-readable note.
ALTER TABLE private.ai_credit_grants ADD COLUMN IF NOT EXISTS admin_actor UUID;
CREATE UNIQUE INDEX IF NOT EXISTS ai_credit_admin_request
ON private.ai_credit_grants (external_reference)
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
    UPDATE public.payments SET refunded_amount = LEAST(v_total, p.amount) WHERE id = p.id;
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
    INSERT INTO public.payments (
        id, owner_id, kind, product_id, amount, currency, credits, status,
        razorpay_order_id, razorpay_subscription_id, method,
        receipt_url, invoice_id, razorpay_invoice_url,
        failure_reason, captured_at, created_at
    )
    VALUES (
        v.id, v.owner_id, v.kind, v.product_id, v.amount, v.currency, v.credits, v.status,
        v.razorpay_order_id, v.razorpay_subscription_id, v.method,
        v.receipt_url, v.invoice_id,
        COALESCE(v.razorpay_invoice_url, v.receipt_url),
        v.failure_reason,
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
      AND EXCLUDED.status = 'captured'
      AND public.payments.owner_id = EXCLUDED.owner_id
      AND public.payments.kind = EXCLUDED.kind AND public.payments.product_id = EXCLUDED.product_id
      AND public.payments.amount = EXCLUDED.amount AND public.payments.currency = EXCLUDED.currency
      AND public.payments.credits = EXCLUDED.credits
      AND public.payments.razorpay_order_id IS NOT DISTINCT FROM EXCLUDED.razorpay_order_id
      AND public.payments.razorpay_subscription_id IS NOT DISTINCT FROM EXCLUDED.razorpay_subscription_id;

    IF NOT FOUND OR v.status <> 'captured' THEN
        SELECT * INTO existing_payment FROM public.payments WHERE id = v.id FOR UPDATE;
        IF FOUND
           AND v.status = 'captured'
           AND existing_payment.status IN ('captured','refunded')
           AND existing_payment.owner_id = v.owner_id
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
            IF existing_payment.status = 'captured' AND existing_payment.owner_id IS NOT NULL THEN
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

        IF v.status = 'captured' AND existing_payment.owner_id IS NOT NULL THEN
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
