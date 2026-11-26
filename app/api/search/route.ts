import { z } from "zod";
import { authenticated, endpoint } from "@/lib/http";

// Search interviews belonging to the authenticated user.
// Searches available interview content.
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

    // Extract matching interview IDs.
    const ids = (data || []).map((x) => x.id);

    // Retrieve practice attempts and their associated feedback.
    const { data: attempts, error: attemptsError } = ids.length
      ? await db
          .from("attempts")
          .select("interview_id,feedback(report)")
          .in("interview_id", ids)
          .eq("owner_id", user.id)
          .eq("mode", "practice")
          .order("created_at", { ascending: false })
      : { data: [] as any[] };
    if (attemptsError) throw attemptsError;

    // Map search results to the frontend response format.
    return {
      interviews: (data || []).map((i) => {
        const attempt = attempts?.find((a) => a.interview_id === i.id);
        const feedback = Array.isArray(attempt?.feedback)
          ? attempt.feedback[0]
          : attempt?.feedback;
        const score =
          (feedback?.report as { totalScore?: number } | undefined)
            ?.totalScore ?? null;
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
