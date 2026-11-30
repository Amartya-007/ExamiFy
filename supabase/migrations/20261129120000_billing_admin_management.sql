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
GRANT EXECUTE ON FUNCTION public.apply_refund(JSONB) TO service_role;

-- Captured payment writes, immutable snapshot creation and credit allocation
-- remain in the same transaction. A duplicate can repair a missing grant only
-- when the stored financial facts exactly match the provider-verified payload.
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
      AND EXCLUDED.status = 'captured';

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

        -- Non-captured history may receive provider references, but a mismatch
        -- or duplicate capture can never rewrite the original payment facts.
        UPDATE public.payments
        SET receipt_url = COALESCE(receipt_url, v.receipt_url),
            invoice_id = COALESCE(invoice_id, v.invoice_id),
            razorpay_invoice_url = COALESCE(razorpay_invoice_url, v.razorpay_invoice_url, v.receipt_url)
        WHERE id = v.id AND status IN ('failed','pending') AND v.status = 'captured'
          AND owner_id = v.owner_id AND kind = v.kind AND product_id = v.product_id
          AND amount = v.amount AND currency = v.currency AND credits = v.credits;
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
