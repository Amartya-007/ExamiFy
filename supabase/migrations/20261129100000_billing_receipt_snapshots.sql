-- Add immutable purchase-time receipt data without changing old migrations.
ALTER TABLE public.payments
    ADD COLUMN razorpay_invoice_url TEXT,
    ADD COLUMN receipt_snapshot JSONB;

-- The old field was populated only from Razorpay invoice.short_url. Preserve
-- those real provider URLs in their explicitly named column.
UPDATE public.payments
SET razorpay_invoice_url = receipt_url
WHERE receipt_url IS NOT NULL AND razorpay_invoice_url IS NULL;

-- Backfill only facts recorded on the payment row. Historical customer names,
-- product labels, taxes and address are intentionally left unknown.
UPDATE public.payments
SET receipt_snapshot = jsonb_strip_nulls(jsonb_build_object(
    'receipt_no', receipt_no,
    'payment_id', id,
    'order_id', razorpay_order_id,
    'subscription_id', razorpay_subscription_id,
    'invoice_id', invoice_id,
    'kind', kind,
    'product_id', product_id,
    'description', product_id,
    'credits', credits,
    'amount_minor', amount,
    'currency', currency,
    'payment_method', method,
    'payment_status', status,
    'payment_at', COALESCE(captured_at, created_at),
    'tax_minor', NULL,
    'customer', '{}'::jsonb
))
WHERE status IN ('captured', 'refunded') AND receipt_snapshot IS NULL;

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
    u auth.users;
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
        UPDATE public.payments
        SET receipt_url = COALESCE(receipt_url, v.receipt_url),
            invoice_id = COALESCE(invoice_id, v.invoice_id),
            razorpay_invoice_url = COALESCE(razorpay_invoice_url, v.razorpay_invoice_url, v.receipt_url)
        WHERE id = v.id;
        RETURN FALSE;
    END IF;

    UPDATE public.payments
    SET receipt_no = nextval('public.receipt_seq')
    WHERE id = v.id AND receipt_no IS NULL;

    SELECT * INTO u FROM auth.users WHERE id = v.owner_id;
    UPDATE public.payments AS p
    SET receipt_snapshot = COALESCE(p.receipt_snapshot, '{}'::jsonb)
        || COALESCE(v.receipt_snapshot, '{}'::jsonb)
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
            'customer', jsonb_strip_nulls(jsonb_build_object(
                'email', u.email,
                'name', COALESCE(u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name')
            ))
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

GRANT SELECT, INSERT, UPDATE ON public.payments TO service_role;
