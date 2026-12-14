import { privilegedDb } from "../db";

type LedgerRow = {
  id: string;
  delta: number;
  reason: CreditTxn["reason"];
  note: string | null;
  balance_after: number;
  created_at: string;
  interview_id: string | null;
  payment_id: string | null;
};

export type PaymentRow = {
  id: string;
  owner_id: string | null;
  user_name?: string | null;
  user_email?: string | null;
  kind: "pack" | "plan";
  product_id: string;
  amount: number;
  currency: "INR" | "USD";
  credits: number;
  status: PaymentRecord["status"];
  razorpay_order_id: string | null;
  razorpay_subscription_id: string | null;
  method: string | null;
  created_at: string;
  receipt_no: number | null;
  invoice_id: string | null;
  razorpay_invoice_url: string | null;
  receipt_snapshot: { description?: string; product_name?: string } | null;
  refunded_amount: number;
  refunds?: { id: string; amount: number; status: string; created_at: string }[] | null;
};

export const toPayment = (r: PaymentRow): PaymentRecord => ({
  id: r.id,
  userId: r.owner_id ?? "",
  userName: r.user_name ?? undefined,
  userEmail: r.user_email ?? undefined,
  kind: r.kind,
  productId: r.product_id,
  amount: r.amount,
  currency: r.currency,
  credits: r.credits,
  status: r.status,
  razorpayOrderId: r.razorpay_order_id ?? undefined,
  razorpayPaymentId: r.id,
  razorpaySubscriptionId: r.razorpay_subscription_id ?? undefined,
  method: r.method ?? undefined,
  createdAt: r.created_at,
  refundedAmount: r.refunded_amount,
  razorpayRefunds: r.refunds?.map((refund) => ({
    id: refund.id,
    amount: refund.amount,
    status: refund.status,
    createdAt: refund.created_at,
  })),
  receiptNumber: r.receipt_no ? `EXM-${String(r.receipt_no).padStart(6, "0")}` : undefined,
  purchaseDescription:
    r.receipt_snapshot?.description ?? r.receipt_snapshot?.product_name ?? undefined,
  razorpayInvoiceUrl: r.razorpay_invoice_url ?? undefined,
  razorpayInvoiceId: r.invoice_id ?? undefined,
  receiptUrl:
    r.status === "captured" || r.status === "refunded"
      ? `/billing/receipts/${encodeURIComponent(r.id)}`
      : undefined,
});

/** Newest first, 100 max. */
export async function ledgerFor(userId: string): Promise<CreditTxn[]> {
  const { data, error } = await privilegedDb().rpc("credit_ledger", {
    p_owner: userId,
    p_limit: 100,
  });
  if (error) throw error;
  return ((data ?? []) as LedgerRow[]).map((r) => ({
    id: r.id,
    userId,
    delta: r.delta,
    reason: r.reason,
    note: r.note ?? undefined,
    balanceAfter: r.balance_after,
    createdAt: r.created_at,
    interviewId: r.interview_id ?? undefined,
    paymentId: r.payment_id ?? undefined,
  }));
}

export async function paymentsFor(
  userId: string,
  limit = 100,
  after?: string | null,
): Promise<PaymentRecord[]> {
  const query = privilegedDb()
    .from("payments")
    .select("*")
    .eq("owner_id", userId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit);
  if (after) query.or(after);
  const { data, error } = await query;
  if (error) throw error;
  return (data as PaymentRow[]).map(toPayment);
}

type SubscriptionRow = {
  id: string;
  product_id: string;
  currency: "INR" | "USD";
  status: SubscriptionRecord["status"];
  cancel_scheduled: boolean;
  admin_cancel_token: string | null;
  current_end: string | null;
  created_at: string;
};
/** Every subscription the user has started paying for, newest first. Unpaid checkouts are not listed. */
export async function subscriptionsFor(
  userId: string,
  limit = 50,
  after?: string | null,
): Promise<SubscriptionRecord[]> {
  const query = privilegedDb()
    .from("subscriptions")
    .select(
      "id, product_id, currency, status, cancel_scheduled, current_end, created_at, admin_cancel_token",
    )
    .eq("owner_id", userId)
    .not("status", "in", "(creating,created)")
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit);
  if (after) query.or(after);
  const { data, error } = await query;
  if (error) throw error;
  return (data as SubscriptionRow[]).map((r) => ({
    id: r.id,
    productId: r.product_id,
    currency: r.currency,
    status: r.status,
    cancelScheduled: r.cancel_scheduled,
    cancelPending: !!r.admin_cancel_token,
    currentEnd: r.current_end ?? undefined,
    createdAt: r.created_at,
  }));
}

export type InterviewActivityRecord = {
  id: string;
  role: string;
  level: string;
  type: string;
  source: string;
  created_at: string;
};

/** Recent interview sets used by the admin account activity panel. */
export async function interviewActivityFor(userId: string): Promise<InterviewActivityRecord[]> {
  const { data, error } = await privilegedDb()
    .from("interviews")
    .select("id, role, level, type, source, created_at")
    .eq("owner_id", userId)
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) throw error;
  return (data ?? []) as InterviewActivityRecord[];
}
