import { z } from "zod";
import { privilegedDb } from "@/lib/db";
import { endpoint } from "@/lib/http";
import { PACKS, PLANS } from "@/lib/billing/config";
import { requirePermission } from "@/lib/rbac";
import type { AdminOverview } from "@/lib/billing/client";

const query = z.object({
  range: z.coerce
    .number()
    .pipe(z.union([z.literal(7), z.literal(30), z.literal(90)]))
    .default(30),
});

// General usage analytics plus a separate currency-preserving billing summary.
export function GET(req: Request) {
  return endpoint(req, async () => {
    await requirePermission("analytics.view","billing.view");
    const { range } = query.parse(Object.fromEntries(new URL(req.url).searchParams));
    const db = privilegedDb();
    const from = new Date(Date.now() - range * 86_400_000).toISOString();
    const [overviewResult, billingResult] = await Promise.all([
      db.rpc("admin_overview", { p_days: range }),
      db.rpc("admin_billing_summary", { p_from: from }),
    ]);
    const { data, error } = overviewResult;
    if (error) throw error;
    if (billingResult.error) throw billingResult.error;
    const o = data as AdminOverview;
    const billingSummary = billingResult.data as AdminOverview["billingSummary"];
    const mix = new Map(o.planMix.map((m) => [m.plan, Number(m.users)]));
    const { totals } = o;
    const active = await activeByPlan();
    const users = Number(totals.users);
    return {
      ...o,
      billingSummary,
      totals: {
        ...totals,
        mrrINR: Math.round(
          PLANS.reduce(
            (sum, p) =>
              sum +
              (active.get(p.id) ?? 0) * (p.interval === "year" ? p.price.INR / 12 : p.price.INR),
            0,
          ),
        ),
        conversionRate: users ? Number(totals.payingUsers) / users : 0,
      },
      planMix: ["free", ...PLANS.map((p) => p.id)].map((plan) => ({
        plan,
        users: mix.get(plan) ?? 0,
      })),
      topPacks: PACKS.map(
        (pk) =>
          o.topPacks.find((t) => t.productId === pk.id) ?? {
            productId: pk.id,
            purchases: 0,
            revenueINR: 0,
          },
      ),
    } satisfies AdminOverview;
  });
}

async function activeByPlan() {
  const { data, error } = await privilegedDb()
    .from("billing_accounts")
    .select("plan")
    .eq("plan_status", "active")
    .neq("plan", "free");
  if (error) throw error;
  const counts = new Map<string, number>();
  for (const { plan } of data) counts.set(plan, (counts.get(plan) ?? 0) + 1);
  return counts;
}
