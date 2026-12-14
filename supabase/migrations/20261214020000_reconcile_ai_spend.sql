-- Reconciliation: missing objects from 20261213020000_ai_spend.sql
-- admit_ai_provider is intentionally excluded — the newer version from
-- 20261213100000_encrypted_sensitive_fields.sql is already in production and must be preserved.
-- Uses IF NOT EXISTS throughout so this migration is safe to apply after 020000 or standalone.

BEGIN;

CREATE TABLE IF NOT EXISTS private.ai_gate (
    singleton boolean PRIMARY KEY CHECK (singleton),
    paused boolean NOT NULL DEFAULT false
);
INSERT INTO private.ai_gate(singleton) VALUES(true) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS private.ai_attempts (
    request_id uuid PRIMARY KEY,
    owner_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
    credit_id uuid NOT NULL,
    purpose text NOT NULL CHECK (purpose IN ('questions','grading','voice')),
    provider text NOT NULL CHECK (provider IN ('openai','gemini')),
    model text NOT NULL CHECK (length(model) BETWEEN 1 AND 128),
    rate_version text NOT NULL CHECK (length(rate_version) BETWEEN 1 AND 64),
    reserved bigint NOT NULL CHECK (reserved > 0),
    estimated bigint CHECK (estimated >= 0),
    started_at timestamptz NOT NULL,
    lease_until timestamptz NOT NULL,
    finished_at timestamptz,
    retry_after timestamptz,
    outcome text CHECK (outcome IN ('success','invalid','failed','throttled','cancelled','timeout')),
    input_tokens integer CHECK (input_tokens >= 0),
    output_tokens integer CHECK (output_tokens >= 0),
    cached_tokens integer CHECK (cached_tokens BETWEEN 0 AND input_tokens)
);

CREATE INDEX IF NOT EXISTS ai_owner_usage ON private.ai_attempts(owner_id, started_at);
CREATE INDEX IF NOT EXISTS ai_spend_period ON private.ai_attempts(started_at);
CREATE INDEX IF NOT EXISTS ai_provider_rate ON private.ai_attempts(provider, started_at);
CREATE INDEX IF NOT EXISTS ai_provider_cooldown ON private.ai_attempts(provider, retry_after) WHERE retry_after IS NOT NULL;
CREATE INDEX IF NOT EXISTS ai_provider_active ON private.ai_attempts(provider, lease_until) WHERE finished_at IS NULL;

ALTER TABLE private.ai_gate ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.ai_attempts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON private.ai_gate, private.ai_attempts FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE ON private.ai_gate TO service_role;
GRANT SELECT, INSERT, UPDATE ON private.ai_attempts TO service_role;

CREATE OR REPLACE FUNCTION public.pause_ai_provider(p_actor uuid, p_paused boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE previous boolean;
BEGIN
    PERFORM pg_advisory_xact_lock(710031);
    IF NOT EXISTS (SELECT FROM public.account_access a JOIN public.billing_accounts b USING(owner_id)
        WHERE a.owner_id=p_actor AND a.role='super_admin' AND a.status='active'
          AND a.permissions @> ARRAY['admin.access','analytics.view','billing.view']
          AND b.deletion_token IS NULL) THEN
        RAISE EXCEPTION 'Access denied' USING ERRCODE='42501';
    END IF;
    SELECT paused INTO STRICT previous FROM private.ai_gate FOR UPDATE;
    UPDATE private.ai_gate SET paused=p_paused WHERE singleton;
    INSERT INTO public.admin_audit_log(admin_id,action,previous_state,new_state,result)
    VALUES(p_actor,'ai.pause',jsonb_build_object('paused',previous),jsonb_build_object('paused',p_paused),'success');
    RETURN p_paused;
END $$;

CREATE OR REPLACE FUNCTION public.finish_ai_provider(p_request uuid, p_credit uuid, p_outcome text,
    p_input int, p_output int, p_cached int, p_estimate bigint, p_backoff int)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE ts timestamptz;
BEGIN
    PERFORM 1 FROM private.ai_gate FOR UPDATE;
    ts := clock_timestamp();
    UPDATE private.ai_attempts SET finished_at=ts, outcome=p_outcome, input_tokens=p_input,
        output_tokens=p_output, cached_tokens=p_cached,
        estimated=CASE WHEN purpose='voice' AND p_outcome='success'
            THEN ceil(reserved * least(1, extract(epoch FROM ts-started_at)/1800))
            ELSE p_estimate END,
        retry_after=CASE WHEN p_backoff>0 THEN ts + make_interval(secs=>p_backoff) END
    WHERE request_id=p_request AND credit_id=p_credit AND finished_at IS NULL;
    RETURN FOUND OR EXISTS (SELECT FROM private.ai_attempts WHERE request_id=p_request AND credit_id=p_credit);
END $$;

CREATE OR REPLACE FUNCTION public.ai_usage_summary() RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
    SELECT jsonb_build_object('paused',(SELECT paused FROM private.ai_gate),
        'rows',coalesce(jsonb_agg(t ORDER BY t.provider,t.model,t.purpose),'[]')) FROM (
        SELECT provider,model,purpose,count(*) AS attempts,
           count(*) FILTER(WHERE (outcome IS NOT NULL AND outcome<>'success')
                OR (finished_at IS NULL AND lease_until<now())) AS failed,
           count(*) FILTER(WHERE finished_at IS NULL AND lease_until>=now()) AS active,
           count(*) FILTER(WHERE estimated IS NULL) AS uncertain,
           sum(input_tokens) AS input, sum(output_tokens) AS output, sum(cached_tokens) AS cached,
           sum(coalesce(estimated,reserved)) AS monthly,
           coalesce(sum(coalesce(estimated,reserved)) FILTER(WHERE started_at>=date_trunc('day',now(),'UTC')),0) AS daily,
           max(retry_after)>now() AS cooling
        FROM private.ai_attempts WHERE started_at>=date_trunc('month',now(),'UTC')
        GROUP BY provider,model,purpose
    ) AS t
$$;

REVOKE ALL ON FUNCTION
    public.pause_ai_provider(uuid, boolean),
    public.finish_ai_provider(uuid, uuid, text, int, int, int, bigint, int),
    public.ai_usage_summary()
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
    public.pause_ai_provider(uuid, boolean),
    public.finish_ai_provider(uuid, uuid, text, int, int, int, bigint, int),
    public.ai_usage_summary()
    TO service_role;

COMMIT;
