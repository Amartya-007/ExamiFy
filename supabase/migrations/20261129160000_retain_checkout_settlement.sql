BEGIN;

ALTER TABLE public.pack_checkouts
    DROP CONSTRAINT pack_checkouts_owner_id_fkey,
    ALTER COLUMN owner_id DROP NOT NULL,
    ADD CONSTRAINT pack_checkouts_owner_id_fkey FOREIGN KEY (owner_id)
        REFERENCES auth.users(id) ON DELETE SET NULL;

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
