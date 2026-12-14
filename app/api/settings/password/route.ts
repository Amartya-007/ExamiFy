import { readJson } from "@/lib/request-body";
import { z } from "zod";
import { authenticated, endpoint, HttpError } from "@/lib/http";
// Updates the authenticated user's password.
export function PATCH(req: Request) {
  return endpoint(req, async () => {
    const { db } = await authenticated();
    const x = z
      .object({
        currentPassword: z.string().min(1).max(128),
        newPassword: z.string().min(8).max(128),
      })
      .parse(await readJson(req));
    const { error } = await db.auth.updateUser({
      password: x.newPassword,
      current_password: x.currentPassword,
    });
    if (error) throw new HttpError(400, "Password update failed. Check your current password.");
    return { updated: true };
  });
}
