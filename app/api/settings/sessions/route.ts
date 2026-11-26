import { authenticated, endpoint, HttpError } from "@/lib/http";
// Lists active sessions for the authenticated user.
export function GET(req: Request) {
  return endpoint(req, async () => {
    const { db, user } = await authenticated();
    const { data, error } = await db.auth.getClaims();
    const sessionId = data?.claims.session_id;
    if (error || typeof sessionId !== "string")
      throw new HttpError(401, "Sign in to continue.");
    return {
      sessions: [
        {
          id: sessionId,
          device:
            req.headers.get("user-agent")?.slice(0, 160) ?? "This browser",
          lastActiveAt: new Date().toISOString(),
          current: true,
        },
      ],
      note: "Supabase Auth does not expose a supported per-device session list through this server client. This lists the current session only.",
    };
  });
}
