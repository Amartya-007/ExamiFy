import { readJson } from "@/lib/request-body";
import { z } from "zod";
import { sessionDb } from "@/lib/db";
import { appUrl, required } from "@/lib/env";
import { accountAuthorization, authenticated, endpoint, HttpError } from "@/lib/http";

const email = z.email().max(254);
const password = z.string().min(8).max(128);
type Context = { params: Promise<{ action: string }> };

async function googleEnabled() {
  try {
    const settings = await fetch(
      new URL("/auth/v1/settings", required("NEXT_PUBLIC_SUPABASE_URL")),
      {
        headers: { apikey: required("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY") },
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      },
    );
    if (!settings.ok) return false;
    const result: unknown = await settings.json();
    return z.object({ external: z.object({ google: z.literal(true) }) }).safeParse(result).success;
  } catch {
    return false;
  }
}

// Handles authentication actions supplied through the route action.
export function POST(req: Request, ctx: Context) {
  return endpoint(req, async () => {
    const { action } = await ctx.params;
    const db = await sessionDb();
    const callback = appUrl("/auth/callback");
    switch (action) {
      case "signup": {
        const input = z
          .object({ name: z.string().trim().min(2).max(80), email, password })
          .parse(await readJson(req));
        const { data, error } = await db.auth.signUp({
          email: input.email,
          password: input.password,
          options: { data: { name: input.name }, emailRedirectTo: callback },
        });
        if (error) {
          if (error.status === 429 && error.code === "over_email_send_rate_limit")
            throw new HttpError(
              429,
              "Examify has reached its email sending limit. Check your inbox for an earlier confirmation link or try again later.",
            );
          if (error.status === 429)
            throw new HttpError(429, "Too many registration attempts. Try again shortly.");
          if (error.code === "email_address_invalid")
            throw new HttpError(400, "Enter a valid email address that can receive messages.");
          console.error("Supabase registration failed", error.code, error.status);
          throw new HttpError(400, "Could not create the account. Try again later.");
        }
        if (data.session && data.user) {
          const account = await accountAuthorization(data.user.id);
          if (account.status === "suspended") {
            return { ok: true, signedIn: true, restricted: true };
          }
        }
        return { ok: true, signedIn: !!data.session };
      }
      case "signin": {
        const input = z
          .object({ email, password: z.string().min(1).max(128) })
          .parse(await readJson(req));
        const { data, error } = await db.auth.signInWithPassword(input);
        if (error) {
          if (error.code === "email_not_confirmed")
            throw new HttpError(
              403,
              "Confirm your email before signing in.",
              "EMAIL_NOT_CONFIRMED",
            );
          if (error.status === 429)
            throw new HttpError(429, "Too many attempts. Try again shortly.");
          if (typeof error.status === "number" && error.status < 500)
            throw new HttpError(401, "Email or password is incorrect.", "INVALID_CREDENTIALS");
          throw new HttpError(
            503,
            "Authentication service is unavailable. Try again shortly.",
            "AUTH_UNAVAILABLE",
          );
        }
        const account = await accountAuthorization(data.user.id);
        return account.status === "suspended" ? { ok: true, restricted: true } : { ok: true };
      }
      case "google": {
        if (!(await googleEnabled()))
          throw new HttpError(
            503,
            "Google sign-in is unavailable. Try signing in with email.",
            "GOOGLE_UNAVAILABLE",
          );
        const { data, error } = await db.auth.signInWithOAuth({
          provider: "google",
          options: { redirectTo: callback, skipBrowserRedirect: true },
        });
        if (error) throw new HttpError(502, "Google sign-in is unavailable.");
        return { url: data.url };
      }
      case "forgot": {
        const input = z.object({ email }).parse(await readJson(req));
        const { error } = await db.auth.resetPasswordForEmail(input.email, {
          redirectTo: callback,
        });
        if (error?.status === 429)
          throw new HttpError(429, "Too many reset requests. Try again shortly.");
        if (error && error.status && error.status >= 500)
          throw new HttpError(503, "Email delivery unavailable.");
        return { ok: true };
      }
      case "password": {
        const { db } = await authenticated();
        const input = z
          .object({ password, currentPassword: z.string().max(128).optional() })
          .parse(await readJson(req));
        const { error } = await db.auth.updateUser({
          password: input.password,
          ...(input.currentPassword ? { current_password: input.currentPassword } : {}),
        });
        if (error)
          throw new HttpError(
            400,
            "Password update failed. Request a fresh recovery link or check your current password.",
          );
        return { ok: true };
      }
      case "signout": {
        const { error } = await db.auth.signOut({ scope: "local" });
        if (error) throw new HttpError(502, "Sign-out failed.");
        return { ok: true };
      }
      default:
        throw new HttpError(404, "Unknown auth action.");
    }
  });
}
