import { readJson } from "@/lib/request-body";
import { z } from "zod";
import { avatarSchema } from "@/lib/settings";
import { authenticated, endpoint } from "@/lib/http";
import { deleteOwnAccount } from "@/lib/billing/account-deletion";

const fields = z
  .object({
    name: z.string().trim().min(2).max(80),
    target_role: z.string().trim().max(80),
    level: z.enum(["Student", "Junior", "Mid", "Senior"]),
    techstack: z.array(z.string().trim().max(64)).max(8),
    photo_url: avatarSchema,
    onboarded: z.boolean(),
  })
  .partial()
  .strict();

// Retrieves the authenticated user's profile.
export function GET(req: Request) {
  return endpoint(req, async () => {
    const { db, user } = await authenticated();
    const { data, error } = await db.from("profiles").select("*").eq("id", user.id).single();
    if (error) throw error;
    return { ...data, email: user.email };
  });
}
// Updates fields on the authenticated user's profile.
export function PATCH(req: Request) {
  return endpoint(req, async () => {
    const { db, user } = await authenticated();
    const patch = fields.parse(await readJson(req));
    const { data, error } = await db
      .from("profiles")
      .update(patch)
      .eq("id", user.id)
      .select()
      .single();
    if (error) throw error;
    return data;
  });
}
// Deletes the authenticated user's profile.
export function DELETE(req: Request) {
  return endpoint(req, async () => {
    z.object({ confirmation: z.literal("DELETE") }).parse(await readJson(req));
    await deleteOwnAccount();
    return { ok: true };
  });
}
