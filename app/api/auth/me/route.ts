import { authenticated, endpoint } from "@/lib/http";
// Returns the authenticated user's current identity.
export function GET(req: Request) {
  return endpoint(req, async () => {
    const { db, user } = await authenticated();
    const [{ data: p, error }, { data: pref, error: prefError }] =
      await Promise.all([
        db.from("profiles").select("*").eq("id", user.id).single(),
        db
          .from("user_preferences")
          .select("*")
          .eq("user_id", user.id)
          .maybeSingle(),
      ]);
    if (error) throw error;
    if (prefError) throw prefError;
    return {
      user: {
        id: user.id,
        name: p.name,
        email: user.email,
        avatarUrl: p.photo_url,
        targetRole: p.target_role,
        level: p.level,
        techStack: p.techstack,
      },
      preferences: {
        liveCaptions: pref?.live_captions ?? true,
        theme: pref?.theme ?? "system",
      },
    };
  });
}
