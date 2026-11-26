-- Account preferences are added separately so the already-applied initial
-- schema migration remains immutable.
BEGIN;

CREATE TABLE public.user_preferences (
    user_id UUID PRIMARY KEY REFERENCES auth.users ON DELETE CASCADE,
    live_captions BOOLEAN NOT NULL DEFAULT TRUE,
    theme TEXT NOT NULL DEFAULT 'system' CHECK (theme IN ('light', 'dark', 'system'))
);

ALTER TABLE public.user_preferences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.user_preferences FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.user_preferences TO authenticated;
GRANT ALL ON public.user_preferences TO service_role;
CREATE POLICY own_preferences ON public.user_preferences
    FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));

CREATE FUNCTION private.create_preferences()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    INSERT INTO public.user_preferences (user_id) VALUES (NEW.id);
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.create_preferences() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER create_examify_preferences AFTER INSERT ON auth.users
    FOR EACH ROW EXECUTE FUNCTION private.create_preferences();

ALTER TABLE public.interviews
    ADD COLUMN source TEXT NOT NULL DEFAULT 'form'
    CHECK (source IN ('form', 'voice', 'quick_start', 'retake'));

COMMIT;
