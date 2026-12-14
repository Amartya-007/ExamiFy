import { privilegedDb } from "../db";
import { applyRefund } from "./refunds";
import {
  fromUnix,
  notesOf,
  razorpay,
  withinRazorpayDeadline,
  type RzpList,
  type RzpPayment,
  type RzpRefund,
  type RzpSubscription,
} from "./server";
import { isUnrelatedPayment, recordFailedPayment, settlePayment, syncSubscription } from "./settle";
export type ReconcileProgress = {
  from: number;
  to: number;
  payments: number | null;
  refunds: number | null;
};

export type ReconcileSummary = {
  paymentsSeen: number;
  paymentsSettled: number;
  creditsGranted: number;
  creditsRepaired: number;
  paymentsUnmatched: number;
  refundsSeen: number;
  subscriptionsSynced: number;
  abandonedCancelled: number;
  cancelAnomalies: number;
  errors: string[];
  partial: boolean;
  resume?: ReconcileProgress;
};
const PAGE = 100;
const DAY = 86_400_000;
/**
 * Recovers what missed webhooks left behind: captured payments (packs and renewals) that were never
 * credited, refunds, and subscription states. Every write goes through the same idempotent paths the
 * webhook uses, so running it twice, or alongside a late webhook, cannot credit a payment twice.
 * Splits the budget across phases and records unfinished provider pages.
 */
export async function reconcile(
  days: number,
  budgetMs = 50_000,
  resume?: ReconcileProgress,
): Promise<ReconcileSummary> {
  const db = privilegedDb();
  const deadline = Date.now() + budgetMs;
  const s: ReconcileSummary = {
    paymentsSeen: 0,
    paymentsSettled: 0,
    creditsGranted: 0,
    creditsRepaired: 0,
    paymentsUnmatched: 0,
    refundsSeen: 0,
    subscriptionsSynced: 0,
    abandonedCancelled: 0,
    cancelAnomalies: 0,
    errors: [],
    partial: false,
  };
  let phaseDeadline = deadline;
  let phasesRemaining = 3;
  const time = () => {
    if (Date.now() < phaseDeadline) return true;
    s.partial = true;
    return false;
  };
  const fail = (what: string, e: unknown) => {
    // Only fixed phase labels reach the persisted summary or the admin response.
    const label = `${what}: ${e instanceof Error ? "request failed" : "failed"}`;
    if (s.errors.includes(label)) return;
    s.errors.push(label);
    console.error("Reconcile step failed", what);
  };
  const now = Math.floor(Date.now() / 1000);
  const progress = resume
    ? { ...resume }
    : {
        from: now - days * 86_400,
        to: now,
        payments: 0,
        refunds: 0,
      };
  const { from, to } = progress;
  const { error: cleanupError } = await db
    .from("webhook_events")
    .delete()
    .not("processed_at", "is", null)
    .is("error", null)
    .lt("received_at", new Date(Date.now() - 90 * DAY).toISOString());
  if (cleanupError) fail("event cleanup", cleanupError);
  // A failing phase is logged and the others still run.
  const phase = async (name: string, run: () => Promise<void>) => {
    const now = Date.now();
    phaseDeadline = now + Math.max(0, Math.floor((deadline - now) / phasesRemaining--));
    if (!time()) return;
    try {
      await withinRazorpayDeadline(phaseDeadline, run);
    } catch (e) {
      fail(name, e);
    } finally {
      time();
    }
  };
  // 1. Recheck captured and fully refunded payments. A time slice can end mid-page.
  await phase("payments", async () => {
    while (progress.payments !== null && time()) {
      const { items } = await razorpay<RzpList<RzpPayment>>(
        `/payments?from=${from}&to=${to}&count=${PAGE}&skip=${progress.payments}`,
      );
      const paymentIds = items
        .filter((p) => p.status === "captured" || p.status === "refunded")
        .map((p) => p.id);
      const known = new Map<string, string>();
      if (paymentIds.length) {
        const { data, error } = await db
          .from("payments")
          .select("id, status")
          .in("id", paymentIds)
          .in("status", ["captured", "refunded"]);
        if (error) throw error;
        for (const row of data ?? []) known.set(row.id, row.status);
      }
      for (const payment of items) {
        if (!time()) return;
        if (payment.status === "failed") {
          try {
            await recordFailedPayment(payment);
          } catch (error) {
            if (!time()) return;
            fail("failed payment", error);
          }
        } else if (payment.status === "captured" || payment.status === "refunded") {
          s.paymentsSeen++;
          const previous = known.get(payment.id);
          if (previous !== "refunded") {
            try {
              const result = await settlePayment(payment, { recordRefunded: true });
              if (result.settled) {
                if (!previous) s.paymentsSettled++;
                if (result.credited) {
                  s.creditsGranted++;
                  if (previous === "captured") s.creditsRepaired++;
                }
              } else if (!isUnrelatedPayment(result.reason)) {
                s.paymentsUnmatched++;
                if (result.reason === "account_deleted")
                  fail("unmatched legacy deleted-account payment", null);
                else fail("payment mismatch", null);
              }
            } catch (error) {
              if (!time()) return;
              s.paymentsUnmatched++;
              fail("payment settlement", error);
            }
          }
        }
        progress.payments++;
      }
      if (items.length < PAGE) progress.payments = null;
    }
  });
  // 2. Refunds.
  await phase("refunds", async () => {
    while (progress.refunds !== null && time()) {
      const { items } = await razorpay<RzpList<RzpRefund>>(
        `/refunds?from=${from}&to=${to}&count=${PAGE}&skip=${progress.refunds}`,
      );
      for (const refund of items) {
        if (!time()) return;
        s.refundsSeen++;
        try {
          await applyRefund(refund);
        } catch (error) {
          if (!time()) return;
          fail("refund", error);
        }
        progress.refunds++;
      }
      if (items.length < PAGE) progress.refunds = null;
    }
  });
  // 3. Subscription states, least recently checked first. Unpaid checkouts older than a day are cancelled.
  await phase("subscriptions", async () => {
    // Never age out unknown provider writes. A timeout can leave an active subscription.
    // Match the server-generated token and owner before attaching the recovered provider id.
    const pending = await db
      .from("subscriptions")
      .select("id,owner_id,product_id,created_at")
      .eq("status", "creating")
      .is("razorpay_id", null)
      .lt("created_at", new Date(Date.now() - 10 * 60_000).toISOString())
      .order("updated_at")
      .limit(50);
    if (pending.error) throw pending.error;
    for (const slot of pending.data ?? []) {
      if (!time()) break;
      const begin = Math.floor(Date.parse(slot.created_at) / 1000) - 60;
      // The server sends the create immediately after claiming the slot.
      const end = Math.min(now, begin + 15 * 60);
      for (let skip = 0; time(); skip += PAGE) {
        const { items } = await razorpay<RzpList<RzpSubscription>>(
          `/subscriptions?from=${begin}&to=${end}&skip=${skip}&count=${PAGE}`,
        );
        const sub = items.find((candidate) => {
          const notes = notesOf(candidate.notes);
          return (
            notes.checkoutId === slot.id &&
            notes.uid === slot.owner_id &&
            notes.productId === slot.product_id
          );
        });
        if (sub) {
          const attached = await db.rpc("finish_subscription_slot", {
            p_owner: slot.owner_id,
            p_token: slot.id,
            p_razorpay_id: sub.id,
          });
          if (attached.error) throw attached.error;
          break;
        }
        if (items.length < PAGE) {
          fail("subscription checkout pending provider confirmation", null);
          break;
        }
      }
      const checked = await db
        .from("subscriptions")
        .update({ updated_at: new Date().toISOString() })
        .eq("id", slot.id)
        .eq("status", "creating");
      if (checked.error) throw checked.error;
    }
    const { data: rows, error } = await db
      .from("subscriptions")
      .select("razorpay_id, status, cancel_scheduled, current_end, created_at")
      .in("status", ["created", "authenticated", "active", "pending", "halted"])
      .not("razorpay_id", "is", null)
      .order("synced_at", { ascending: true })
      .limit(200);
    if (error) throw error;
    for (const row of rows ?? []) {
      if (!time()) break;
      try {
        let sub = await razorpay<RzpSubscription>(
          `/subscriptions/${encodeURIComponent(row.razorpay_id)}`,
        );
        if (
          row.status === "created" &&
          sub.status === "created" &&
          Date.now() - Date.parse(row.created_at) > DAY
        ) {
          const cancelled = await razorpay<RzpSubscription>(
            `/subscriptions/${encodeURIComponent(row.razorpay_id)}/cancel`,
            {
              method: "POST",
              body: { cancel_at_cycle_end: false },
            },
          );
          if (cancelled.id !== row.razorpay_id || cancelled.status !== "cancelled")
            throw new Error("Cancellation unconfirmed");
          sub = { ...sub, ...cancelled };
          s.abandonedCancelled++;
        }
        // A charge after a cancellation we recorded means the cancellation did not take effect.
        const end = fromUnix(sub.current_end);
        if (
          row.cancel_scheduled &&
          sub.status === "active" &&
          end &&
          row.current_end &&
          end > new Date(row.current_end)
        )
          s.cancelAnomalies++;
        if (await syncSubscription(sub)) s.subscriptionsSynced++;
      } catch (e) {
        fail("subscription", e);
      }
    }
  });
  if (progress.payments !== null || progress.refunds !== null) {
    s.partial = true;
    s.resume = progress;
  }
  return s;
}
