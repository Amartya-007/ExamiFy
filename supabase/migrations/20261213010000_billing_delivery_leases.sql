-- Expand-only. Drain legacy cron and webhook workers before enabling the new writers.
-- Keep legacy RPCs callable until the application rollback window closes.
ALTER TABLE public.billing_jobs ADD COLUMN lease_token uuid;
ALTER TABLE public.webhook_events
    ADD COLUMN lease_token uuid,
    ADD COLUMN locked_until timestamptz NOT NULL DEFAULT '-infinity',
    ADD COLUMN attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0);

CREATE FUNCTION public.claim_billing_job(p_name text, p_token uuid, p_seconds integer)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
    IF p_token IS NULL OR p_seconds IS NULL OR p_seconds NOT BETWEEN 1 AND 600 THEN
        RAISE EXCEPTION 'Invalid billing lease';
    END IF;
    INSERT INTO public.billing_jobs AS j(name, locked_until, lease_token)
    VALUES (p_name, now() + make_interval(secs => p_seconds), p_token)
    ON CONFLICT (name) DO UPDATE
        SET locked_until = excluded.locked_until, lease_token = excluded.lease_token
        WHERE j.locked_until <= now();
    RETURN FOUND;
END;
$$;

-- An in-flight duplicate must retry. Only a completed event can safely return duplicate.
CREATE FUNCTION public.claim_billing_event(p_id text, p_event text, p_token uuid)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE result text;
BEGIN
    IF p_token IS NULL THEN RAISE EXCEPTION 'Missing event lease'; END IF;
    INSERT INTO public.webhook_events AS e(id, event, lease_token, locked_until, attempts)
    VALUES (p_id, p_event, p_token, now() + interval '2 minutes', 1)
    ON CONFLICT (id) DO UPDATE SET
        lease_token = excluded.lease_token, locked_until = excluded.locked_until,
        attempts = e.attempts + 1
    WHERE e.processed_at IS NULL AND e.event = excluded.event AND e.locked_until <= now();
    IF FOUND THEN RETURN 'claimed'; END IF;
    SELECT CASE WHEN event <> p_event THEN 'conflict'
                WHEN processed_at IS NOT NULL THEN 'duplicate' ELSE 'busy' END
      INTO result FROM public.webhook_events WHERE id = p_id;
    RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.claim_billing_job(text,uuid,integer),
    public.claim_billing_event(text,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_billing_job(text,uuid,integer),
    public.claim_billing_event(text,text,uuid) TO service_role;
