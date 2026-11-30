-- Hosted service_role cannot SELECT auth.users, and apply_payment reads it for the receipt
-- snapshot. Run it as its owner instead; EXECUTE stays limited to service_role.
ALTER FUNCTION public.apply_payment(JSONB, TIMESTAMPTZ) SECURITY DEFINER;
REVOKE ALL ON FUNCTION public.apply_payment(JSONB, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_payment(JSONB, TIMESTAMPTZ) TO service_role;
