import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { appUrl, required } from "./env";

// Creates a database client bound to the current session.
export function authCookieOptions() {
  return { httpOnly: true, secure: new URL(appUrl("/")).protocol === "https:" };
}

export async function sessionDb({ readOnly = false } = {}) {
  const jar = await cookies();
  return createServerClient(
    required("NEXT_PUBLIC_SUPABASE_URL"),
    required("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"),
    {
      cookieOptions: authCookieOptions(),
      cookies: {
        getAll: () => jar.getAll(),
        setAll: (items) => {
          if (readOnly) return; // The proxy refreshes cookies for rendered pages.
          for (const { name, value, options } of items) jar.set(name, value, options);
        },
      },
    },
  );
}
// Creates a database client for privileged server operations.
export function privilegedDb() {
  return createClient(required("NEXT_PUBLIC_SUPABASE_URL"), required("SUPABASE_SECRET_KEY"), {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}
