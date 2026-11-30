"use client";
import { useCallback, useRef, useState } from "react";
import {
  BillingRequestError,
  createCheckout,
  verifyPayment,
  type Balance,
  type CheckoutSession,
  type VerifyPayload,
} from "@/lib/billing/client";
import type { Currency } from "@/lib/billing/config";
export type CheckoutState =
  | { step: "idle" }
  | { step: "creating"; productId: string }
  | { step: "paying"; productId: string; session: CheckoutSession }
  | { step: "verifying"; productId: string }
  | { step: "success"; productId: string; balance: Balance; added: number }
  // `beforePayment`: the server refused to start checkout, so no payment was attempted.
  | { step: "failed"; productId: string; reason: string; beforePayment?: boolean }
  | { step: "cancelled"; productId: string }
  | { step: "pending"; productId: string; reason?: string }
  // A subscription that starts later: the card is verified now, the first charge is at `startsAt`.
  | { step: "scheduled"; productId: string; startsAt: string | null };
type RazorpayCtor = new (opts: Record<string, unknown>) => {
  open: () => void;
  on: (ev: string, cb: (r: { error?: { description?: string } }) => void) => void;
};
declare global {
  interface Window {
    Razorpay?: RazorpayCtor;
  }
}
const SCRIPT = "https://checkout.razorpay.com/v1/checkout.js";
let scriptPromise: Promise<void> | null = null;
// Loads checkout.js once. A failed load is removed so a retry starts clean.
export function loadRazorpay() {
  if (window.Razorpay) return Promise.resolve();
  scriptPromise ??= new Promise<void>((resolve, reject) => {
    const s =
      document.querySelector<HTMLScriptElement>(`script[src="${SCRIPT}"]`) ??
      document.createElement("script");
    const fail = () => {
      scriptPromise = null;
      s.remove();
      reject(new Error("Couldn't load Razorpay. Check your connection and try again."));
    };
    s.addEventListener("load", () => (window.Razorpay ? resolve() : fail()), { once: true });
    s.addEventListener("error", fail, { once: true });
    if (!s.isConnected) {
      s.src = SCRIPT;
      s.async = true;
      document.body.appendChild(s);
    }
  });
  return scriptPromise;
}
/**
 * Runs one purchase: the server creates the order or subscription, Razorpay Checkout takes the
 * payment, then the server confirms it with Razorpay. Success is shown only when the server says the
 * payment is settled; the browser's own callback never counts as proof.
 */
export function useCheckout(opts: {
  prefill?: { name?: string; email?: string };
  onBalance?: (b: Balance) => void;
}) {
  const [state, setState] = useState<CheckoutState>({ step: "idle" });
  // True from the first click until the purchase reaches an end state, so repeat clicks do nothing.
  const running = useRef(false);
  const end = useCallback((next: CheckoutState) => {
    running.current = false;
    setState(next);
  }, []);
  const start = useCallback(
    async (kind: "pack" | "plan", productId: string, currency: Currency, credits: number) => {
      if (running.current) return;
      running.current = true;
      setState({ step: "creating", productId });
      let session: CheckoutSession;
      try {
        session = await createCheckout({ kind, productId, currency });
        await loadRazorpay();
      } catch (e) {
        return end({
          step: "failed",
          productId,
          reason: (e as Error).message || "We couldn't start the payment.",
          beforePayment: true,
        });
      }
      setState({ step: "paying", productId, session });
      let handled = false;
      let declineReason: string | undefined;
      const finish = async (payload: VerifyPayload) => {
        if (handled) return;
        handled = true;
        setState({ step: "verifying", productId });
        try {
          const { settled, startsAt, ...balance } = await verifyPayment(payload);
          if (!settled && startsAt !== undefined && startsAt !== null)
            return end({ step: "scheduled", productId, startsAt });
          if (!settled) return end({ step: "pending", productId });
          opts.onBalance?.(balance);
          end({ step: "success", productId, balance, added: credits });
        } catch (error) {
          // The payment may have gone through; the webhook or the daily check credits it.
          end({
            step: "pending",
            productId,
            reason:
              error instanceof BillingRequestError && error.status === 400
                ? error.message
                : undefined,
          });
        }
      };
      try {
        const rzp = new window.Razorpay!({
          key: session.keyId,
          amount: session.amount,
          currency: session.currency,
          name: session.name,
          description: session.description,
          order_id: session.orderId,
          subscription_id: session.subscriptionId,
          prefill: { ...opts.prefill, ...session.prefill },
          theme: { color: "#4f6ef7" },
          handler: (resp: VerifyPayload) => void finish(resp),
          modal: {
            ondismiss: () => {
              if (handled) return;
              handled = true;
              end(
                declineReason
                  ? { step: "failed", productId, reason: declineReason }
                  : { step: "cancelled", productId },
              );
            },
            confirm_close: true,
          },
        });
        // The modal stays open after a failure so the user can try another method.
        rzp.on("payment.failed", (r) => {
          declineReason = r.error?.description || "The payment was declined.";
        });
        rzp.open();
      } catch {
        end({ step: "failed", productId, reason: "Couldn't open Razorpay. Please try again." });
      }
    },
    [end, opts],
  );
  return { state, start, reset: () => end({ step: "idle" }) };
}
