import { packById, planById, type Currency } from "./config";
import {
  notesOf,
  toMinor,
  type RzpInvoice,
  type RzpOrder,
  type RzpPayment,
  type RzpSubscription,
} from "./server";
/**
 * Checks that decide whether a Razorpay payment may earn credits. They only compare what
 * Razorpay returned with what this server created or configured; nothing here trusts the browser.
 */
export type Verdict<T> = ({ ok: true } & T) | { ok: false; reason: string };
const no = (reason: string) => ({ ok: false as const, reason });
const isCurrency = (c: string): c is Currency => c === "INR" || c === "USD";
type Expect = { ownerId?: string; orderId?: string; subscriptionId?: string };
/** A one-time pack payment: captured, on an order this server created, for the configured price. */
export function checkPackPayment(
  payment: RzpPayment,
  order: RzpOrder,
  expect: Expect = {},
  purchaseAmount?: number,
): Verdict<{ ownerId: string; productId: string }> {
  if (payment.status !== "captured") return no(payment.status);
  const notes = notesOf(order.notes);
  const pack = packById(notes.productId);
  if (notes.kind !== "pack" || !notes.uid || !pack) return no("not_ours");
  if (order.id !== payment.order_id || (expect.orderId && order.id !== expect.orderId))
    return no("order_mismatch");
  if (expect.ownerId && notes.uid !== expect.ownerId) return no("owner_mismatch");
  if (!isCurrency(payment.currency) || order.currency !== payment.currency)
    return no("currency_mismatch");
  if (
    payment.amount !== order.amount ||
    payment.amount !== (purchaseAmount ?? toMinor(pack.price[payment.currency]))
  )
    return no("amount_mismatch");
  if (order.amount_paid !== undefined && order.amount_paid !== payment.amount)
    return no("amount_mismatch");
  return { ok: true, ownerId: notes.uid, productId: pack.id };
}
export type KnownSubscription = {
  owner_id: string;
  product_id: string;
  currency: Currency;
  razorpay_id: string;
};
/** A subscription charge: captured, on a paid invoice of a subscription we know, for the right user. */
export function checkPlanCharge(
  payment: RzpPayment,
  invoice: RzpInvoice,
  sub: KnownSubscription,
  expect: Expect = {},
): Verdict<{ ownerId: string }> {
  if (payment.status !== "captured") return no(payment.status);
  if (
    !payment.invoice_id ||
    invoice.id !== payment.invoice_id ||
    invoice.status !== "paid" ||
    invoice.payment_id !== payment.id
  )
    return no("not_a_charge");
  if (invoice.amount !== undefined && invoice.amount !== payment.amount)
    return no("amount_mismatch");
  if (invoice.currency !== undefined && invoice.currency !== payment.currency)
    return no("currency_mismatch");
  if (
    invoice.subscription_id !== sub.razorpay_id ||
    (expect.subscriptionId && expect.subscriptionId !== sub.razorpay_id)
  )
    return no("subscription_mismatch");
  if (expect.ownerId && expect.ownerId !== sub.owner_id) return no("owner_mismatch");
  if (payment.currency !== sub.currency) return no("currency_mismatch");
  return { ok: true, ownerId: sub.owner_id };
}
/**
 * A Razorpay subscription this app created but has no registry row for (the row write failed).
 * Ours means: our notes, a known plan, and the Razorpay plan id of that plan in INR or USD.
 */
export function ownedSubscription(
  sub: RzpSubscription,
  env: Record<string, string | undefined> = process.env,
): KnownSubscription | null {
  const notes = notesOf(sub.notes);
  const plan = planById(notes.productId);
  if (!notes.uid || !plan) return null;
  const currency: Currency | null =
    env[plan.razorpayPlanEnv] === sub.plan_id
      ? "INR"
      : env[`${plan.razorpayPlanEnv}_USD`] === sub.plan_id
        ? "USD"
        : null;
  return currency
    ? {
        owner_id: notes.uid,
        product_id: plan.id,
        currency,
        razorpay_id: sub.id,
      }
    : null;
}
