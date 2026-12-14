import { readJson } from "@/lib/request-body";
import { z } from "zod";
import { privilegedDb } from "@/lib/db";
import { authenticated, endpoint, HttpError } from "@/lib/http";
import { accountOf, balanceOf, razorpay } from "@/lib/billing/server";
const input = z.object({ id: z.uuid().optional() });
// Cancels one of the user's subscriptions (default: the current one). An active subscription runs
// to the end of the period already paid for; one that never charged successfully ends now.
export function POST(req: Request) {
  return endpoint(req, async () => {
    const { user, account } = await authenticated("cancel-subscription");
    const { id } = input.parse(await readJson(req, { optional: true }));
    const current = id ? null : (await accountOf(user.id)).razorpay_subscription_id;
    const db = privilegedDb();
    const query = db
      .from("subscriptions")
      .select("razorpay_id, status, cancel_scheduled")
      .eq("owner_id", user.id);
    const { data: sub, error } = await (
      id ? query.eq("id", id) : query.eq("razorpay_id", current ?? "")
    ).maybeSingle();
    if (error) throw error;
    if (!sub?.razorpay_id) throw new HttpError(404, "You have no active subscription.");
    const over = ["cancelled", "completed", "expired"].includes(sub.status);
    if (!over && !sub.cancel_scheduled) {
      const atCycleEnd = sub.status === "active";
      await razorpay(`/subscriptions/${encodeURIComponent(sub.razorpay_id)}/cancel`, {
        method: "POST",
        body: { cancel_at_cycle_end: atCycleEnd },
      });
      const { error: saveError } = await db.rpc("schedule_subscription_cancel", {
        p_razorpay_id: sub.razorpay_id,
        p_owner: user.id,
        p_immediate: !atCycleEnd,
      });
      if (saveError) throw saveError;
    }
    return account.status === "suspended" ? { ok: true } : balanceOf(user.id);
  });
}
