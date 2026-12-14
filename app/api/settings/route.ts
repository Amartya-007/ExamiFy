import { readJson } from "@/lib/request-body";
import { authenticated, endpoint } from "@/lib/http";
import { profileSchema, updateProfile } from "@/lib/settings";
import { z } from "zod";
import { privilegedDb } from "@/lib/db";
// Retrieves the authenticated user's settings.
export function GET(req: Request) {
  return endpoint(req, async () => {
    const { db, user } = await authenticated();
    const [{ data, error }, { data: prefs, error: pe }] = await Promise.all([
      db.from("profiles").select("*").eq("id", user.id).single(),
      db
        .from("user_preferences")
        .select("live_captions,theme")
        .eq("user_id", user.id)
        .maybeSingle(),
    ]);
    if (error) throw error;
    if (pe) throw pe;
    return {
      profile: {
        name: data.name,
        email: user.email,
        avatarUrl: data.photo_url,
        targetRole: data.target_role,
        level: data.level,
        techStack: data.techstack,
      },
      preferences: {
        liveCaptions: prefs?.live_captions ?? true,
        theme: prefs?.theme ?? "system",
      },
    };
  });
}
// Updates the authenticated user's settings.
export function PATCH(req: Request) {
  return endpoint(req, async () => {
    const { user } = await authenticated();
    const body = await readJson(req);
    if ("liveCaptions" in body || "theme" in body) {
      const x = z
        .object({
          liveCaptions: z.boolean().optional(),
          theme: z.enum(["light", "dark", "system"]).optional(),
        })
        .strict()
        .refine((v) => Object.keys(v).length > 0)
        .parse(body);
      const patch = {
        user_id: user.id,
        ...(x.liveCaptions !== undefined ? { live_captions: x.liveCaptions } : {}),
        ...(x.theme ? { theme: x.theme } : {}),
      };
      const { data, error } = await privilegedDb()
        .from("user_preferences")
        .upsert(patch)
        .select("live_captions,theme")
        .single();
      if (error) throw error;
      return {
        preferences: { liveCaptions: data.live_captions, theme: data.theme },
      };
    }
    return updateProfile(user.id, profileSchema.parse(body));
  });
}
