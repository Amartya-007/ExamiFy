import { z } from "zod";
import { authenticated, endpoint, HttpError } from "@/lib/http";
import { decryptFeedbackReport } from "@/lib/security/encrypted-fields";

// Retrieve an interview and its latest practice status.
export function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return endpoint(req, async () => {
    const { db, user } = await authenticated();
    const id = z.uuid().parse((await ctx.params).id);

    // Retrieve interview details and the latest practice attempt.
    const [interviewResult, attemptResult] = await Promise.all([
      db
        .from("interviews")
        .select("id,role,level,type,techstack,questions,created_at")
        .eq("id", id)
        .maybeSingle(),

      db
        .from("attempts")
        .select("id,ended_at,feedback(report,report_enc)")
        .eq("interview_id", id)
        .eq("mode", "practice")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

    const { data: interview, error: interviewError } = interviewResult;
    const { data: attempt, error: attemptError } = attemptResult;

    // Validate interview availability.
    if (interviewError) {
      throw interviewError;
    }

    if (!interview) {
      throw new HttpError(404, "Interview not found.");
    }

    if (attemptError) {
      throw attemptError;
    }

    // Normalize feedback and extract the overall score.
    const feedback = Array.isArray(attempt?.feedback) ? attempt.feedback[0] : attempt?.feedback;

    const report =
      attempt && feedback
        ? (decryptFeedbackReport<{ totalScore?: number }>(
            attempt.id,
            user.id,
            feedback.report_enc,
            feedback.report,
          ) ?? undefined)
        : undefined;

    // Calculate interview duration.
    const questionCount = interview.questions.length;
    const estimatedMinutes = Math.ceil(questionCount * 2.6);

    const status = attempt?.ended_at ? "completed" : attempt ? "in_progress" : "not_started";

    return {
      id: interview.id,
      role: interview.role,
      level: interview.level,
      focus: interview.type,
      questionCount,
      estimatedMinutes,
      techStack: interview.techstack,
      questions: interview.questions,
      status,
      score: report?.totalScore ?? null,
      createdAt: interview.created_at,
    };
  });
}
