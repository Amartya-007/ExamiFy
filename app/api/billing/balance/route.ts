import { privilegedDb } from "@/lib/db";
import { authenticated, endpoint } from "@/lib/http";
import { balanceOf } from "@/lib/billing/server";

// Current credits and plan. Also stamps "last active" (at most hourly) for the admin dashboard.
export function GET(req: Request) {
  return endpoint(req, async () => {
    const { user } = await authenticated();
    await privilegedDb()
      .from("billing_accounts")
      .update({ last_active_at: new Date().toISOString() })
      .eq("owner_id", user.id)
      .lt("last_active_at", new Date(Date.now() - 3600_000).toISOString());
    return balanceOf(user.id);
  });
}
