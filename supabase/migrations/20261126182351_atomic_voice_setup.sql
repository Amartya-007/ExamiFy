-- Lock the setup attempt before persisting generated questions. The worker
-- lease, linked interview, and credit settlement must describe the same result.
CREATE FUNCTION public.save_credited_voice_setup(
    p_attempt UUID,
    p_worker UUID,
    p_credit UUID,
    p_interview JSONB
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_owner UUID;
BEGIN
    SELECT owner_id INTO v_owner
    FROM public.attempts
    WHERE id = p_attempt
      AND mode = 'setup'
      AND worker_id = p_worker
      AND ended_at IS NULL
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN 'stale';
    END IF;

    -- Repair a linked result from a retry or from before atomic setup saves.
    IF EXISTS (
        SELECT 1 FROM public.interviews WHERE id = p_attempt AND owner_id = v_owner
    ) THEN
        UPDATE public.attempts SET interview_id = p_attempt WHERE id = p_attempt;
        RETURN 'existing';
    END IF;

    IF p_credit IS NULL THEN
        RETURN 'pending';
    END IF;

    IF NOT public.save_credited_interview(
        p_credit,
        p_interview || jsonb_build_object('id', p_attempt, 'owner_id', v_owner, 'source', 'voice')
    ) THEN
        RAISE EXCEPTION 'Could not save the voice setup interview';
    END IF;

    UPDATE public.attempts SET interview_id = p_attempt WHERE id = p_attempt;
    RETURN 'saved';
END;
$$;

REVOKE ALL ON FUNCTION public.save_credited_voice_setup(UUID, UUID, UUID, JSONB)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_credited_voice_setup(UUID, UUID, UUID, JSONB)
    TO service_role;
