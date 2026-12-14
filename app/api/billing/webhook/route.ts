import { createHash, createHmac, randomUUID } from "node:crypto";
import { z } from "zod";
import { readWebhookBody } from "@/lib/billing/webhook-body";
import { privilegedDb } from "@/lib/db";
import { required } from "@/lib/env";
import { endpoint, HttpError } from "@/lib/http";
import {
  signatureMatches,
  type RzpPayment,
  type RzpRefund,
  type RzpSubscription,
} from "@/lib/billing/server";
import { isUnrelatedPayment, recordFailedPayment, settlePayment, syncSubscription } from "@/lib/billing/settle";
import { applyRefund } from "@/lib/billing/refunds";
const id = z.string().min(1).max(80);
const timestamp = z.number().int().nonnegative().max(253402300799);
const envelope = z.object({
  event: z.string().min(1).max(100),
  created_at: timestamp.optional(),
  payload: z.object({
    payment: z.unknown().optional(),
    subscription: z.unknown().optional(),
    refund: z.unknown().optional(),
  }),
});
const notes = z
  .union([
    z.object({
      uid: z.string().optional(),
      productId: z.string().optional(),
      kind: z.string().optional(),
      checkoutId: z.uuid().optional(),
    }),
    z.tuple([]),
  ])
  .optional();
const paymentEntity = z.object({
  entity: z.object({
    id,
    status: z.string().min(1).max(40),
    amount: z.number().int().nonnegative(),
    currency: z.enum(["INR", "USD"]),
    order_id: id.nullish(),
    invoice_id: id.nullish(),
    subscription_id: id.nullish(),
    method: z
      .string()
      .max(40)
      .nullish()
      .transform((value) => value ?? undefined),
    created_at: timestamp.optional(),
    notes,
    error_description: z.string().max(2000).nullish(),
  }),
});
const subscriptionEntity = z.object({
  entity: z.object({
    id,
    plan_id: id,
    status: z.string().min(1).max(40),
    current_end: timestamp.nullish(),
    notes,
  }),
});
const refundEntity = z.object({
  entity: z.object({
    id,
    payment_id: id,
    amount: z.number().int().positive(),
    status: z.string().min(1).max(40),
    created_at: timestamp.optional(),
  }),
});
type Event = {
  event: string;
  created_at?: number;
  payment?: RzpPayment;
  subscription?: RzpSubscription;
  refund?: RzpRefund;
};

function parseEvent(raw: Buffer): Event {
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  } catch {
    throw new HttpError(400, "Invalid webhook payload.");
  }
  const { event, created_at, payload } = envelope.parse(json);
  const hasPayment =
    event === "payment.captured" || event === "payment.failed" || event === "subscription.charged";
  return {
    event,
    created_at,
    payment: hasPayment ? paymentEntity.parse(payload.payment).entity : undefined,
    subscription: event.startsWith("subscription.")
      ? subscriptionEntity.parse(payload.subscription).entity
      : undefined,
    refund: event.startsWith("refund.") ? refundEntity.parse(payload.refund).entity : undefined,
  };
}
// Razorpay calls this server-to-server. Events that are valid but not ours (or not used) answer 2xx.
// A temporary failure (database or Razorpay outage) answers 5xx so Razorpay retries; a payment the
// provider no longer knows about is acknowledged, since a retry cannot change that.
export function POST(req: Request) {
  return endpoint(req, async () => {
    const signature = req.headers.get("x-razorpay-signature");
    if (!signature || !/^[a-f0-9]{64}$/.test(signature)) {
      throw new HttpError(400, "Invalid signature.");
    }
    const raw = await readWebhookBody(req);
    const expected = createHmac("sha256", required("RAZORPAY_WEBHOOK_SECRET"))
      .update(raw)
      .digest("hex");
    if (!signatureMatches(expected, signature)) {
      throw new HttpError(400, "Invalid signature.");
    }
    const event = parseEvent(raw);
    if (!event.payment && !event.subscription && !event.refund) return { ok: true };
    const db = privilegedDb();
    const header = req.headers.get("x-razorpay-event-id");
    if (header !== null && !/^[A-Za-z0-9_-]{1,120}$/.test(header))
      throw new HttpError(400, "Invalid webhook event identifier.");
    const eventId = header ?? "sha256:" + createHash("sha256").update(raw).digest("hex");
    const token = randomUUID();
    const { data, error } = await db.rpc("claim_billing_event", {
      p_id: eventId, p_event: event.event, p_token: token,
    });
    if (error) throw error;
    if (data === "duplicate") return { ok: true, duplicate: true };
    if (data === "conflict") throw new HttpError(400, "Conflicting webhook event.");
    if (data !== "claimed") throw new HttpError(503, "Webhook processing in progress.");

    // A failed event is replayable by signed redelivery. Never acknowledge a stale lease.
    const finish = async (failure: "provider_rejected" | "retryable" | null) => {
      const result = await db.from("webhook_events")
        .update({
          lease_token: null, locked_until: "-infinity", error: failure,
          ...(failure ? {} : { processed_at: new Date().toISOString() }),
        })
        .eq("id", eventId).eq("lease_token", token)
        .select("id").single();
      if (result.error || !result.data)
        throw new HttpError(503, "Webhook completion could not be confirmed.");
    };
    try {
      await handle(event);
    } catch (e) {
      const permanent = e instanceof HttpError && e.status === 400;
      await finish(permanent ? "provider_rejected" : "retryable");
      if (!permanent) throw e;
      console.error("Webhook event requires billing review.");
      return { ok: true };
    }
    await finish(null);
    return { ok: true };
  });
}
async function handle({ event, payment, subscription: sub, refund, created_at }: Event) {
  const at = created_at ? new Date(created_at * 1000) : new Date();
  if ((event === "payment.captured" || event === "subscription.charged") && payment) {
    const result = await settlePayment(payment, { providerSubscriptionId: sub?.id });
    if (!result.settled) {
      if (isUnrelatedPayment(result.reason)) return;
      // A signed event can still disagree with the purchase. Leave it open for review.
      throw new HttpError(400, "Payment could not be matched to the purchase.");
    }
    if (sub) await syncSubscription(sub, at);
  } else if (event === "payment.failed" && payment) {
    await recordFailedPayment(payment);
  } else if (event.startsWith("subscription.") && sub) {
    await syncSubscription(sub, at);
  } else if (event.startsWith("refund.") && refund) {
    await applyRefund(refund);
  }
}
