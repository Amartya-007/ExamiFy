import { authenticated, endpoint } from "@/lib/http";
import { historyOptions, historyPage } from "@/lib/history";
import { decryptFeedbackReport } from "@/lib/security/encrypted-fields";
// Retrieves attempts for the authenticated user.
export function GET(req: Request) {
  return endpoint(req, async () => {
    const { db, user } = await authenticated();
    const options = historyOptions(new URL(req.url).searchParams);
    const query = db
      .from("attempts")
      .select("id,interview_id,created_at,ended_at,feedback(report,report_enc)")
      .eq("owner_id", user.id)
      .eq("mode", "practice")
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(options.limit);
    if (options.after) query.or(options.after);
    const { data, error } = await query;
    if (error) throw error;
    const decrypted = data.map((row) => {
      const fb = Array.isArray(row.feedback) ? row.feedback[0] : row.feedback;
      const report = fb ? decryptFeedbackReport(row.id, user.id, fb.report_enc, fb.report) : null;
      return {
        id: row.id,
        interview_id: row.interview_id,
        created_at: row.created_at,
        ended_at: row.ended_at,
        feedback: report ? { report } : null,
      };
    });
    return options.paged ? historyPage(decrypted, options) : decrypted;
  });
}
