BEGIN;

CREATE OR REPLACE FUNCTION private.create_profile()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    INSERT INTO public.profiles (id, name, photo_url)
    VALUES (NEW.id, LEFT(COALESCE(NULLIF(NEW.raw_user_meta_data ->> 'name', ''),
        NULLIF(NEW.raw_user_meta_data ->> 'full_name', ''),
        NULLIF(SPLIT_PART(NEW.email, '@', 1), ''), 'Candidate'), 80),
        NEW.raw_user_meta_data ->> 'avatar_url')
    ON CONFLICT (id) DO NOTHING;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION private.create_preferences()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    INSERT INTO public.user_preferences (user_id) VALUES (NEW.id)
    ON CONFLICT (user_id) DO NOTHING;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.create_profile(), private.create_preferences()
FROM PUBLIC, anon, authenticated;

-- Repair missing application records without overwriting existing profiles.
INSERT INTO public.profiles (id, name, photo_url)
SELECT id, LEFT(COALESCE(NULLIF(raw_user_meta_data ->> 'name', ''),
    NULLIF(raw_user_meta_data ->> 'full_name', ''),
    NULLIF(SPLIT_PART(email, '@', 1), ''), 'Candidate'), 80),
    raw_user_meta_data ->> 'avatar_url'
FROM auth.users ON CONFLICT (id) DO NOTHING;

INSERT INTO public.user_preferences (user_id)
SELECT id FROM auth.users ON CONFLICT (user_id) DO NOTHING;

COMMIT;
