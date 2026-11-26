-- =====================================================================
-- PROJECT: Examify
-- DATABASE: Supabase / PostgreSQL
--
-- DESCRIPTION:
--   Database schema for user profiles, interview sets, interview
--   attempts, AI-generated feedback, voice workers and AI usage limits.
--
-- SECURITY:
--   Row Level Security (RLS) enabled on all application tables.
--   Ownership-based access for authenticated users.
--   Sensitive write operations restricted to the backend service role.
-- =====================================================================

BEGIN;


-- =====================================================================
-- 01. PRIVATE SCHEMA
-- =====================================================================

-- Stores internal functions and tables that should not be directly
-- accessible through the client-facing API.

CREATE SCHEMA IF NOT EXISTS private;

REVOKE ALL ON SCHEMA private
FROM PUBLIC, anon, authenticated;

GRANT USAGE ON SCHEMA private
TO service_role;


-- =====================================================================
-- 02. USER PROFILES
-- =====================================================================

-- Stores application-specific information for authenticated users.
-- Each profile corresponds to a user in Supabase Auth.

CREATE TABLE public.profiles (
    id          UUID PRIMARY KEY REFERENCES auth.users ON DELETE CASCADE,
    name        TEXT NOT NULL,
    photo_url   TEXT,
    target_role TEXT,
    level       TEXT,
    techstack   TEXT[] NOT NULL DEFAULT '{}',
    onboarded   BOOLEAN NOT NULL DEFAULT FALSE
);

-- =====================================================================
-- 03. AUTOMATIC PROFILE CREATION
-- =====================================================================

-- Automatically creates a profile when a new user registers.
-- Uses the user's metadata to populate their name and profile picture.
--
-- Name fallback order:
--   1. Name from authentication metadata.
--   2. Username extracted from the email address.
--   3. Default name: Candidate.
--
-- SECURITY DEFINER allows the authentication trigger to create a
-- profile without granting INSERT permissions to frontend users.

CREATE FUNCTION private.create_profile()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    INSERT INTO public.profiles (
        id,
        name,
        photo_url
    )
    VALUES (
        NEW.id,
        LEFT(
            COALESCE(
                NEW.raw_user_meta_data ->> 'name',
                SPLIT_PART(NEW.email, '@', 1),
                'Candidate'
            ),
            80
        ),
        NEW.raw_user_meta_data ->> 'avatar_url'
    );

    RETURN NEW;
END;
$$;


-- Prevent direct execution by frontend users.

REVOKE ALL ON FUNCTION private.create_profile()
FROM PUBLIC, anon, authenticated;


-- Execute profile creation after a new authentication user is inserted.

CREATE TRIGGER create_examify_profile
AFTER INSERT ON auth.users
FOR EACH ROW
EXECUTE FUNCTION private.create_profile();


-- =====================================================================
-- 04. INTERVIEW SETS
-- =====================================================================

-- Stores generated interview sets, including the target role,
-- experience level, interview type, technology stack and questions.
--
-- Each interview belongs to an authenticated user.
-- Each interview must contain between 3 and 10 questions.
-- Finalized interviews are discoverable by authenticated users.

CREATE TABLE public.interviews (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id    UUID NOT NULL REFERENCES auth.users ON DELETE CASCADE,
    role        TEXT NOT NULL,
    level       TEXT NOT NULL,
    type        TEXT NOT NULL,
    techstack   TEXT[] NOT NULL,
    questions   TEXT[] NOT NULL,
    finalized   BOOLEAN NOT NULL DEFAULT TRUE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CHECK (CARDINALITY(questions) BETWEEN 3 AND 10)
);


-- =====================================================================
-- 05. INTERVIEW ATTEMPTS
-- =====================================================================

-- Stores individual interview sessions.
--
-- Supported modes:
--   setup    : Interview configuration or question generation session.
--   practice : Actual interview practice session.
--
-- Also stores conversation transcripts, grading lease information,
-- voice worker assignment and session activity timestamps.

CREATE TABLE public.attempts (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id            UUID NOT NULL REFERENCES auth.users ON DELETE CASCADE,

    mode                TEXT NOT NULL
                        CHECK (mode IN ('setup', 'practice')),

    interview_id        UUID REFERENCES public.interviews ON DELETE SET NULL,

    questions           TEXT[] NOT NULL DEFAULT '{}',

    transcript          JSONB NOT NULL DEFAULT '[]'
                        CHECK (JSONB_TYPEOF(transcript) = 'array'),

    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ended_at            TIMESTAMPTZ,

    -- Temporary lease used to coordinate AI grading requests.
    grading_token       UUID,
    grading_started_at  TIMESTAMPTZ,

    -- Voice processing worker assigned to the session.
    worker_id           UUID,

    -- Tracks the latest recorded session activity.
    last_activity_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);


-- =====================================================================
-- 06. INTERVIEW FEEDBACK
-- =====================================================================

-- Stores AI-generated evaluation reports for interview attempts.
--
-- The attempt ID serves as the primary key, ensuring that each
-- interview attempt can have only one feedback report.
--
-- Feedback is automatically deleted when its attempt is deleted.

CREATE TABLE public.feedback (
    attempt_id  UUID PRIMARY KEY REFERENCES public.attempts ON DELETE CASCADE,
    report      JSONB NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);


-- =====================================================================
-- 07. AI USAGE TRACKING
-- =====================================================================

-- Internal table used to enforce AI request rate limits.
--
-- Usage is tracked independently for each user and operation.
-- Each operation has an hourly usage window.
--
-- This table is intentionally stored inside the private schema.

CREATE TABLE private.usage_windows (
    owner_id      UUID REFERENCES auth.users ON DELETE CASCADE,
    operation     TEXT,
    window_start  TIMESTAMPTZ,
    uses          INTEGER NOT NULL,

    PRIMARY KEY (owner_id, operation)
);


-- =====================================================================
-- 08. DATABASE INDEXES
-- =====================================================================

-- Optimizes retrieval of a user's interview sets, newest first.

CREATE INDEX interviews_owner_created
ON public.interviews (
    owner_id,
    created_at DESC
);


-- Partial index for discovering recently finalized interview sets.

CREATE INDEX interviews_recent
ON public.interviews (
    created_at DESC
)
WHERE finalized;


-- Optimizes retrieval of a user's interview history.

CREATE INDEX attempts_owner_created
ON public.attempts (
    owner_id,
    created_at DESC
);


-- Optimizes lookup of attempts associated with an interview set.
-- Also supports foreign key operations when an interview is deleted.

CREATE INDEX attempts_interview
ON public.attempts (
    interview_id
);


-- =====================================================================
-- 09. ENABLE ROW LEVEL SECURITY (RLS)
-- =====================================================================

-- RLS restricts which database rows can be accessed by each user.
-- Enable RLS on every application table, including internal tables.

ALTER TABLE public.profiles
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.interviews
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.attempts
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.feedback
ENABLE ROW LEVEL SECURITY;

ALTER TABLE private.usage_windows
ENABLE ROW LEVEL SECURITY;


-- =====================================================================
-- 10. TABLE ACCESS PERMISSIONS
-- =====================================================================

-- Remove existing default permissions from public-facing roles.
-- Explicitly grant only the permissions required by the application.

REVOKE ALL ON TABLE
    public.profiles,
    public.interviews,
    public.attempts,
    public.feedback
FROM PUBLIC, anon, authenticated;


-- Authenticated users can read records permitted by RLS policies.

GRANT SELECT ON TABLE
    public.profiles,
    public.interviews,
    public.attempts,
    public.feedback
TO authenticated;


-- Allow users to update only approved profile fields.
-- The primary key cannot be modified by authenticated users.

GRANT UPDATE (
    name,
    photo_url,
    target_role,
    level,
    techstack,
    onboarded
)
ON public.profiles
TO authenticated;


-- The trusted backend receives full table access.
-- Supabase service_role bypasses RLS.

GRANT ALL ON TABLE
    public.profiles,
    public.interviews,
    public.attempts,
    public.feedback
TO service_role;


-- Restrict internal AI usage records to the backend.

REVOKE ALL ON TABLE private.usage_windows
FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE private.usage_windows
TO service_role;


-- =====================================================================
-- 11. RLS POLICIES: USER PROFILES
-- =====================================================================

-- Allow authenticated users to retrieve only their own profile.

CREATE POLICY own_profile
ON public.profiles
FOR SELECT
TO authenticated
USING (
    id = (SELECT auth.uid())
);


-- Allow authenticated users to update only their own profile.
--
-- USING validates ownership before the update.
-- WITH CHECK validates ownership after the update.

CREATE POLICY edit_profile
ON public.profiles
FOR UPDATE
TO authenticated
USING (
    id = (SELECT auth.uid())
)
WITH CHECK (
    id = (SELECT auth.uid())
);


-- No client INSERT or DELETE policies are defined.
-- Profile creation is handled by the authentication trigger.
-- Profile deletion is handled through the auth.users foreign key.


-- =====================================================================
-- 12. RLS POLICIES: INTERVIEW SETS
-- =====================================================================

-- Authenticated users can view:
--   1. Finalized interview sets created by any user.
--   2. Their own interview sets, including unfinalized sets.
--
-- Other users' unfinalized interviews remain inaccessible.

CREATE POLICY discover_sets
ON public.interviews
FOR SELECT
TO authenticated
USING (
    finalized = TRUE
    OR owner_id = (SELECT auth.uid())
);


-- Interview creation, modification and deletion are restricted
-- to the trusted backend.


-- =====================================================================
-- 13. RLS POLICIES: INTERVIEW ATTEMPTS
-- =====================================================================

-- Authenticated users can retrieve only their own interview attempts.
-- This protects interview transcripts and session information
-- from being accessed by other users.

CREATE POLICY own_attempts
ON public.attempts
FOR SELECT
TO authenticated
USING (
    owner_id = (SELECT auth.uid())
);


-- Attempt creation, transcript updates, worker assignment and
-- grading operations are restricted to the trusted backend.


-- =====================================================================
-- 14. RLS POLICIES: INTERVIEW FEEDBACK
-- =====================================================================

-- Users can retrieve feedback only when they own the associated
-- interview attempt.
--
-- Ownership is determined through the attempts table.

CREATE POLICY own_feedback
ON public.feedback
FOR SELECT
TO authenticated
USING (
    EXISTS (
        SELECT 1
        FROM public.attempts AS a
        WHERE a.id = feedback.attempt_id
          AND a.owner_id = (SELECT auth.uid())
    )
);


-- Feedback creation, modification and deletion are restricted
-- to the trusted backend.


-- =====================================================================
-- 15. RLS POLICIES: AI USAGE TRACKING
-- =====================================================================

-- No frontend RLS policies are created for private.usage_windows.
--
-- With RLS enabled and client permissions revoked, anonymous and
-- authenticated users cannot access the table.
--
-- Only the trusted backend service role can manage usage records.


-- =====================================================================
-- 16. FUNCTION: CLAIM GRADING
-- =====================================================================

-- Acquires a temporary grading lease for an interview attempt.
--
-- An attempt can be claimed when:
--   1. The attempt exists.
--   2. The attempt is in practice mode.
--   3. The interview has ended.
--   4. No grading lease exists or the lease is older than 4 minutes.
--   5. No feedback report has already been generated.
--
-- The temporary lease helps prevent concurrent grading requests.
--
-- Returns:
--   TRUE  : Grading lease acquired successfully.
--   FALSE : Attempt is unavailable or already being graded.

CREATE FUNCTION public.claim_grading (
    p_attempt UUID,
    p_token   UUID
)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
    WITH claimed AS (
        UPDATE public.attempts AS a
        SET
            grading_token = p_token,
            grading_started_at = NOW()
        WHERE a.id = p_attempt
          AND a.mode = 'practice'
          AND a.ended_at IS NOT NULL
          AND (
              a.grading_token IS NULL
              OR a.grading_started_at < NOW() - INTERVAL '4 minutes'
          )
          AND NOT EXISTS (
              SELECT 1
              FROM public.feedback AS f
              WHERE f.attempt_id = a.id
          )
        RETURNING 1
    )
    SELECT EXISTS (
        SELECT 1
        FROM claimed
    );
$$;


-- =====================================================================
-- 17. FUNCTION: FINISH GRADING
-- =====================================================================

-- Completes a grading operation and releases its temporary lease.
--
-- The supplied grading token must match the active lease.
-- This prevents a different or expired worker from completing
-- an operation after another worker has acquired the lease.
--
-- If a report is provided, feedback is inserted.
-- If the report is NULL, the lease is released without feedback.
--
-- Existing feedback reports are not overwritten.
--
-- Returns:
--   TRUE  : Matching grading lease released successfully.
--   FALSE : Attempt or grading token did not match.

CREATE FUNCTION public.finish_grading (
    p_attempt UUID,
    p_token   UUID,
    p_report  JSONB
)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
    WITH released AS (
        UPDATE public.attempts
        SET
            grading_token = NULL,
            grading_started_at = NULL
        WHERE id = p_attempt
          AND grading_token = p_token
        RETURNING id
    ),
    saved AS (
        INSERT INTO public.feedback (
            attempt_id,
            report
        )
        SELECT
            id,
            p_report
        FROM released
        WHERE p_report IS NOT NULL
        ON CONFLICT (attempt_id)
        DO NOTHING
        RETURNING 1
    )
    SELECT EXISTS (
        SELECT 1
        FROM released
    );
$$;


-- =====================================================================
-- 18. GRADING FUNCTION PERMISSIONS
-- =====================================================================

-- Grading functions must not be directly accessible to clients.

REVOKE ALL ON FUNCTION
    public.claim_grading(UUID, UUID),
    public.finish_grading(UUID, UUID, JSONB)
FROM PUBLIC, anon, authenticated;


-- Allow only the backend service role to execute grading functions.

GRANT EXECUTE ON FUNCTION
    public.claim_grading(UUID, UUID),
    public.finish_grading(UUID, UUID, JSONB)
TO service_role;


-- =====================================================================
-- 19. FUNCTION: OPEN VOICE JOB
-- =====================================================================

-- Assigns a voice processing worker to an active interview attempt.
--
-- Only attempts that have not ended are eligible.
-- Updates the session's last activity timestamp.
--
-- An existing worker assignment may be replaced.
--
-- Returns:
--   The updated attempt record if the attempt is active.
--   An empty result if the attempt does not exist or has ended.

CREATE FUNCTION public.open_voice_job (
    p_attempt UUID,
    p_worker  UUID
)
RETURNS SETOF public.attempts
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
    UPDATE public.attempts
    SET
        worker_id = p_worker,
        last_activity_at = NOW()
    WHERE id = p_attempt
      AND ended_at IS NULL
    RETURNING *;
$$;


-- Restrict voice worker assignment to the trusted backend.

REVOKE ALL ON FUNCTION public.open_voice_job(UUID, UUID)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.open_voice_job(UUID, UUID)
TO service_role;


-- =====================================================================
-- 20. FUNCTION: RESERVE AI USAGE
-- =====================================================================

-- Atomically reserves an AI request against a user's hourly limit.
--
-- Rate limit:
--   Maximum 12 requests per user, per operation, per hourly window.
--
-- Behaviour:
--   1. Creates a usage record for the first request.
--   2. Increments usage within the current hourly window.
--   3. Resets usage when a new hourly window begins.
--   4. Rejects additional requests when the limit is reached.
--
-- INSERT ... ON CONFLICT ensures that concurrent requests update
-- the usage counter atomically.
--
-- Returns:
--   TRUE  : AI request successfully reserved.
--   FALSE : Hourly usage limit reached.

CREATE FUNCTION public.reserve_ai_use (
    p_owner     UUID,
    p_operation TEXT
)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
    WITH reservation AS (
        INSERT INTO private.usage_windows AS w (
            owner_id,
            operation,
            window_start,
            uses
        )
        VALUES (
            p_owner,
            p_operation,
            DATE_TRUNC('hour', NOW()),
            1
        )
        ON CONFLICT (owner_id, operation)
        DO UPDATE
        SET
            window_start = EXCLUDED.window_start,
            uses = CASE
                WHEN w.window_start = EXCLUDED.window_start
                    THEN w.uses + 1
                ELSE 1
            END
        WHERE w.window_start <> EXCLUDED.window_start
           OR w.uses < 12
        RETURNING 1
    )
    SELECT EXISTS (
        SELECT 1
        FROM reservation
    );
$$;


-- Restrict AI usage reservation to the trusted backend.
-- Prevent clients from manipulating their own usage counters.

REVOKE ALL ON FUNCTION public.reserve_ai_use(UUID, TEXT)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.reserve_ai_use(UUID, TEXT)
TO service_role;


-- =====================================================================
-- 21. COMMIT DATABASE TRANSACTION
-- =====================================================================

-- Commit all database objects, permissions and security policies.
-- If any statement fails, the transaction can be rolled back.

COMMIT;


-- =====================================================================
-- 22. VERIFY ROW LEVEL SECURITY
-- =====================================================================

SELECT
    schemaname AS schema_name,
    tablename AS table_name,
    rowsecurity AS rls_enabled
FROM pg_tables
WHERE schemaname IN ('public', 'private')
  AND tablename IN (
      'profiles',
      'interviews',
      'attempts',
      'feedback',
      'usage_windows'
  )
ORDER BY
    schemaname,
    tablename;


-- =====================================================================
-- 23. VERIFY RLS POLICIES
-- =====================================================================

SELECT
    schemaname AS schema_name,
    tablename AS table_name,
    policyname AS policy_name,
    permissive,
    roles,
    cmd AS operation,
    qual AS using_expression,
    with_check
FROM pg_policies
WHERE schemaname IN ('public', 'private')
  AND tablename IN (
      'profiles',
      'interviews',
      'attempts',
      'feedback',
      'usage_windows'
  )
ORDER BY
    schemaname,
    tablename,
    policyname;


-- =====================================================================
-- END OF EXAMIFY DATABASE SCHEMA
-- =====================================================================
