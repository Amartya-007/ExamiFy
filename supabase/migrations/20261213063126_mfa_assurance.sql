BEGIN;

-- The six active_account RLS policies already invoke this helper once per statement.
-- Check current enrollment, including for JWTs issued before enrollment.
CREATE OR REPLACE FUNCTION private.current_account_active() RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.billing_accounts AS b
        WHERE b.owner_id = (SELECT auth.uid()) AND b.status = 'active'
          AND (
              (SELECT auth.jwt() ->> 'aal') = 'aal2'
              OR NOT EXISTS (
                  SELECT 1 FROM auth.mfa_factors AS f
                  WHERE f.user_id = b.owner_id AND f.status = 'verified'
              )
          )
    );
$$;
REVOKE ALL ON FUNCTION private.current_account_active() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.current_account_active() TO authenticated;

COMMIT;
