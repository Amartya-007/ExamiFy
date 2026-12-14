-- =====================================================================
-- EXAMIFY: ENCRYPTED SENSITIVE FIELDS (STAGE A/B EXPAND & COMPATIBILITY)
-- =====================================================================
-- Adds application-encrypted JSONB envelope columns for confidential
-- interview transcripts, candidate scratchpads, and AI evaluation reports.
-- Preserves existing RLS, ownership, credit atomicity, and legacy
-- plaintext read compatibility during controlled backfill.
-- =====================================================================

ALTER TABLE public.attempts
    ADD COLUMN IF NOT EXISTS transcript_enc JSONB,
    ADD COLUMN IF NOT EXISTS scratchpad_enc JSONB;

ALTER TABLE public.feedback
    ADD COLUMN IF NOT EXISTS report_enc JSONB;

ALTER TABLE public.attempts
    DROP CONSTRAINT IF EXISTS attempts_transcript_enc_format,
    ADD CONSTRAINT attempts_transcript_enc_format CHECK (
        transcript_enc IS NULL OR (
            JSONB_TYPEOF(transcript_enc) = 'object'
            AND transcript_enc ->> 'v' = '1'
            AND transcript_enc ->> 'alg' = 'A256GCM'
            AND NULLIF(btrim(transcript_enc ->> 'kid'), '') IS NOT NULL
            AND NULLIF(btrim(transcript_enc ->> 'iv'), '') IS NOT NULL
            AND NULLIF(btrim(transcript_enc ->> 'tag'), '') IS NOT NULL
            AND transcript_enc ? 'ct'
        )
    );

ALTER TABLE public.attempts
    DROP CONSTRAINT IF EXISTS attempts_scratchpad_enc_format,
    ADD CONSTRAINT attempts_scratchpad_enc_format CHECK (
        scratchpad_enc IS NULL OR (
            JSONB_TYPEOF(scratchpad_enc) = 'object'
            AND scratchpad_enc ->> 'v' = '1'
            AND scratchpad_enc ->> 'alg' = 'A256GCM'
            AND NULLIF(btrim(scratchpad_enc ->> 'kid'), '') IS NOT NULL
            AND NULLIF(btrim(scratchpad_enc ->> 'iv'), '') IS NOT NULL
            AND NULLIF(btrim(scratchpad_enc ->> 'tag'), '') IS NOT NULL
            AND scratchpad_enc ? 'ct'
        )
    );

ALTER TABLE public.feedback
    DROP CONSTRAINT IF EXISTS feedback_report_enc_format,
    ADD CONSTRAINT feedback_report_enc_format CHECK (
        report_enc IS NULL OR (
            JSONB_TYPEOF(report_enc) = 'object'
            AND report_enc ->> 'v' = '1'
            AND report_enc ->> 'alg' = 'A256GCM'
            AND NULLIF(btrim(report_enc ->> 'kid'), '') IS NOT NULL
            AND NULLIF(btrim(report_enc ->> 'iv'), '') IS NOT NULL
            AND NULLIF(btrim(report_enc ->> 'tag'), '') IS NOT NULL
            AND report_enc ? 'ct'
        )
    );

-- Update finish_grading & finish_credited_grading to store encrypted reports.
DROP FUNCTION IF EXISTS public.finish_credited_grading(UUID, UUID, JSONB);
DROP FUNCTION IF EXISTS public.finish_grading(UUID, UUID, JSONB);

CREATE FUNCTION public.finish_grading (
    p_attempt    UUID,
    p_token      UUID,
    p_report     JSONB,
    p_report_enc JSONB DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
    WITH released AS (
        UPDATE public.attempts
        SET grading_token = NULL,
            grading_started_at = NULL
        WHERE id = p_attempt
          AND grading_token = p_token
        RETURNING id
    ),
    saved AS (
        INSERT INTO public.feedback (attempt_id, report, report_enc)
        SELECT id, COALESCE(p_report, '{}'::jsonb), p_report_enc
        FROM released
        WHERE p_report IS NOT NULL OR p_report_enc IS NOT NULL
        ON CONFLICT (attempt_id) DO NOTHING
        RETURNING 1
    )
    SELECT EXISTS (SELECT 1 FROM released);
$$;

CREATE FUNCTION public.finish_credited_grading (
    p_attempt    UUID,
    p_token      UUID,
    p_report     JSONB,
    p_report_enc JSONB DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    IF NOT public.finish_grading(p_attempt, p_token, p_report, p_report_enc) THEN
        RETURN FALSE;
    END IF;

    IF (p_report IS NOT NULL OR p_report_enc IS NOT NULL)
       AND (
           NOT EXISTS (
               SELECT 1
               FROM public.ai_credit_usage c
               JOIN public.attempts a ON a.owner_id = c.owner_id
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

REVOKE ALL ON FUNCTION public.finish_grading(UUID, UUID, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finish_grading(UUID, UUID, JSONB, JSONB) TO service_role;

REVOKE ALL ON FUNCTION public.finish_credited_grading(UUID, UUID, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finish_credited_grading(UUID, UUID, JSONB, JSONB) TO service_role;

-- Update checkpoint_credited_voice to persist encrypted transcripts atomically.
DROP FUNCTION IF EXISTS public.checkpoint_credited_voice(UUID, UUID, JSONB, BOOLEAN);

CREATE FUNCTION public.checkpoint_credited_voice (
    p_attempt            UUID,
    p_worker             UUID,
    p_turns              JSONB,
    p_end                BOOLEAN,
    p_turns_enc          JSONB DEFAULT NULL,
    p_has_assistant_turn BOOLEAN DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    UPDATE public.attempts
    SET transcript = CASE WHEN p_turns_enc IS NOT NULL THEN '[]'::jsonb ELSE COALESCE(p_turns, '[]'::jsonb) END,
        transcript_enc = COALESCE(p_turns_enc, transcript_enc),
        last_activity_at = NOW(),
        ended_at = CASE WHEN p_end THEN NOW() ELSE NULL END
    WHERE id = p_attempt
      AND worker_id = p_worker
      AND ended_at IS NULL;

    IF NOT FOUND THEN
        RETURN p_end AND EXISTS (
            SELECT 1 FROM public.attempts
            WHERE id = p_attempt AND worker_id = p_worker AND ended_at IS NOT NULL
        );
    END IF;

    IF COALESCE(
        p_has_assistant_turn,
        EXISTS (
            SELECT 1
            FROM jsonb_array_elements(COALESCE(p_turns, '[]'::jsonb)) AS turn
            WHERE turn ->> 'role' = 'assistant'
              AND btrim(turn ->> 'content') <> ''
        )
    ) THEN
        IF NOT public.settle_ai_credit(p_attempt, TRUE) THEN
            RAISE EXCEPTION 'Voice credit unavailable';
        END IF;
    ELSIF p_end THEN
        PERFORM public.settle_ai_credit(p_attempt, FALSE);
    END IF;

    RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.checkpoint_credited_voice(UUID, UUID, JSONB, BOOLEAN, JSONB, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.checkpoint_credited_voice(UUID, UUID, JSONB, BOOLEAN, JSONB, BOOLEAN) TO service_role;

-- Update admit_ai_provider to include transcript_enc for web-side decryption on worker reconnect.
CREATE OR REPLACE FUNCTION public.admit_ai_provider(p_owner uuid,p_credit uuid,p_request uuid,p_purpose text,
    p_provider text,p_model text,p_version text,p_reserve bigint,p_limits jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
    paused_now boolean;
    ts timestamptz;
    today timestamptz;
    month_start timestamptz;
    spend record;
    job public.attempts;
BEGIN
    SELECT paused INTO STRICT paused_now FROM private.ai_gate FOR UPDATE;
    ts := clock_timestamp();
    IF paused_now THEN RETURN '{"status":"paused"}'; END IF;
    IF p_reserve IS NULL OR p_reserve <= 0 OR EXISTS (
        SELECT FROM unnest(ARRAY['day','month','userDay','userMonth','rpm','concurrency']) AS k
        WHERE coalesce((p_limits->>k)::bigint,0) <= 0
    ) OR NOT EXISTS (
        SELECT FROM public.ai_credit_usage c JOIN public.billing_accounts a USING(owner_id)
        WHERE c.id=p_credit AND c.owner_id=p_owner AND c.operation=p_purpose
        AND a.status='active' AND a.deletion_token IS NULL AND (
            (c.state='reserved' AND c.expires_at>ts) OR (p_purpose='voice' AND c.state='consumed'))
    ) THEN RETURN '{"status":"invalid"}'; END IF;

    IF EXISTS (SELECT FROM private.ai_attempts WHERE request_id=p_request) THEN
        RETURN '{"status":"duplicate"}';
    END IF;
    IF EXISTS (SELECT FROM private.ai_attempts WHERE provider=p_provider AND retry_after>ts) THEN
        RETURN '{"status":"cooldown"}';
    END IF;
    IF (SELECT count(*) FROM private.ai_attempts WHERE provider=p_provider
        AND started_at>ts-interval '1 minute') >= (p_limits->>'rpm')::int OR
       (SELECT count(*) FROM private.ai_attempts WHERE provider=p_provider
        AND finished_at IS NULL AND lease_until>ts) >= (p_limits->>'concurrency')::int THEN
        RETURN '{"status":"busy"}';
    END IF;

    today := date_trunc('day',ts,'UTC');
    month_start := date_trunc('month',ts,'UTC');
    SELECT sum(charge) AS monthly,
           sum(charge) FILTER (WHERE started_at>=today) AS daily,
           sum(charge) FILTER (WHERE owner_id=p_owner) AS user_monthly,
           sum(charge) FILTER (WHERE owner_id=p_owner AND started_at>=today) AS user_daily
      INTO spend FROM (
        SELECT started_at,owner_id,coalesce(estimated,reserved) AS charge
        FROM private.ai_attempts WHERE started_at>=month_start
      ) AS costs;
    IF coalesce(spend.monthly,0)+p_reserve > (p_limits->>'month')::bigint
        OR coalesce(spend.daily,0)+p_reserve > (p_limits->>'day')::bigint
        OR coalesce(spend.user_monthly,0)+p_reserve > (p_limits->>'userMonth')::bigint
        OR coalesce(spend.user_daily,0)+p_reserve > (p_limits->>'userDay')::bigint THEN
        RETURN '{"status":"budget"}';
    END IF;
    IF p_purpose='voice' THEN
        SELECT * INTO job FROM public.open_credited_voice_job(p_credit,p_request);
        IF NOT FOUND OR job.owner_id<>p_owner THEN RAISE EXCEPTION 'Voice lease unavailable'; END IF;
    END IF;
    INSERT INTO private.ai_attempts(request_id,owner_id,credit_id,purpose,provider,model,rate_version,reserved,started_at,lease_until)
    VALUES (p_request,p_owner,p_credit,p_purpose,p_provider,p_model,p_version,p_reserve,ts,
            ts + CASE WHEN p_purpose='voice' THEN interval '31 minutes' ELSE interval '2 minutes' END);
    RETURN jsonb_build_object('status','ok','job',CASE WHEN p_purpose='voice' THEN
        jsonb_build_object('owner_id',job.owner_id,'mode',job.mode,'questions',job.questions,
                           'transcript',job.transcript,'transcript_enc',job.transcript_enc,
                           'created_at',job.created_at) END);
END $$;
