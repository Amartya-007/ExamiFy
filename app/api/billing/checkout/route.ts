import { allowsCheckout } from "@/lib/operations";
import { readJson } from "@/lib/request-body";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { authenticated, endpoint, HttpError } from "@/lib/http";
import {
  accountOf,
  productOf,
  razorpay,
  razorpayPlanId,
  toMinor,
  totalCount,
  type RzpSubscription,
  type RzpPlan,
} from "@/lib/billing/server";
import { confirmSubscriptionStopped } from "@/lib/billing/account-deletion";
import { syncSubscription } from "@/lib/billing/settle";
import { privilegedDb } from "@/lib/db";
import { required } from "@/lib/env";
const input = z.object({
  kind: z.enum(["pack", "plan"]),
  productId: z.string().min(1).max(40),
  currency: z.enum(["INR", "USD"]),
  amount: z.number().int().positive().optional(),
});
type Slot =
  | { state: "new"; id: string }
  | { state: "reuse" | "replace"; razorpay_id: string }
  | { state: "busy" | "active" | "deleting" | "suspended" };
// Creates the Razorpay order (pack) or subscription (plan). Prices come from lib/billing/config.ts.
export function POST(req: Request) {
  return endpoint(req, async () => {
    const { user } = await authenticated();
    if (!allowsCheckout(user.id)) throw new HttpError(503, "New purchases are temporarily paused.");
    const { kind, productId, currency, amount: quotedAmount } = input.parse(await readJson(req));
    const product = productOf(kind, productId);
    const amount = toMinor(product.price[currency]);
    if (currency === "INR" && amount < 100) throw new HttpError(400, "Minimum payment is ₹1.");
    if (quotedAmount !== undefined && quotedAmount !== amount)
      throw new HttpError(400, "The amount does not match the product price.");
    const account = await accountOf(user.id);
    if (account.status !== "active") throw new HttpError(403, "This account is suspended.");
    const keyId = required("RAZORPAY_KEY_ID");
    if (
      process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID &&
      process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID !== keyId
    )
      throw new HttpError(500, "Checkout key configuration is inconsistent.");
    const notes = { uid: user.id, productId: product.id, kind };
    const { data: profile } = await privilegedDb()
      .from("profiles")
      .select("name")
      .eq("id", user.id)
      .maybeSingle();
    const prefill = {
      name: profile?.name ?? undefined,
      email: user.email ?? undefined,
    };
    if (kind === "pack") {
      required("RAZORPAY_KEY_SECRET");
      const token = randomUUID();
      const db = privilegedDb();
      const claim = { p_owner: user.id, p_token: token };
      const reserved = await db.rpc("claim_pack_checkout", {
        ...claim,
        p_product: product.id,
        p_currency: currency,
        p_amount: amount,
        p_credits: product.credits,
      });
      if (reserved.error) throw reserved.error;
      if (reserved.data !== true)
        throw new HttpError(409, "Checkout is unavailable for this account.");
      // Use the same bounded, no-redirect transport as subscriptions. Never retry a create.
      const order = await razorpay<{ id: string }>("/orders", {
        method: "POST",
        body: { amount, currency, receipt: token, notes: { ...notes, checkoutId: token } },
      })
        .then((result) => {
          if (!result?.id) throw new HttpError(503, "Could not verify the payment order.");
          return result;
        })
        .catch(async (error: unknown) => {
          // No order ID reached the browser. The one-time order cannot renew.
          const cleanup = await db.rpc("finish_pack_checkout", { ...claim, p_order_id: null });
          if (cleanup.error) throw cleanup.error;
          throw error;
        });
      const finished = await db.rpc("finish_pack_checkout", { ...claim, p_order_id: order.id });
      if (finished.error) throw finished.error;
      if (finished.data !== true)
        throw new HttpError(409, "Checkout is unavailable for this account.");
      return {
        keyId,
        orderId: order.id,
        order_id: order.id,
        amount,
        currency,
        name: "Examify",
        description: `${product.name} pack`,
        prefill,
      };
    }
    const subscriptionId = await subscriptionFor(
      user.id,
      product,
      currency,
      account.plan_status === "cancelled" ? account.plan_renews_at : null,
      notes,
    );
    return {
      keyId,
      subscriptionId,
      amount,
      currency,
      name: "Examify",
      description: `${product.name} subscription`,
      prefill,
    };
  });
}
/**
 * Returns the Razorpay subscription to pay for. One open subscription per user is enforced in the
 * database (claim_subscription_slot), so double clicks and parallel requests cannot create two.
 * An unpaid one for the same plan is reused; an unpaid one for another plan is cancelled first.
 */
async function subscriptionFor(
  userId: string,
  product: ReturnType<typeof productOf>,
  currency: "INR" | "USD",
  paidUntil: string | null,
  notes: Record<string, string>,
) {
  const db = privilegedDb();
  const claim = async (replace?: string) => {
    const { data, error } = await db.rpc("claim_subscription_slot", {
      p_owner: userId,
      p_product: product.id,
      p_currency: currency,
      p_replace: replace ?? null,
    });
    if (error) throw error;
    return data as Slot;
  };
  const planId = razorpayPlanId(product.planEnv, currency); // fail before reserving anything
  const configuredPlan = await razorpay<RzpPlan>(`/plans/${encodeURIComponent(planId)}`);
  const expectedPeriod = product.interval === "year" ? "yearly" : "monthly";
  if (
    configuredPlan.id !== planId ||
    configuredPlan.item.amount !== toMinor(product.price[currency]) ||
    configuredPlan.item.currency !== currency ||
    configuredPlan.period !== expectedPeriod ||
    configuredPlan.interval !== 1 ||
    configuredPlan.item.active === false
  )
    throw new HttpError(
      503,
      "The subscription price is temporarily unavailable. Please contact support.",
    );
  let slot = await claim();
  if (slot.state === "replace") {
    await confirmSubscriptionStopped(slot.razorpay_id, { unpaidOnly: true });
    slot = await claim(slot.razorpay_id);
  }
  if (slot.state === "deleting" || slot.state === "suspended")
    throw new HttpError(409, "Checkout is unavailable for this account.");
  if (slot.state === "active")
    throw new HttpError(409, "You already have an active plan. Cancel it first.");
  if (slot.state === "reuse") {
    const existing = await razorpay<RzpSubscription>(
      `/subscriptions/${encodeURIComponent(slot.razorpay_id)}`,
    );
    if (existing.id !== slot.razorpay_id || existing.plan_id !== planId)
      throw new HttpError(409, "This subscription has changed. Refresh your billing settings.");
    if (existing.status === "created") return existing.id;
    await syncSubscription(existing); // it moved on (paid in another tab): do not offer it again
    throw new HttpError(409, "This subscription was already paid for. Refresh to see your plan.");
  }
  if (slot.state !== "new")
    throw new HttpError(409, "A checkout is already in progress. Try again in a moment.");
  // After a scheduled cancellation the current period is already paid for: start billing when it ends.
  const startAt = paidUntil ? Math.floor(Date.parse(paidUntil) / 1000) : 0;
  const token = slot.id;
  const created = await razorpay<RzpSubscription>("/subscriptions", {
    method: "POST",
    body: {
      plan_id: planId,
      total_count: totalCount(product.interval),
      customer_notify: 1,
      notes: { ...notes, checkoutId: token },
      ...(startAt > Date.now() / 1000 + 600 ? { start_at: startAt } : {}),
    },
  }).catch(async (cause: unknown) => {
    if (cause instanceof HttpError && (cause.status === 400 || cause.status === 500))
      await db
        .from("subscriptions")
        .delete()
        .eq("id", token)
        .eq("status", "creating")
        .is("razorpay_id", null);
    // Timeouts and transient provider errors may have created a subscription.
    // Reconciliation looks for the checkoutId on the provider subscription.
    throw cause;
  });
  if (!created?.id || created.plan_id !== planId)
    throw new HttpError(503, "Could not confirm subscription creation.");
  const finished = await db.rpc("finish_subscription_slot", {
    p_owner: userId,
    p_token: token,
    p_razorpay_id: created.id,
  });
  if (finished.error) throw finished.error;
  if (finished.data !== true) throw new HttpError(409, "Checkout is unavailable for this account.");
  return created.id;
}
