-- =====================================================================
-- 01. AI CREDIT GRANTS
-- =====================================================================

-- Stores complimentary, purchased, and other credit allocations.

CREATE TABLE private.ai_credit_grants (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id           UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    source             TEXT NOT NULL,
    external_reference TEXT NOT NULL,
    amount             INTEGER NOT NULL CHECK (amount > 0),
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    UNIQUE (owner_id, source, external_reference),

    CHECK (
        source <> 'complimentary'
        OR (amount = 20 AND external_reference = 'signup')
    )
);


-- Restrict credit grant management to the backend.

ALTER TABLE private.ai_credit_grants
ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON private.ai_credit_grants
FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE ON private.ai_credit_grants
TO service_role;


-- =====================================================================
-- 02. SIGNUP CREDIT ALLOCATION
-- =====================================================================

-- Automatically grant 20 complimentary credits to new users.

CREATE FUNCTION private.grant_signup_credits()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    INSERT INTO private.ai_credit_grants (
        owner_id,
        source,
        external_reference,
        amount
    )
    VALUES (
        NEW.id,
        'complimentary',
        'signup',
        20
    )
    ON CONFLICT (owner_id, source, external_reference)
    DO NOTHING;

    RETURN NEW;
END;
$$;


-- Prevent direct execution by frontend users.

REVOKE ALL ON FUNCTION private.grant_signup_credits()
FROM PUBLIC, anon, authenticated;


-- Allocate complimentary credits after user registration.

CREATE TRIGGER grant_examify_signup_credits
AFTER INSERT ON auth.users
FOR EACH ROW
EXECUTE FUNCTION private.grant_signup_credits();


-- Allocate signup credits to existing users without duplicates.

INSERT INTO private.ai_credit_grants (
    owner_id,
    source,
    external_reference,
    amount
)
SELECT
    id,
    'complimentary',
    'signup',
    20
FROM auth.users
ON CONFLICT (owner_id, source, external_reference)
DO NOTHING;


-- =====================================================================
-- 03. AI CREDIT USAGE
-- =====================================================================

-- Tracks credit reservations, consumption, and releases.

CREATE TABLE public.ai_credit_usage (
    id         UUID PRIMARY KEY,
    owner_id   UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,

    operation  TEXT NOT NULL
               CHECK (operation IN ('questions', 'grading', 'voice')),

    state      TEXT NOT NULL DEFAULT 'reserved'
               CHECK (state IN ('reserved', 'consumed', 'released')),

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    settled_at TIMESTAMPTZ
);


-- Optimize user credit history lookups.

CREATE INDEX ai_credit_usage_owner_history
ON public.ai_credit_usage (
    owner_id,
    created_at DESC
);


-- Enable RLS and restrict credit modifications to the backend.

ALTER TABLE public.ai_credit_usage
ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.ai_credit_usage
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON public.ai_credit_usage
TO authenticated;

GRANT SELECT, INSERT, UPDATE ON public.ai_credit_usage
TO service_role;


-- Users can only view their own credit usage history.

CREATE POLICY own_ai_credit_usage
ON public.ai_credit_usage
FOR SELECT
TO authenticated
USING (
    owner_id = (SELECT auth.uid())
);


-- =====================================================================
-- 04. RESERVE AI CREDIT
-- =====================================================================

-- Reserve one credit for an AI operation with a five-minute expiry.

CREATE FUNCTION public.reserve_ai_credit (
    p_owner     UUID,
    p_id        UUID,
    p_operation TEXT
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
    -- Lock the signup grant to serialize credit balance decisions.
    PERFORM 1
    FROM private.ai_credit_grants
    WHERE owner_id = p_owner
      AND source = 'complimentary'
      AND external_reference = 'signup'
    FOR UPDATE;

    IF NOT FOUND THEN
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

    -- Check available credits against consumed and active reservations.
    IF (
        SELECT COALESCE(SUM(amount), 0)
        FROM private.ai_credit_grants
        WHERE owner_id = p_owner
    ) <= (
        SELECT COUNT(*)
        FROM public.ai_credit_usage
        WHERE owner_id = p_owner
          AND (
              state = 'consumed'
              OR (
                  state = 'reserved'
                  AND expires_at > v_now
              )
          )
    ) THEN
        RETURN FALSE;
    END IF;

    -- Expired reservations no longer count against the available balance.
    INSERT INTO public.ai_credit_usage (
        id,
        owner_id,
        operation,
        expires_at
    )
    VALUES (
        p_id,
        p_owner,
        p_operation,
        v_now + INTERVAL '5 minutes'
    );

    RETURN TRUE;
END;
$$;


-- =====================================================================
-- 05. SETTLE AI CREDIT
-- =====================================================================

-- Consume or release a previously reserved credit.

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
    -- Identify the reservation owner.
    SELECT owner_id
    INTO v_owner
    FROM public.ai_credit_usage
    WHERE id = p_id;

    IF NOT FOUND THEN
        RETURN FALSE;
    END IF;

    -- Serialize settlement with other credit balance operations.
    PERFORM 1
    FROM private.ai_credit_grants
    WHERE owner_id = v_owner
      AND source = 'complimentary'
      AND external_reference = 'signup'
    FOR UPDATE;

    -- Settle the reservation without consuming expired credits.
    UPDATE public.ai_credit_usage
    SET
        state = CASE
            WHEN p_consume THEN 'consumed'
            ELSE 'released'
        END,
        settled_at = clock_timestamp()
    WHERE id = p_id
      AND state = 'reserved'
      AND (
          NOT p_consume
          OR expires_at > clock_timestamp()
      );

    -- Verify the final reservation state.
    SELECT state
    INTO v_state
    FROM public.ai_credit_usage
    WHERE id = p_id;

    RETURN v_state = CASE
        WHEN p_consume THEN 'consumed'
        ELSE 'released'
    END;
END;
$$;


-- Restrict credit reservation and settlement to the backend.

REVOKE ALL ON FUNCTION
    public.reserve_ai_credit(UUID, UUID, TEXT),
    public.settle_ai_credit(UUID, BOOLEAN)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
    public.reserve_ai_credit(UUID, UUID, TEXT),
    public.settle_ai_credit(UUID, BOOLEAN)
TO service_role;


-- =====================================================================
-- 06. SAVE CREDITED INTERVIEW
-- =====================================================================

-- Save an interview and settle its question-generation credit atomically.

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
    -- Convert the JSON payload into an interview record.
    v_interview := jsonb_populate_record(
        NULL::public.interviews,
        p_interview
    );

    -- Insert the interview without overwriting existing records.
    INSERT INTO public.interviews (
        id,
        owner_id,
        role,
        level,
        type,
        techstack,
        questions,
        source
    )
    VALUES (
        v_interview.id,
        v_interview.owner_id,
        v_interview.role,
        v_interview.level,
        v_interview.type,
        v_interview.techstack,
        v_interview.questions,
        v_interview.source
    )
    ON CONFLICT (id)
    DO NOTHING;

    IF NOT FOUND THEN
        RETURN FALSE;
    END IF;

    -- Validate credit ownership and settle the question-generation credit.
    IF NOT EXISTS (
        SELECT 1
        FROM public.ai_credit_usage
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


-- =====================================================================
-- 07. FINISH CREDITED GRADING
-- =====================================================================

-- Complete grading and consume a credit when feedback is saved.

CREATE FUNCTION public.finish_credited_grading (
    p_attempt UUID,
    p_token   UUID,
    p_report  JSONB
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    -- Finalize grading using the existing grading lease.
    IF NOT public.finish_grading(
        p_attempt,
        p_token,
        p_report
    ) THEN
        RETURN FALSE;
    END IF;

    -- Validate and consume the grading credit when a report exists.
    IF p_report IS NOT NULL
       AND (
           NOT EXISTS (
               SELECT 1
               FROM public.ai_credit_usage c
               JOIN public.attempts a
                   ON a.owner_id = c.owner_id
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


-- =====================================================================
-- 08. OPEN CREDITED VOICE SESSION
-- =====================================================================

-- Open a voice session with an eligible credit reservation.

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

    CROSS JOIN LATERAL public.open_voice_job(
        c.id,
        p_worker
    ) job

    WHERE c.id = p_attempt
      AND c.operation = 'voice'
      AND (
          c.state = 'consumed'
          OR (
              c.state = 'reserved'
              AND c.expires_at > NOW()
          )
      )
      AND job.created_at > NOW() - INTERVAL '30 minutes';
$$;


-- =====================================================================
-- 09. CHECKPOINT CREDITED VOICE SESSION
-- =====================================================================

-- Save conversation progress and settle the associated voice credit.

CREATE FUNCTION public.checkpoint_credited_voice (
    p_attempt UUID,
    p_worker  UUID,
    p_turns   JSONB,
    p_end     BOOLEAN
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    -- Update the transcript for the assigned worker.
    UPDATE public.attempts
    SET
        transcript = p_turns,
        last_activity_at = NOW(),
        ended_at = CASE
            WHEN p_end THEN NOW()
            ELSE NULL
        END
    WHERE id = p_attempt
      AND worker_id = p_worker
      AND ended_at IS NULL;

    -- Allow repeated completion requests for an already-ended session.
    IF NOT FOUND THEN
        RETURN p_end AND EXISTS (
            SELECT 1
            FROM public.attempts
            WHERE id = p_attempt
              AND worker_id = p_worker
              AND ended_at IS NOT NULL
        );
    END IF;

    -- Consume a credit once the interviewer provides a response.
    IF EXISTS (
        SELECT 1
        FROM jsonb_array_elements(p_turns) AS turn
        WHERE turn ->> 'role' = 'assistant'
          AND btrim(turn ->> 'content') <> ''
    ) THEN
        IF NOT public.settle_ai_credit(p_attempt, TRUE) THEN
            RAISE EXCEPTION 'Voice credit unavailable';
        END IF;

    -- Release unused credits when a session ends without a response.
    ELSIF p_end THEN
        PERFORM public.settle_ai_credit(p_attempt, FALSE);
    END IF;

    RETURN TRUE;
END;
$$;


-- =====================================================================
-- 10. CREDITED FUNCTION PERMISSIONS
-- =====================================================================

-- Prevent direct execution of privileged credit operations by clients.

REVOKE ALL ON FUNCTION
    public.save_credited_interview(UUID, JSONB),
    public.finish_credited_grading(UUID, UUID, JSONB),
    public.open_credited_voice_job(UUID, UUID),
    public.checkpoint_credited_voice(UUID, UUID, JSONB, BOOLEAN)
FROM PUBLIC, anon, authenticated;


-- Allow only the trusted backend to execute credited operations.

GRANT EXECUTE ON FUNCTION
    public.save_credited_interview(UUID, JSONB),
    public.finish_credited_grading(UUID, UUID, JSONB),
    public.open_credited_voice_job(UUID, UUID),
    public.checkpoint_credited_voice(UUID, UUID, JSONB, BOOLEAN)
TO service_role;