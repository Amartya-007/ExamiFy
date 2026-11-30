"use client";
/** Browser-side billing API. Each function calls the matching /api/billing or /api/admin route. */
import type { Currency } from "./config";
export type Balance = {
  credits: number;
  plan: string;
  planStatus: User["planStatus"];
  planRenewsAt: string | null;
};
export type CheckoutSession = {
  keyId: string;
  /** Set for one-time packs (Razorpay Orders). */
  orderId?: string;
  /** Set for plans (Razorpay Subscriptions). */
  subscriptionId?: string;
  amount: number; // minor units
  currency: Currency;
  name: string;
  description: string;
  prefill?: { name?: string; email?: string; contact?: string };
};
export type VerifyPayload = {
  razorpay_payment_id: string;
  razorpay_order_id?: string;
  razorpay_subscription_id?: string;
  razorpay_signature: string;
};
export type AdminUserRow = User & {
  roleName?: string;
  accountType?: "staff" | "customer";
  employeeId?: string | null;
  department?: string | null;
  subscriptionStatus:
    | "none"
    | "created"
    | "authenticated"
    | "active"
    | "pending"
    | "halted"
    | "cancelled"
    | "completed"
    | "expired";
  creditsPurchased: number;
  creditsUsed: number;
  interviews: number;
  revenueINR: number;
};
export class BillingRequestError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export class InsufficientCredits extends Error {
  constructor(
    public needed: number,
    public balance: number,
  ) {
    super("Not enough credits");
  }
}
async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
    credentials: "include",
  });
  if (!res.ok) {
    let body: {
      message?: string;
      error?: { message?: string };
      needed?: number;
      balance?: number;
    } = {};
    try {
      body = await res.json();
    } catch {}
    if (res.status === 402) throw new InsufficientCredits(body.needed || 0, body.balance || 0);
    throw new BillingRequestError(
      res.status,
      body.error?.message || body.message || `Request failed (${res.status})`,
    );
  }
  return res.json();
}
// Query string from the defined, non-empty values only.
const query = (q: Record<string, unknown>) =>
  new URLSearchParams(
    Object.entries(q)
      .filter(([, v]) => v !== undefined && v !== "")
      .map(([k, v]) => [k, String(v)]),
  );
export const getBalance = () => api<Balance>("/api/billing/balance");
/** Pre-flight check for an interview. Throws InsufficientCredits (HTTP 402) when the balance is too low. */
export const consumeCredits = (input: { interviewId: string; questions: number }) =>
  api<Balance>("/api/billing/consume", {
    method: "POST",
    body: JSON.stringify(input),
  });
export const createCheckout = (input: {
  kind: "pack" | "plan";
  productId: string;
  currency: Currency;
}) =>
  api<CheckoutSession>("/api/billing/checkout", {
    method: "POST",
    body: JSON.stringify(input),
  });
/** The server checks the signature and fetches the payment from Razorpay. `settled` is false until it is captured and credited. */
export const verifyPayment = (payload: VerifyPayload) =>
  api<Balance & { settled: boolean; startsAt?: string | null }>("/api/billing/verify", {
    method: "POST",
    body: JSON.stringify(payload),
  });
/** Cancels the given subscription, or the current one. It runs to the end of the period already paid for. */
export const cancelSubscription = (id?: string) =>
  api<Balance | { ok: true }>("/api/billing/subscription/cancel", {
    method: "POST",
    body: JSON.stringify({ id }),
  });
export const getSubscriptions = () => api<SubscriptionRecord[]>("/api/billing/subscriptions");
export const getLedger = () => api<CreditTxn[]>("/api/billing/ledger");
export const getPayments = () => api<PaymentRecord[]>("/api/billing/payments");
export type AdminOverview = {
  billingSummary: AdminBillingSummary;
  totals: {
    users: number;
    newUsers: number;
    activeUsers: number;
    payingUsers: number;
    activeSubscriptions: number;
    revenueINR: number;
    mrrINR: number;
    creditsSold: number;
    creditsUsed: number;
    creditsOutstanding: number;
    conversionRate: number;
  };
  daily: {
    date: string;
    revenue: number;
    creditsSold: number;
    creditsUsed: number;
    signups: number;
  }[];
  planMix: { plan: string; users: number }[];
  topPacks: { productId: string; purchases: number; revenueINR: number }[];
};
export type AdminBillingSummary = {
  currencies: {
    currency: Currency;
    capturedAmount: number;
    refundedAmount: number;
    netCollections: number;
    packCollections: number;
    subscriptionCollections: number;
    capturedPayments: number;
    failedPayments: number;
    pendingPayments: number;
    creditsPurchased: number;
  }[];
  activeSubscriptions: number;
  creditsAllocated: number;
  paymentsMissingCreditGrant: number;
  paymentsMissingReceiptNumber: number;
  duplicateCapturedOrders: number;
  paymentsMissingProviderReference: number;
};
export type AdminUsersQuery = {
  role?: string;
  q?: string;
  plan?: string;
  status?: string;
  subscriptionStatus?: string;
  sort?: string;
  page?: number;
  pageSize?: number;
};
export type AdminUsersPage = {
  rows: AdminUserRow[];
  total: number;
  page: number;
  pageSize: number;
};
export type AdminUserDetail = {
  allowedActions?: string[];
  pendingInvite?: boolean;
  user: AdminUserRow;
  ledger: CreditTxn[];
  payments: PaymentRecord[];
  subscriptions?: SubscriptionRecord[];
  interviews?: {
    id: string;
    role: string;
    level: string;
    type: string;
    source: string;
    created_at: string;
  }[];
  adminActions?: {
    id: number;
    admin_name: string;
    action: string;
    reason: string | null;
    result: string;
    created_at: string;
    previous_state: Record<string, unknown> | null;
    new_state: Record<string, unknown> | null;
  }[];
};
export const adminOverview = (range: 7 | 30 | 90 = 30) =>
  api<AdminOverview>(`/api/admin/overview?range=${range}`);
export const adminUsers = (q: AdminUsersQuery = {}) =>
  api<AdminUsersPage>(
    `/api/admin/users?${query({ ...q, page: q.page || 1, pageSize: q.pageSize || 12 })}`,
  );
export const adminUser = (id: string) =>
  api<AdminUserDetail>(`/api/admin/users/${encodeURIComponent(id)}`);
export const adminGrantCredits = (id: string, delta: number, note: string, requestId: string) =>
  api<AdminUserRow>(`/api/admin/users/${encodeURIComponent(id)}/credits`, {
    method: "POST",
    body: JSON.stringify({ delta, note, requestId }),
  });
export const adminSetStatus = (id: string, status: "active" | "suspended", reason: string) =>
  api<AdminUserRow>(`/api/admin/users/${encodeURIComponent(id)}/status`, {
    method: "POST",
    body: JSON.stringify({ status, reason }),
  });
export const adminAddUser = (input: {
  name: string;
  email: string;
  reason?: string;
  role: string;
  status: "active" | "suspended";
  employeeId?: string;
  department?: string;
}) =>
  api<{ id: string; email: string }>("/api/admin/users", {
    method: "POST",
    body: JSON.stringify(input),
  });
export const adminUpdateUser = (id: string, name: string) =>
  api<AdminUserRow>(`/api/admin/users/${encodeURIComponent(id)}/manage`, {
    method: "PATCH",
    body: JSON.stringify({ name }),
  });
export const adminDeleteUser = (id: string, confirmEmail: string, reason: string) =>
  api<{ ok: true }>(`/api/admin/users/${encodeURIComponent(id)}/manage`, {
    method: "DELETE",
    body: JSON.stringify({ confirmEmail, reason }),
  });
export const adminCancelSubscription = (
  userId: string,
  subscriptionId: string,
  mode: "now" | "cycle_end",
  reason: string,
) =>
  api<{ status: string; cancelScheduled?: boolean; currentEnd?: string }>(
    `/api/admin/users/${encodeURIComponent(userId)}/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`,
    { method: "POST", body: JSON.stringify({ mode, reason }) },
  );
export const adminPayments = (
  q: {
    status?: string;
    q?: string;
    currency?: "INR" | "USD";
    from?: string;
    to?: string;
    page?: number;
    pageSize?: number;
  } = {},
) =>
  api<{ rows: PaymentRecord[]; total: number; page: number; pageSize: number }>(
    `/api/admin/payments?${query({ ...q, page: q.page || 1, pageSize: q.pageSize || 15 })}`,
  );
export const adminReconcile = (days = 90) =>
  api<{
    skipped?: string;
    paymentsSeen?: number;
    paymentsSettled?: number;
    creditsGranted?: number;
    creditsRepaired?: number;
    paymentsUnmatched?: number;
    refundsSeen?: number;
    errors?: string[];
    partial?: boolean;
  }>("/api/admin/reconcile", { method: "POST", body: JSON.stringify({ days }) });
