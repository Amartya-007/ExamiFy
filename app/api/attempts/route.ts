import { authenticated, endpoint } from "@/lib/http";
// Retrieves attempts for the authenticated user.
export function GET(req: Request) {
  return endpoint(req, async () => {
    const { db } = await authenticated();
    const { data, error } = await db
      .from("attempts")
      .select("id,interview_id,created_at,ended_at,feedback(report)")
      .eq("mode", "practice")
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) throw error;
    return data;
  });
}
