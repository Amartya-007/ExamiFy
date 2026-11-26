import { z } from "zod";
import { authenticated, endpoint, HttpError } from "@/lib/http";
import { privilegedDb } from "@/lib/db";
import { grade } from "@/lib/practice";
import { recoverAttempt } from "@/lib/recover";
// Completes an interview and finalizes its result.
export function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return endpoint(req, async () => {
    const { db, user } = await authenticated();
    const id = z.uuid().parse((await ctx.params).id);
    const body = await req.json().catch(() => ({}));
    const sessionId = z
      .uuid()
      .safeParse(
        body.attemptId ?? new URL(req.url).searchParams.get("attemptId"),
      );
    if (sessionId.success) {
      const { data: a, error } = await db
        .from("attempts")
        .select("id,last_activity_at,ended_at,interview_id")
        .eq("id", sessionId.data)
        .eq("interview_id", id)
        .maybeSingle();
      if (error) throw error;
      if (!a) throw new HttpError(404, "Interview attempt not found.");
      if (!a.ended_at) await recoverAttempt(a.id, user.id, a.last_activity_at);
      const result = await grade(a.id);
      return {
        status: result.status === "ready" ? "completed" : result.status,
        feedbackUrl: `/interview/${id}/feedback/`,
        attemptId: a.id,
      };
    }
    throw new HttpError(
      400,
      "attemptId is required.",
      "VALIDATION_ERROR",
      "attemptId",
    );
  });
}
