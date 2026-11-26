import { authenticated, endpoint } from "@/lib/http";
import { createVoiceSession } from "@/lib/voice-session";

// Creates configuration for a voice session.
export function POST(req: Request) {
  return endpoint(req, async () => {
    const { user } = await authenticated();
    const session = await createVoiceSession(user.id, "setup", null, []);
    return Response.json(
      {
        sessionId: session.id,
        url: session.url,
        token: session.token,
        transport: "livekit",
      },
      { status: 201, headers: { "Cache-Control": "private, no-store" } },
    );
  });
}
