import { readJson } from "@/lib/request-body";
import { z } from "zod";
import { authenticated, endpoint, HttpError } from "@/lib/http";
import { grade } from "@/lib/practice";
import { recoverAttempt } from "@/lib/recover";

// Complete an interview and finalize its feedback.
export function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return endpoint(req, async () => {
    const { db, user } = await authenticated();
    const id = z.uuid().parse((await ctx.params).id);

    // Extract the attempt ID from the request body or query parameters.
    const body = await readJson(req, { optional: true });

    const sessionId = z
      .uuid()
      .safeParse(body.attemptId ?? new URL(req.url).searchParams.get("attemptId"));

    // Reject missing or invalid attempt IDs.
    if (!sessionId.success) {
      throw new HttpError(400, "attemptId is required.", "VALIDATION_ERROR", "attemptId");
    }

    // Retrieve the associated interview attempt.
    const { data: attempt, error } = await db
      .from("attempts")
      .select("id,last_activity_at,ended_at")
      .eq("id", sessionId.data)
      .eq("interview_id", id)
      .maybeSingle();

    if (error) {
      throw error;
    }

    if (!attempt) {
      throw new HttpError(404, "Interview attempt not found.");
    }

    // Recover the attempt if the session has not ended.
    if (!attempt.ended_at) {
      await recoverAttempt(attempt.id, user.id, attempt.last_activity_at);
    }

    // Generate or retrieve interview feedback.
    const result = await grade(attempt.id,req.signal);

    return {
      status: result.status === "ready" ? "completed" : result.status,
      feedbackUrl: `/interview/${id}/feedback/`,
      attemptId: attempt.id,
    };
  });
}
