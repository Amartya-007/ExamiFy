-- Extend reserve_ai_credit with an optional p_expires_in parameter.
-- Voice callers pass '35 minutes'; all other callers omit it and get the
-- existing 5-minute default.  Dropping the old 4-arg overload and replacing
-- it with a 5-arg version means existing 4-arg call sites continue to work:
-- PostgreSQL resolves reserve_ai_credit(owner,id,op,cost) to this function
-- with p_expires_in taking its DEFAULT.

DROP FUNCTION IF EXISTS public.reserve_ai_credit(UUID, UUID, TEXT, INTEGER);

CREATE OR REPLACE FUNCTION public.reserve_ai_credit (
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
    -- Serialize this owner's balance decisions on the signup grant row.
    PERFORM 1
    FROM private.ai_credit_grants
    WHERE owner_id = p_owner
      AND source = 'complimentary'
      AND external_reference = 'signup'
    FOR UPDATE;
    IF NOT FOUND THEN
        RETURN FALSE;
    END IF;
    -- Suspended accounts cannot start paid or free operations.
    IF EXISTS (
        SELECT 1
        FROM public.billing_accounts
        WHERE owner_id = p_owner
          AND status = 'suspended'
    ) THEN
        RETURN FALSE;
    END IF;
    v_now := clock_timestamp();
    -- Validate existing reservations to support safe retries.
    SELECT *
    INTO v_existing
    FROM public.ai_credit_usage
    WHERE id = p_id;
    IF FOUND THEN
        RETURN
            v_existing.owner_id = p_owner
            AND v_existing.operation = p_operation
            AND v_existing.state = 'reserved'
            AND v_existing.expires_at > v_now;
    END IF;
    IF public.ai_credit_balance(p_owner) < p_cost THEN
        RETURN FALSE;
    END IF;
    INSERT INTO public.ai_credit_usage (
        id,
        owner_id,
        operation,
        cost,
        expires_at
    )
    VALUES (
        p_id,
        p_owner,
        p_operation,
        p_cost,
        v_now + p_expires_in
    );
    RETURN TRUE;
END;
$$;

-- Revoke direct execution from all roles; grant only to the trusted backend.

REVOKE ALL ON FUNCTION
    public.reserve_ai_credit(UUID, UUID, TEXT, INTEGER, INTERVAL)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
    public.reserve_ai_credit(UUID, UUID, TEXT, INTEGER, INTERVAL)
TO service_role;
