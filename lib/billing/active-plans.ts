import { privilegedDb } from "../db";
import { PLANS } from "./config";

// Fixed catalog size, independent of subscriber count and the Data API row cap.
export async function activeByPlan() {
  const db = privilegedDb();
  const counts = await Promise.all(
    PLANS.map(async ({ id }) => {
      const { count, error } = await db
        .from("billing_accounts")
        .select("plan", { head: true, count: "exact" })
        .eq("plan_status", "active")
        .eq("plan", id);
      if (error) throw error;
      if (count === null) throw new Error("Subscriber count unavailable");
      return [id, count] as const;
    }),
  );
  return new Map(counts);
}
