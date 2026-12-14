import { readJson } from "@/lib/request-body";
import { z } from "zod";
import { required } from "@/lib/env";
import { authenticated, endpoint, HttpError } from "@/lib/http";
import { privilegedDb } from "@/lib/db";
import {
  balanceOf,
  fromUnix,
  hmac,
  razorpay,
  signatureMatches,
  type RzpPayment,
  type RzpSubscription,
} from "@/lib/billing/server";
import { settlePayment, syncSubscription } from "@/lib/billing/settle";
const input = z.object({
  razorpay_payment_id: z.string().min(1).max(60),
  razorpay_order_id: z.string().min(1).max(60).optional(),
  razorpay_subscription_id: z.string().min(1).max(60).optional(),
  razorpay_signature: z.string().regex(/^[0-9a-f]{64}$/),
});
/**
 * Called after Razorpay Checkout closes. The signature proves the browser really finished this
 * payment; the payment itself is then fetched from Razorpay and must be captured, for the right
 * user and amount, before credits are granted. Anything unconfirmed answers settled: false and the
 * webhook or daily reconciliation completes it. A Razorpay outage is an error, never a guess.
 */
export function POST(req: Request) {
  return endpoint(req, async () => {
    const { user } = await authenticated();
    const body = input.parse(await readJson(req));
    const fail = () => new HttpError(400, "We could not verify this payment.");
    const secret = required("RAZORPAY_KEY_SECRET");
    const signed = body.razorpay_order_id
      ? `${body.razorpay_order_id}|${body.razorpay_payment_id}`
      : body.razorpay_subscription_id
        ? `${body.razorpay_payment_id}|${body.razorpay_subscription_id}`
        : null;
    if (!signed || !signatureMatches(hmac(secret, signed), body.razorpay_signature)) throw fail();
    const payment = await razorpay<RzpPayment>(
      `/payments/${encodeURIComponent(body.razorpay_payment_id)}`,
    );
    if (
      payment.id !== body.razorpay_payment_id ||
      (body.razorpay_order_id && payment.order_id !== body.razorpay_order_id)
    )
      throw fail();
    const result = await settlePayment(payment, {
      ownerId: user.id,
      orderId: body.razorpay_order_id,
      subscriptionId: body.razorpay_subscription_id,
    });
    // A subscription that starts later (after a cancelled plan's paid period) is only card
    // authenticated now: Razorpay takes a small refundable charge with no invoice, and the first
    // real charge is at start_at. Record that state so the user sees it as scheduled. This path
    // never grants credits, so it is checked before the mismatch rule that rejects the charge.
    if ((!result.settled || result.authorization) && body.razorpay_subscription_id) {
      const sub = await razorpay<RzpSubscription>(
        `/subscriptions/${encodeURIComponent(body.razorpay_subscription_id)}`,
      );
      if (sub.id === body.razorpay_subscription_id && sub.status === "authenticated") {
        const { data: mine, error } = await privilegedDb()
          .from("subscriptions")
          .select("id")
          .eq("razorpay_id", sub.id)
          .eq("owner_id", user.id)
          .maybeSingle();
        if (error) throw error;
        if (!mine) throw fail();
        await syncSubscription(sub);
        const startsAt = fromUnix(sub.start_at)?.toISOString() ?? null;
        return { ...(await balanceOf(user.id)), settled: false, startsAt };
      }
    }
    if (!result.settled && /mismatch|not_ours/.test(result.reason)) throw fail();
    return { ...(await balanceOf(user.id)), settled: result.settled, startsAt: null };
  });
}
