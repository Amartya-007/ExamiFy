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
