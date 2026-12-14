-- Reconciliation: missing objects from 20261214010000_encrypted_backfill_guard.sql
-- Revision tokens are valid only for the immediate page read / conditional write.
-- Checkpoints retain IDs only. Never put prior field values in a URL or a filter.
-- Uses CREATE OR REPLACE so safe to apply after 010000 or standalone.

BEGIN;

CREATE OR REPLACE FUNCTION public.crypto_backfill_page(p_scope text, p_after uuid, p_limit integer)
RETURNS TABLE(id uuid, owner_id uuid, revision text, fields jsonb)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
BEGIN
    IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 200 THEN
        RAISE EXCEPTION 'Invalid page size';
    END IF;
    IF p_scope = 'attempts' THEN
        RETURN QUERY
        SELECT a.id, a.owner_id, a.xmin::text,
               jsonb_build_object('transcript', a.transcript, 'transcript_enc', a.transcript_enc,
                                  'scratchpad', a.scratchpad, 'scratchpad_enc', a.scratchpad_enc)
        FROM public.attempts a
        WHERE p_after IS NULL OR a.id > p_after
        ORDER BY a.id LIMIT p_limit;
    ELSIF p_scope = 'feedback' THEN
        RETURN QUERY
        SELECT f.attempt_id, a.owner_id, f.xmin::text,
               jsonb_build_object('report', f.report, 'report_enc', f.report_enc)
        FROM public.feedback f JOIN public.attempts a ON a.id = f.attempt_id
        WHERE p_after IS NULL OR f.attempt_id > p_after
        ORDER BY f.attempt_id LIMIT p_limit;
    ELSE
        RAISE EXCEPTION 'Invalid backfill scope';
    END IF;
END $$;

CREATE OR REPLACE FUNCTION public.crypto_backfill_replace(
    p_scope text, p_id uuid, p_owner uuid, p_revision text, p_patch jsonb
) RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
    IF jsonb_typeof(p_patch) IS DISTINCT FROM 'object' OR p_patch = '{}'::jsonb
       OR EXISTS (SELECT 1 FROM jsonb_each(p_patch) entry WHERE jsonb_typeof(entry.value) <> 'object') THEN
        RAISE EXCEPTION 'Invalid encrypted replacement';
    END IF;
    IF p_scope = 'attempts' AND p_patch - 'transcript_enc' - 'scratchpad_enc' = '{}'::jsonb THEN
        UPDATE public.attempts a SET
            transcript = CASE WHEN p_patch ? 'transcript_enc' THEN '[]'::jsonb ELSE a.transcript END,
            transcript_enc = COALESCE(p_patch->'transcript_enc', a.transcript_enc),
            scratchpad = CASE WHEN p_patch ? 'scratchpad_enc' THEN '' ELSE a.scratchpad END,
            scratchpad_enc = COALESCE(p_patch->'scratchpad_enc', a.scratchpad_enc)
        WHERE a.id = p_id AND a.owner_id = p_owner AND a.xmin::text = p_revision;
        RETURN FOUND;
    ELSIF p_scope = 'feedback' AND p_patch - 'report_enc' = '{}'::jsonb THEN
        PERFORM 1 FROM public.attempts a WHERE a.id = p_id AND a.owner_id = p_owner FOR SHARE;
        IF NOT FOUND THEN RETURN FALSE; END IF;
        UPDATE public.feedback f SET report = '{}'::jsonb, report_enc = p_patch->'report_enc'
        WHERE f.attempt_id = p_id AND f.xmin::text = p_revision;
        RETURN FOUND;
    ELSE
        RAISE EXCEPTION 'Invalid backfill fields';
    END IF;
END $$;

REVOKE ALL ON FUNCTION
    public.crypto_backfill_page(text, uuid, integer),
    public.crypto_backfill_replace(text, uuid, uuid, text, jsonb)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
    public.crypto_backfill_page(text, uuid, integer),
    public.crypto_backfill_replace(text, uuid, uuid, text, jsonb)
    TO service_role;

COMMIT;
