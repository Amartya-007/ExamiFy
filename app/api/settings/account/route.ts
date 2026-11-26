import { z } from "zod";
import { authenticated, endpoint, HttpError } from "@/lib/http";
import { privilegedDb } from "@/lib/db";

// Permanently delete the authenticated user's account.
// Deletes the authenticated user's account after confirmation.
export function DELETE(req: Request) {
  return endpoint(req, async () => {
    const { db, user } = await authenticated();

    // Validate the confirmation email.
    const body = z
      .object({
        confirmEmail: z.email(),
      })
      .parse(await req.json());

    if (body.confirmEmail.toLowerCase() !== user.email?.toLowerCase()) {
      throw new HttpError(400, "Confirmation email does not match.");
    }

    // Verify that the user authenticated within the last 10 minutes.
    const { data } = await db.auth.getClaims();

    const recent = data?.claims.amr?.some(
      (m: any) =>
        typeof m === "object" &&
        m.timestamp > Date.now() / 1000 - 600 &&
        m.method !== "token_refresh",
    );

    if (!recent) {
      throw new HttpError(403, "Sign in again before deleting your account.");
    }

    // Revoke all active authentication sessions.
    const { error: signout } = await db.auth.signOut({
      scope: "global",
    });

    if (signout) {
      throw new HttpError(503, "Could not revoke sessions.");
    }

    // Delete the user and cascade associated database records.
    const { error } = await privilegedDb().auth.admin.deleteUser(user.id);

    if (error) {
      throw new HttpError(500, "Account deletion failed.");
    }

    // Return a successful response without content.
    return new Response(null, {
      status: 204,
    });
  });
}
