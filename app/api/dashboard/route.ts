import { authenticated, endpoint, HttpError } from "@/lib/http";
import { dashboard } from "@/lib/dashboard";
// Returns dashboard data for the authenticated user.
export function GET(req: Request) {
  return endpoint(req, async () => {
    const { db, user } = await authenticated();
    const { data, error } = await db
      .from("profiles")
      .select("*")
      .eq("id", user.id)
      .single();
    if (error) throw error;
    if (!data) throw new HttpError(404, "Profile not found.");
    return dashboard(user.id, data);
  });
}
