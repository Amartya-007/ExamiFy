import { z } from "zod";
import { authenticated, endpoint, HttpError } from "@/lib/http";
import { reportView } from "@/lib/presentation";
import { decryptAttemptTranscript, decryptFeedbackReport } from "@/lib/security/encrypted-fields";

// Retrieve feedback for an interview.
export function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return endpoint(req, async () => {
    const { db, user } = await authenticated();
    const id = z.uuid().parse((await ctx.params).id);

    // Retrieve the interview and latest completed practice attempt.
    const [interviewResult, attemptResult] = await Promise.all([
      db.from("interviews").select("*").eq("id", id).maybeSingle(),

      db
        .from("attempts")
        .select("*,feedback!inner(report,report_enc)")
        .eq("interview_id", id)
        .eq("mode", "practice")
        .not("ended_at", "is", null)
        .order("ended_at", { ascending: false })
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

    // Normalize the feedback relationship.
    const feedback = Array.isArray(attempt?.feedback) ? attempt.feedback[0] : attempt?.feedback;
    const decryptedReport =
      attempt && feedback
        ? decryptFeedbackReport<Parameters<typeof reportView>[2]>(
            attempt.id,
            user.id,
            feedback.report_enc,
            feedback.report,
          )
        : null;

    // Ensure completed feedback is available.
    if (!attempt || !decryptedReport) {
      throw new HttpError(404, "Completed feedback not found.");
    }

    const decryptedAttempt = {
      ...attempt,
      transcript: decryptAttemptTranscript(
        attempt.id,
        user.id,
        attempt.transcript_enc,
        attempt.transcript,
      ),
    };

    return reportView(decryptedAttempt, interview, decryptedReport);
  });
}
