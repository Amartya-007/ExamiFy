import { privilegedDb } from "@/lib/db";
import { authenticated, endpoint, HttpError } from "@/lib/http";

type Session = { id: string; device: string; last_active_at: string };

export function GET(req: Request) {
  return endpoint(req, async () => {
    const { db, user } = await authenticated();
    const { data: claims, error: claimsError } = await db.auth.getClaims();
    const sessionId = claims?.claims.session_id;
    if (claimsError || typeof sessionId !== "string")
      throw new HttpError(401, "Sign in to continue.");

    const { data, error } = await privilegedDb().rpc("examify_sessions", {
      p_owner: user.id,
    });
    if (error) throw error;
    return {
      sessions: (data as Session[]).map((session) => ({
        id: session.id,
        device: session.device,
        lastActiveAt: session.last_active_at,
        current: session.id === sessionId,
      })),
    };
  });
}
