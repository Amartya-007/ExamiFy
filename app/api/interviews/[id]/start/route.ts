import { authenticated, endpoint, HttpError } from "@/lib/http";
import { createVoiceSession } from "@/lib/voice-session";
import { z } from "zod";
// Starts an interview session.
export function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return endpoint(req, async () => {
    const { db, user } = await authenticated();
    const id = z.uuid().parse((await ctx.params).id);
    const { data, error } = await db
      .from("interviews")
      .select("id,questions")
      .eq("id", id)
      .maybeSingle();
    if (error) throw error;
    if (!data) throw new HttpError(404, "Interview not found.");
    const session = await createVoiceSession(
      user.id,
      "practice",
      id,
      data.questions,
    );
    return {
      session,
      startedAt: new Date().toISOString(),
      questionCount: data.questions.length,
    };
  });
}
