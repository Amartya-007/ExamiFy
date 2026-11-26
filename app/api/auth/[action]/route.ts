import { z } from "zod";
import { sessionDb } from "@/lib/db";
import { appUrl } from "@/lib/env";
import { endpoint, HttpError, authenticated } from "@/lib/http";

const email = z.email().max(254);
const password = z.string().min(8).max(128);
type Context = { params: Promise<{ action: string }> };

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
          .parse(await req.json());
        const { error } = await db.auth.signUp({
          email: input.email,
          password: input.password,
          options: { data: { name: input.name }, emailRedirectTo: callback },
        });
        if (error) throw new HttpError(400, "Could not create the account.");
        return { ok: true };
      }
      case "signin": {
        const input = z
          .object({ email, password: z.string().max(128) })
          .parse(await req.json());
        const { error } = await db.auth.signInWithPassword(input);
        if (error) throw new HttpError(401, "Sign-in failed.");
        return { ok: true };
      }
      case "google": {
        const { data, error } = await db.auth.signInWithOAuth({
          provider: "google",
          options: { redirectTo: callback, skipBrowserRedirect: true },
        });
        if (error) throw new HttpError(502, "Google sign-in is unavailable.");
        return { url: data.url };
      }
      case "forgot": {
        const input = z.object({ email }).parse(await req.json());
        const { error } = await db.auth.resetPasswordForEmail(input.email, {
          redirectTo: callback,
        });
        if (error && error.status && error.status >= 500)
          throw new HttpError(503, "Email delivery unavailable.");
        return { ok: true };
      }
      case "password": {
        await authenticated();
        const input = z
          .object({ password, currentPassword: z.string().optional() })
          .parse(await req.json());
        const { error } = await db.auth.updateUser({
          password: input.password,
          ...(input.currentPassword
            ? { current_password: input.currentPassword }
            : {}),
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
