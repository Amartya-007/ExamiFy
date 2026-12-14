import { readJson } from "@/lib/request-body";
import { z } from "zod";
import { authenticated, endpoint } from "@/lib/http";
import { privilegedDb } from "@/lib/db";
const schema = z
  .object({
    liveCaptions: z.boolean().optional(),
    theme: z.enum(["light", "dark", "system"]).optional(),
  })
  .strict()
  .refine((x) => Object.keys(x).length > 0);
// Updates the authenticated user's preferences.
export function PATCH(req: Request) {
  return endpoint(req, async () => {
    const { user } = await authenticated();
    const body = schema.parse(await readJson(req));
    const patch = {
      user_id: user.id,
      ...(body.liveCaptions !== undefined ? { live_captions: body.liveCaptions } : {}),
      ...(body.theme ? { theme: body.theme } : {}),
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
  });
}
