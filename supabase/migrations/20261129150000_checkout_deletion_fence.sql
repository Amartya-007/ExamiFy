BEGIN;

ALTER TABLE public.billing_accounts
    ADD COLUMN deletion_pending BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN deletion_token UUID,
    ADD COLUMN deletion_lease_until TIMESTAMPTZ,
    ADD COLUMN deletion_confirmed_ids TEXT[];

CREATE TABLE public.pack_checkouts (
    token UUID PRIMARY KEY,
    owner_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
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
COMMIT;
