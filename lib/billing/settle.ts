import { HttpError } from "../http";
import { privilegedDb } from "../db";
import { receiptBusiness } from "./config";
import {
  addInterval,
  fromUnix,
  notesOf,
  productOf,
  razorpay,
  type RzpInvoice,
  type RzpOrder,
  type RzpPayment,
  type RzpPlan,
  type RzpSubscription,
} from "./server";
import {
  checkPackPayment,
  checkPlanCharge,
  ownedSubscription,
  type KnownSubscription,
} from "./rules";
/**
 * The one path that turns a Razorpay payment into credits. /verify, the webhook and the
 * daily reconciliation all call it, so they apply the same checks and, through apply_payment
 * (keyed on the payment id), credit each payment once.
 */
export type Settlement =
  | { settled: true; ownerId: string | null; credited: boolean; authorization?: true }
  | { settled: false; reason: string };

// Only these outcomes can be acknowledged without a settlement or operator review.
export function isUnrelatedPayment(reason: string) {
  return reason === "not_ours" || reason === "not_a_charge";
}

type Expect = {
  ownerId?: string;
  orderId?: string;
  subscriptionId?: string;
  providerSubscriptionId?: string;
  recordRefunded?: boolean;
};
type RecordedStatus = "captured" | "refunded";
type LocalPackPayment = {
  owner_id: string | null;
  kind: "pack" | "plan";
  product_id: string;
  amount: number;
  currency: "INR" | "USD";
  credits: number;
  status: string;
  razorpay_order_id: string | null;
  razorpay_subscription_id: string | null;
};
const iso = (unix?: number) => (unix ? new Date(unix * 1000).toISOString() : undefined);
const receiptSnapshot = (
  kind: "pack" | "plan",
  product: ReturnType<typeof productOf>,
  payment: RzpPayment,
) => ({
  description: `${product.name} ${kind === "pack" ? "credit pack" : "subscription"}`,
  product_name: product.name,
  product_id: product.id,
  kind,
  credits: product.credits,
  listed_price_minor: Math.round(product.price[payment.currency] * 100),
  amount_minor: payment.amount,
  currency: payment.currency,
  payment_id: payment.id,
  order_id: payment.order_id ?? null,
  subscription_id: null as string | null,
  invoice_id: payment.invoice_id ?? null,
  payment_method: payment.method ?? null,
  payment_status: payment.status,
  payment_at: iso(payment.created_at) ?? null,
  business: receiptBusiness(),
});
async function billingOwnerExists(ownerId: string) {
  const { data, error } = await privilegedDb()
    .from("billing_accounts")
    .select("owner_id")
    .eq("owner_id", ownerId)
    .maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

async function fetchInvoice(id: string) {
  try {
    const invoice = await razorpay<RzpInvoice>(`/invoices/${encodeURIComponent(id)}`);
    if (invoice.id !== id) throw new Error("Invoice mismatch");
    return invoice;
  } catch {
    throw new HttpError(503, "Could not verify the payment invoice. Retry settlement.");
  }
}

export async function settlePayment(payment: RzpPayment, expect: Expect = {}): Promise<Settlement> {
  const status = payment.status;
  if (status !== "captured" && !(status === "refunded" && expect.recordRefunded))
    return { settled: false, reason: status };
  if (
    status === "refunded" &&
    (payment.refund_status !== "full" ||
      (payment.amount_refunded != null && payment.amount_refunded !== payment.amount))
  ) {
    throw new HttpError(503, "Could not confirm the full refunded amount.");
  }
  // A provider-confirmed full refund proves an earlier capture. Validate the original charge.
  const capture = status === "refunded" ? { ...payment, status: "captured" } : payment;
  if (
    typeof payment.id !== "string" ||
    !payment.id.trim() ||
    !Number.isSafeInteger(payment.amount) ||
    payment.amount <= 0
  )
    return { settled: false, reason: "invalid_payment" };
  const invoice = payment.invoice_id ? await fetchInvoice(payment.invoice_id) : null;
  if (invoice) {
    if (invoice.status !== "paid" || !invoice.payment_id)
      throw new HttpError(503, "The paid invoice is not yet available. Retry settlement.");
    if (
      invoice.payment_id !== payment.id ||
      (invoice.order_id && payment.order_id && invoice.order_id !== payment.order_id)
    )
      return { settled: false, reason: "invoice_mismatch" };
    if (invoice.amount != null && invoice.amount !== payment.amount)
      return { settled: false, reason: "amount_mismatch" };
    if (invoice.currency != null && invoice.currency !== payment.currency)
      return { settled: false, reason: "currency_mismatch" };
  }
  const subscriptionId =
    invoice?.subscription_id || payment.subscription_id || expect.providerSubscriptionId;
  if (subscriptionId) {
    if (
      [
        invoice?.subscription_id,
        payment.subscription_id,
        expect.providerSubscriptionId,
        expect.subscriptionId,
      ].some((id) => id && id !== subscriptionId)
    )
      return { settled: false, reason: "subscription_mismatch" };
    return settlePlan(capture, expect, invoice, subscriptionId, status);
  }
  if (expect.subscriptionId)
    throw new HttpError(503, "Could not confirm the payment's subscription. Retry settlement.");
  const orderId = payment.order_id || invoice?.order_id;
  if (orderId) return settlePack({ ...capture, order_id: orderId }, expect, invoice, status);
  throw new HttpError(503, "The payment association is not yet available. Retry settlement.");
}
async function settlePack(
  payment: RzpPayment,
  expect: Expect,
  invoice: RzpInvoice | null,
  status: RecordedStatus,
): Promise<Settlement> {
  const order = await razorpay<RzpOrder>(`/orders/${encodeURIComponent(payment.order_id!)}`);
  const notes = notesOf(order.notes);
  if (notes.kind === "pack" && order.status !== "paid")
    throw new HttpError(503, "The order is not yet marked paid. Retry settlement.");
  let detached = false;
  let purchaseCredits: number | undefined;
  let purchaseAmount: number | undefined;
  if (notes.checkoutId) {
    const { data: purchase, error } = await privilegedDb()
      .from("pack_checkouts")
      .select("owner_id,product_id,currency,amount,credits,razorpay_order_id")
      .eq("token", notes.checkoutId)
      .maybeSingle();
    if (error) throw error;
    if (!purchase && notes.uid && !(await billingOwnerExists(notes.uid)))
      return { settled: false, reason: "account_deleted" };
    if (!purchase || !purchase.razorpay_order_id)
      throw new HttpError(503, "The order record is not yet available. Retry settlement.");
    if (
      purchase.razorpay_order_id !== order.id ||
      order.receipt !== notes.checkoutId ||
      (purchase.owner_id !== null && purchase.owner_id !== notes.uid) ||
      purchase.product_id !== notes.productId ||
      purchase.currency !== order.currency ||
      purchase.amount !== order.amount
    )
      return { settled: false, reason: "purchase_mismatch" };
    detached = purchase.owner_id === null;
    if (detached && expect.ownerId) return { settled: false, reason: "owner_mismatch" };
    purchaseCredits = purchase.credits;
    purchaseAmount = purchase.amount;
  }
  const verdict = checkPackPayment(payment, order, expect, purchaseAmount);
  let local: LocalPackPayment | null = null;
  if (
    !verdict.ok &&
    ["amount_mismatch", "not_ours"].includes(verdict.reason) &&
    notes.kind === "pack" &&
    notes.uid &&
    notes.productId
  ) {
    const { data, error } = await privilegedDb()
      .from("payments")
      .select(
        "owner_id, kind, product_id, amount, currency, credits, status, razorpay_order_id, razorpay_subscription_id",
      )
      .eq("id", payment.id)
      .maybeSingle();
    if (error) throw error;
    local = data as LocalPackPayment | null;
  }
  const historicalMatch =
    !verdict.ok &&
    ["amount_mismatch", "not_ours"].includes(verdict.reason) &&
    local !== null &&
    order.id === payment.order_id &&
    (!expect.orderId || expect.orderId === order.id) &&
    order.currency === payment.currency &&
    (order.amount_paid === undefined || order.amount_paid === payment.amount) &&
    local.owner_id === notes.uid &&
    local.kind === "pack" &&
    local.product_id === notes.productId &&
    ["captured", "refunded"].includes(local.status) &&
    local.razorpay_order_id === order.id &&
    local.amount === payment.amount &&
    local.currency === payment.currency &&
    payment.amount === order.amount &&
    (!expect.ownerId || expect.ownerId === local.owner_id);
  const historicalPayment = historicalMatch ? local : null;
  if (!verdict.ok && !historicalPayment) return { settled: false, reason: verdict.reason };
  const pack = historicalPayment ? null : productOf("pack", verdict.ok ? verdict.productId : "");
  const ownerId = detached
    ? null
    : (historicalPayment?.owner_id ?? (verdict.ok ? verdict.ownerId : ""));
  const productId = historicalPayment?.product_id ?? (verdict.ok ? verdict.productId : "");
  const credits = historicalPayment?.credits ?? purchaseCredits ?? pack!.credits;
  const invoiceId = invoice?.id ?? null;
  const invoiceUrl = invoice?.short_url ?? null;
  const { data, error } = await privilegedDb().rpc("apply_payment", {
    p_payment: {
      id: payment.id,
      owner_id: ownerId,
      kind: "pack",
      product_id: productId,
      amount: payment.amount,
      currency: payment.currency,
      credits,
      status,
      razorpay_order_id: order.id,
      method: payment.method ?? null,
      invoice_id: invoiceId,
      razorpay_invoice_url: invoiceUrl,
      receipt_snapshot: historicalPayment
        ? null
        : {
            ...receiptSnapshot("pack", pack!, payment),
            credits,
            listed_price_minor: purchaseAmount ?? payment.amount,
          },
      created_at: iso(payment.created_at),
    },
  });
  if (error) throw error;
  return { settled: true, ownerId, credited: data === true };
}
/** Our registry row for a subscription, or a verified one built from Razorpay when the row write failed. */
async function knownSubscription(sub: RzpSubscription): Promise<KnownSubscription | null> {
  const { data, error } = await privilegedDb()
    .from("subscriptions")
    .select("owner_id, product_id, currency, razorpay_id")
    .eq("razorpay_id", sub.id)
    .maybeSingle();
  if (error) throw error;
  if (data) return data as KnownSubscription;
  const candidate = ownedSubscription(sub);
  const notes = notesOf(sub.notes);
  if (notes.uid && (candidate || notes.kind === "plan") && !(await billingOwnerExists(notes.uid)))
    return null;
  if (!candidate && notes.kind === "plan" && notes.uid && notes.productId)
    throw new HttpError(503, "The subscription purchase could not be verified. Retry settlement.");
  if (candidate && notes.checkoutId) {
    const attached = await privilegedDb().rpc("finish_subscription_slot", {
      p_owner: candidate.owner_id,
      p_token: notes.checkoutId,
      p_razorpay_id: sub.id,
    });
    if (attached.error) throw attached.error;
    // A false return may mean the owner is deleting. Only an attached registry row
    // can authorize an event for a purchase made with the new checkout protocol.
    const verified = await privilegedDb()
      .from("subscriptions")
      .select("owner_id, product_id, currency, razorpay_id")
      .eq("id", notes.checkoutId)
      .eq("razorpay_id", sub.id)
      .maybeSingle();
    if (verified.error || !verified.data)
      throw new HttpError(503, "The subscription purchase is not yet available. Retry settlement.");
    return verified.data as KnownSubscription;
  }
  return candidate;
}
async function settlePlan(
  payment: RzpPayment,
  expect: Expect,
  invoice: RzpInvoice | null,
  subscriptionId: string,
  status: RecordedStatus,
): Promise<Settlement> {
  const sub = await razorpay<RzpSubscription>(
    `/subscriptions/${encodeURIComponent(subscriptionId)}`,
  );
  if (sub.id !== subscriptionId) return { settled: false, reason: "subscription_mismatch" };
  const known = await knownSubscription(sub);
  if (!known) return { settled: false, reason: "not_ours" };
  const plan = productOf("plan", known.product_id);
  if (
    known.razorpay_id !== subscriptionId ||
    (notesOf(sub.notes).productId && notesOf(sub.notes).productId !== known.product_id)
  )
    return { settled: false, reason: "subscription_mismatch" };
  if (
    (expect.ownerId && expect.ownerId !== known.owner_id) ||
    (notesOf(sub.notes).uid && notesOf(sub.notes).uid !== known.owner_id)
  )
    return { settled: false, reason: "owner_mismatch" };
  if (payment.currency !== known.currency) return { settled: false, reason: "currency_mismatch" };
  if (invoice && invoice.subscription_id) {
    const verdict = checkPlanCharge(payment, invoice, known, expect);
    if (!verdict.ok) return { settled: false, reason: verdict.reason };
  }
  const providerPlan = await razorpay<RzpPlan>(`/plans/${encodeURIComponent(sub.plan_id)}`);
  if (
    providerPlan.id !== sub.plan_id ||
    providerPlan.item.currency !== payment.currency ||
    providerPlan.interval !== 1 ||
    providerPlan.period !== (plan.interval === "year" ? "yearly" : "monthly")
  )
    return { settled: false, reason: "plan_amount_mismatch" };
  if (
    sub.status === "authenticated" &&
    !invoice &&
    !payment.order_id &&
    payment.amount < providerPlan.item.amount
  ) {
    const { error } = await privilegedDb().rpc("record_subscription_authorization_payment", {
      p_payment: {
        id: payment.id,
        owner_id: known.owner_id,
        kind: "plan",
        product_id: plan.id,
        amount: payment.amount,
        currency: payment.currency,
        credits: 0,
        status,
        razorpay_subscription_id: known.razorpay_id,
        method: payment.method ?? null,
        created_at: iso(payment.created_at),
        refunded_amount: status === "refunded" ? payment.amount : 0,
        receipt_snapshot: {
          ...receiptSnapshot("plan", plan, payment),
          credits: 0,
          description: `${plan.name} ${plan.interval} subscription authorization`,
          subscription_id: known.razorpay_id,
        },
      },
    });
    if (error) throw error;
    return { settled: true, ownerId: known.owner_id, credited: false, authorization: true };
  }
  if (providerPlan.item.amount !== payment.amount)
    return { settled: false, reason: "plan_amount_mismatch" };
  const paidAt = payment.created_at ? new Date(payment.created_at * 1000) : new Date();
  const renewsAt = fromUnix(sub.current_end) ?? addInterval(paidAt, plan.interval);
  const { data, error } = await privilegedDb().rpc("apply_payment", {
    p_payment: {
      id: payment.id,
      owner_id: known.owner_id,
      kind: "plan",
      product_id: plan.id,
      amount: payment.amount,
      currency: payment.currency,
      credits: plan.credits,
      status,
      razorpay_subscription_id: known.razorpay_id,
      method: payment.method ?? null,
      invoice_id: invoice?.id ?? payment.invoice_id ?? null,
      razorpay_invoice_url: invoice?.short_url ?? null,
      receipt_snapshot: {
        ...receiptSnapshot("plan", plan, payment),
        subscription_id: known.razorpay_id,
        invoice_id: invoice?.id ?? payment.invoice_id ?? null,
        description: `${plan.name} ${plan.interval} subscription`,
        interval: plan.interval,
      },
      created_at: iso(payment.created_at),
    },
    p_renews_at: renewsAt.toISOString(),
  });
  if (error) throw error;
  return { settled: true, ownerId: known.owner_id, credited: data === true };
}
/** Records a failed pack payment (history and reason only; no credits). Not ours: ignored. */
export async function recordFailedPayment(payment: RzpPayment) {
  const invoice = payment.invoice_id ? await fetchInvoice(payment.invoice_id) : null;
  if (invoice?.payment_id && invoice.payment_id !== payment.id) return;
  if (invoice?.subscription_id || payment.subscription_id)
    return recordFailedPlanPayment(payment, invoice);
  if (!payment.order_id) return;
  const order = await razorpay<RzpOrder>(`/orders/${encodeURIComponent(payment.order_id)}`);
  const notes = notesOf(order.notes);
  if (notes.kind !== "pack" || !notes.uid || !notes.productId) return;
  const pack = productOf("pack", notes.productId);
  const { error } = await privilegedDb().rpc("apply_payment", {
    p_payment: {
      id: payment.id,
      owner_id: notes.uid,
      kind: "pack",
      product_id: pack.id,
      amount: payment.amount,
      currency: payment.currency,
      credits: pack.credits,
      status: "failed",
      razorpay_order_id: order.id,
      method: payment.method ?? null,
      failure_reason: payment.error_description ?? null,
      created_at: iso(payment.created_at),
    },
  });
  if (error) throw error;
}
/** Records a failed subscription charge so the user sees it in their payment history. */
async function recordFailedPlanPayment(payment: RzpPayment, invoice: RzpInvoice | null) {
  const subscriptionId = invoice?.subscription_id ?? payment.subscription_id;
  if (!subscriptionId) return;
  const known = await knownSubscription(
    await razorpay<RzpSubscription>(`/subscriptions/${encodeURIComponent(subscriptionId)}`),
  );
  if (!known) return;
  const plan = productOf("plan", known.product_id);
  const { error } = await privilegedDb().rpc("apply_payment", {
    p_payment: {
      id: payment.id,
      owner_id: known.owner_id,
      kind: "plan",
      product_id: plan.id,
      amount: payment.amount,
      currency: payment.currency,
      credits: plan.credits,
      status: "failed",
      razorpay_subscription_id: known.razorpay_id,
      method: payment.method ?? null,
      invoice_id: invoice?.id ?? payment.invoice_id ?? null,
      failure_reason: payment.error_description ?? null,
      created_at: iso(payment.created_at),
    },
  });
  if (error) throw error;
}

type Status =
  | "created"
  | "authenticated"
  | "active"
  | "pending"
  | "halted"
  | "cancelled"
  | "completed"
  | "expired";
const STATUSES: Status[] = [
  "created",
  "authenticated",
  "active",
  "pending",
  "halted",
  "cancelled",
  "completed",
  "expired",
];
/** Applies a Razorpay subscription's state to our records, if it is ours. `at` orders events. */
export async function syncSubscription(sub: RzpSubscription, at: Date = new Date()) {
  if (!STATUSES.includes(sub.status as Status)) return false; // e.g. paused: not used by this app
  const known = await knownSubscription(sub);
  if (!known) return false;
  const { data, error } = await privilegedDb().rpc("sync_subscription", {
    p_razorpay_id: known.razorpay_id,
    p_owner: known.owner_id,
    p_product: known.product_id,
    p_currency: known.currency,
    p_status: sub.status,
    p_current_end: fromUnix(sub.current_end)?.toISOString() ?? null,
    p_event_at: at.toISOString(),
  });
  if (error) throw error;
  if (data === true && ["cancelled", "completed", "expired"].includes(sub.status)) {
    const cleared = await privilegedDb()
      .from("subscriptions")
      .update({ admin_cancel_token: null, admin_cancel_requested_at: null })
      .eq("owner_id", known.owner_id)
      .eq("razorpay_id", known.razorpay_id);
    if (cleared.error) throw cleared.error;
  }
  return data === true;
}
