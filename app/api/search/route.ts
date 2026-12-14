import { z } from "zod";
import { authenticated, endpoint } from "@/lib/http";
import { decryptFeedbackReport } from "@/lib/security/encrypted-fields";

// Search the signed-in user's interviews.
export function GET(req: Request) {
  return endpoint(req, async () => {
    const { db, user } = await authenticated();

    // Validate the search query.
    const q = z
      .string()
      .trim()
      .max(80)
      .parse(new URL(req.url).searchParams.get("q") || "");

    // Require at least two characters to perform a search.
    if (q.length < 2) {
      return { interviews: [] };
    }

    // Search interviews by role using a case-insensitive match.
    const { data, error } = await db
      .from("interviews")
      .select("id,role,type")
      .eq("owner_id", user.id)
      .ilike("role", `%${q.replace(/[%,()_*]/g, " ")}%`)
      .limit(20);

    if (error) {
      throw error;
    }

    const ids = (data || []).map((x) => x.id);

    // Retrieve practice attempts and their associated feedback.
    const { data: attempts, error: attemptsError } = ids.length
      ? await db
          .from("attempts")
          .select("id,interview_id,feedback(report,report_enc)")
          .in("interview_id", ids)
          .eq("owner_id", user.id)
          .eq("mode", "practice")
          .order("created_at", { ascending: false })
      : { data: [], error: null };
    if (attemptsError) throw attemptsError;

    // Map search results to the frontend response format.
    return {
      interviews: (data || []).map((i) => {
        const attempt = attempts?.find((a) => a.interview_id === i.id);
        const feedback = Array.isArray(attempt?.feedback) ? attempt.feedback[0] : attempt?.feedback;
        const report =
          attempt && feedback
            ? decryptFeedbackReport<{ totalScore?: number }>(
                attempt.id,
                user.id,
                feedback.report_enc,
                feedback.report,
              )
            : null;
        const score = report?.totalScore ?? null;
        return {
          id: i.id,
          title: i.role,
          focus: i.type,
          score,
          route: `/interview/${i.id}/${score === null ? "" : "feedback/"}`,
        };
      }),
    };
  });
}
