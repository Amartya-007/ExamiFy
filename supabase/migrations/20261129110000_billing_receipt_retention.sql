-- Keep the financial record after its account is removed. Orphaned records
-- remain backend-only and cannot be fetched by a signed-in user.
ALTER TABLE public.payments
    ALTER COLUMN owner_id DROP NOT NULL;
ALTER TABLE public.payments
    DROP CONSTRAINT payments_owner_id_fkey,
    ADD CONSTRAINT payments_owner_id_fkey
        FOREIGN KEY (owner_id) REFERENCES auth.users(id) ON DELETE SET NULL;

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
REVOKE ALL ON FUNCTION public.guard_payment_receipt_snapshot() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.guard_payment_receipt_snapshot() TO service_role;
CREATE TRIGGER payments_receipt_snapshot_immutable
    BEFORE UPDATE OF receipt_snapshot ON public.payments
    FOR EACH ROW EXECUTE FUNCTION public.guard_payment_receipt_snapshot();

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
