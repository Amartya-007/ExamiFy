-- =====================================================================
-- 01. AI CREDIT BALANCE
-- =====================================================================

-- Calculate available credits after deducting consumed and active reservations.

CREATE FUNCTION public.ai_credit_balance (
    p_owner UUID
)
RETURNS INTEGER
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
    SELECT (
        COALESCE(
            (
                SELECT SUM(amount)
                FROM private.ai_credit_grants
                WHERE owner_id = p_owner
            ),
            0
        )
        -
        (
            SELECT COUNT(*)
            FROM public.ai_credit_usage
            WHERE owner_id = p_owner
              AND (
                  state = 'consumed'
                  OR (
                      state = 'reserved'
                      AND expires_at > NOW()
                  )
              )
        )
    )::INTEGER;
$$;


-- =====================================================================
-- 02. PRIVATE SESSION RETRIEVAL
-- =====================================================================

-- Retrieve active authentication sessions for a specified user.
-- Keep direct access to auth.sessions outside the Data API.

CREATE FUNCTION private.examify_sessions (
    p_owner UUID
)
RETURNS TABLE (
    id             UUID,
    device         TEXT,
    last_active_at TIMESTAMPTZ
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT
        s.id,

        COALESCE(
            NULLIF(LEFT(s.user_agent, 160), ''),
            'Unknown device'
        ),

        COALESCE(
            s.refreshed_at AT TIME ZONE 'UTC',
            s.created_at
        )

    FROM auth.sessions s
    WHERE s.user_id = p_owner
      AND (
          s.not_after IS NULL
          OR s.not_after > NOW()
      )
    ORDER BY COALESCE(s.refreshed_at AT TIME ZONE 'UTC', s.created_at) DESC;
$$;


-- =====================================================================
-- 03. PUBLIC SESSION RPC
-- =====================================================================

-- Expose session retrieval through a backend-only RPC function.

CREATE FUNCTION public.examify_sessions (
    p_owner UUID
)
RETURNS TABLE (
    id             UUID,
    device         TEXT,
    last_active_at TIMESTAMPTZ
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
    SELECT * FROM private.examify_sessions(p_owner);
$$;


-- =====================================================================
-- 04. FUNCTION ACCESS PERMISSIONS
-- =====================================================================

-- Prevent direct function execution by frontend users.

REVOKE ALL ON FUNCTION
    private.examify_sessions(UUID),
    public.examify_sessions(UUID),
    public.ai_credit_balance(UUID)
FROM PUBLIC, anon, authenticated;


-- Restrict execution to the trusted backend.

GRANT EXECUTE ON FUNCTION
    private.examify_sessions(UUID),
    public.examify_sessions(UUID),
    public.ai_credit_balance(UUID)
TO service_role;