import { HttpError } from "../http";
import { privilegedDb } from "../db";
import { razorpay, type RzpPayment, type RzpRefund } from "./server";
import { isUnrelatedPayment, settlePayment } from "./settle";
/**
 * Records a Razorpay refund (created, processed or failed) against its payment. Safe to repeat and
 * to receive out of order: a processed refund is never downgraded, and a refund that arrives before
 * its payment is recorded settles the payment first. The credit rule lives in apply_refund.
 */
export async function applyRefund(refund: RzpRefund): Promise<"recorded" | "refunded" | "ignored"> {
  const status =
    refund.status === "processed" || refund.status === "failed" ? refund.status : "pending";
  const run = async () => {
    const { data, error } = await privilegedDb().rpc("apply_refund", {
      p_refund: {
        id: refund.id,
        payment_id: refund.payment_id,
        amount: refund.amount,
        status,
        failure_reason: status === "failed" ? "Razorpay reported that this refund failed." : null,
        razorpay_created_at: refund.created_at
          ? new Date(refund.created_at * 1000).toISOString()
          : null,
      },
    });
    if (error) throw error;
    return data as
      "unknown_payment" | "uncaptured_payment" | "refund_mismatch" | "recorded" | "refunded";
  };
  let result = await run();
  if (result === "unknown_payment" || result === "uncaptured_payment") {
    const payment = await razorpay<RzpPayment>(
      `/payments/${encodeURIComponent(refund.payment_id)}`,
    );
    if (payment.id !== refund.payment_id)
      throw new HttpError(503, "Could not confirm the refunded payment.");
    if (payment.status !== "captured" && payment.status !== "refunded")
      throw new HttpError(503, "The refunded payment is not yet confirmed.");
    const settlement = await settlePayment(payment, { recordRefunded: true });
    if (!settlement.settled) {
      if (isUnrelatedPayment(settlement.reason)) return "ignored";
      throw new HttpError(400, "The refunded payment does not match the purchase.");
    }
    result = await run();
  }
  if (result === "refund_mismatch")
    throw new HttpError(400, "The refund conflicts with the recorded payment.");
  if (result !== "recorded" && result !== "refunded")
    throw new HttpError(503, "The refund could not yet be recorded.");
  return result;
}
