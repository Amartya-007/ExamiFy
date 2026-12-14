import { operations, paymentDelay } from "../operations";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHmac, timingSafeEqual } from "node:crypto";
import { privilegedDb } from "../db";
import { required } from "../env";
import { HttpError } from "../http";
import { packById, planById, type Currency } from "./config";
import type { Balance } from "./client";

export const toMinor = (amount: number) => Math.round(amount * 100);

type Account = {
  owner_id: string;
  status: "active" | "suspended";
  plan: string;
  plan_status: "active" | "cancelled" | "past_due" | null;
  plan_renews_at: string | null;
  razorpay_subscription_id: string | null;
};

const FREE: Omit<Account, "owner_id"> = {
  status: "active",
  plan: "free",
  plan_status: null,
  plan_renews_at: null,
  razorpay_subscription_id: null,
};

export async function accountOf(userId: string): Promise<Account> {
  const db = privilegedDb();
  const { data, error } = await db
    .from("billing_accounts")
    .select("*")
    .eq("owner_id", userId)
    .maybeSingle();
  if (error) throw error;
  const account: Account = data ?? { owner_id: userId, ...FREE };
  // A cancelled plan stays active until the period it was paid for ends.
  if (
    account.plan !== "free" &&
    account.plan_status === "cancelled" &&
    account.plan_renews_at &&
    Date.parse(account.plan_renews_at) < Date.now()
  ) {
    const { data: current, error: downgradeError } = await db
      .rpc("expire_cancelled_plan", {
        p_owner: userId,
        p_subscription: account.razorpay_subscription_id,
        p_plan: account.plan,
        p_expiry: account.plan_renews_at,
      })
      .single<Account>();
    if (downgradeError) throw downgradeError;
    return current;
  }
  return account;
}

export async function balanceOf(userId: string, known?: Account): Promise<Balance> {
  const [account, credits] = await Promise.all([
    known ?? accountOf(userId),
    privilegedDb().rpc("ai_credit_balance", { p_owner: userId }),
  ]);
  if (credits.error) throw credits.error;
  return {
    credits: credits.data ?? 0,
    plan: account.plan,
    planStatus: account.plan_status,
    planRenewsAt: account.plan_renews_at,
  };
}

export function productOf(kind: "pack" | "plan", id: string) {
  if (kind === "pack") {
    const pack = packById(id);
    if (!pack) throw new HttpError(400, "Unknown product.");
    return {
      id: pack.id,
      name: pack.name,
      credits: pack.credits,
      price: pack.price,
      interval: null,
      planEnv: "",
    };
  }
  const plan = planById(id);
  if (!plan) throw new HttpError(400, "Unknown product.");
  return {
    id: plan.id,
    name: plan.name,
    credits: plan.creditsPerPeriod,
    price: plan.price,
    interval: plan.interval,
    planEnv: plan.razorpayPlanEnv,
  };
}

/** Razorpay plans are single-currency, so USD plans need their own plan id (`<ENV>_USD`). */
export function razorpayPlanId(envName: string, currency: Currency) {
  const planVariable = currency === "USD" ? `${envName}_USD` : envName;
  const id = process.env[planVariable];
  if (!id) {
    console.error("Razorpay subscription plan is not configured", planVariable);
    throw new HttpError(
      503,
      "Pro subscriptions are temporarily unavailable. Please contact support.",
    );
  }
  return id;
}

export const addInterval = (from: Date, interval: "month" | "year" | null) => {
  const d = new Date(from);
  // The provider's current_end wins. For a missing period, clamp Jan 31 and leap
  // days to the target month's last day instead of overflowing into the next month.
  d.setUTCMonth(d.getUTCMonth() + (interval === "year" ? 13 : 2), 0);
  d.setUTCDate(Math.min(d.getUTCDate(), from.getUTCDate()));
  return d;
};

const razorpayDeadline = new AsyncLocalStorage<number>();
export function withinRazorpayDeadline<T>(deadline: number, run: () => Promise<T>) {
  return razorpayDeadline.run(deadline, run);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/**
 * Calls the Razorpay API. Reads are retried on rate limits (429), server errors and network
 * failures; writes are not, since a repeated create could duplicate. Errors: 502/503 are
 * temporary (retry later), 500 is a configuration problem (bad keys), 400 is a permanent rejection.
 */
export async function razorpay<T>(
  path: string,
  init?: { method?: string; body?: unknown },
): Promise<T> {
  const auth = Buffer.from(
    `${required("RAZORPAY_KEY_ID")}:${required("RAZORPAY_KEY_SECRET")}`,
  ).toString("base64");
  const method = init?.method ?? "GET";
  const attempts = method === "GET" ? 1 + operations.PAYMENT_RETRY_LIMIT : 1;
  const deadline = razorpayDeadline.getStore() ?? Infinity;
  for (let attempt = 1; ; attempt++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new HttpError(503, "Payment provider time budget exceeded.");
    let status = 0;
    let retryAfter: string | null = null;
    try {
      const res = await fetch(`https://api.razorpay.com/v1${path}`, {
        method,
        headers: {
          Authorization: `Basic ${auth}`,
          "Content-Type": "application/json",
        },
        body: init?.body === undefined ? undefined : JSON.stringify(init.body),
        redirect: "error",
        signal: AbortSignal.timeout(Math.min(operations.PAYMENT_TIMEOUT_MS, remaining)),
      });
      if (res.ok) return (await res.json()) as T;
      status = res.status;
      retryAfter = res.headers.get('retry-after');
      await res.body?.cancel().catch(()=>{});
    } catch {
      status = 0; // network failure or timeout
    }
    const temporary = status === 0 || status === 408 || status === 429 || status >= 500;
    const retryDelay = paymentDelay(attempt,retryAfter);
    if (temporary && attempt < attempts && retryDelay <= operations.PAYMENT_TIMEOUT_MS && Date.now() + retryDelay < deadline) {
      await sleep(retryDelay);
      continue;
    }
    const resource = path.split("?")[0].split("/").filter(Boolean)[0] ?? "unknown";
    console.error("Razorpay request failed", method, `/${resource}`, status);
    if (status === 401 || status === 403)
      throw new HttpError(500, "Payment provider configuration error.");
    throw new HttpError(
      temporary ? 503 : 400,
      temporary
        ? "The payment provider is unavailable. Try again shortly."
        : "The payment provider rejected the request.",
    );
  }
}
export function hmac(secret: string, payload: string) {
  return createHmac("sha256", secret).update(payload).digest("hex");
}
export function signatureMatches(expected: string, actual: string | null | undefined) {
  if (!actual) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(actual);
  return a.length === b.length && timingSafeEqual(a, b);
}
/** Billing cycles to authorise: 10 years for either plan (Razorpay counts cycles of the plan's interval). */
export const totalCount = (interval: "month" | "year" | null) => (interval === "year" ? 10 : 120);
export type RzpNotes = { uid?: string; productId?: string; kind?: string; checkoutId?: string };
export type RzpOrder = {
  id: string;
  receipt?: string;
  amount: number;
  amount_paid?: number;
  currency: Currency;
  status: string;
  notes?: RzpNotes;
};
export type RzpSubscription = {
  id: string;
  plan_id: string;
  status: string;
  current_end?: number | null;
  start_at?: number | null;
  has_scheduled_changes?: boolean;
  schedule_change_at?: "now" | "cycle_end" | null;
  change_scheduled_at?: number | null;
  notes?: RzpNotes | [];
};
export type RzpPlan = {
  id: string;
  interval: number;
  period: "daily" | "weekly" | "monthly" | "yearly";
  item: { amount: number; currency: Currency; active?: boolean };
};
export type RzpPayment = {
  id: string;
  order_id?: string | null;
  invoice_id?: string | null;
  subscription_id?: string | null;
  amount: number;
  currency: Currency;
  status: string;
  refund_status?: string | null;
  amount_refunded?: number | null;
  method?: string;
  created_at?: number;
  notes?: RzpNotes | [];
  error_description?: string | null;
};
export type RzpInvoice = {
  id: string;
  status: string;
  amount?: number;
  currency?: Currency;
  order_id?: string | null;
  payment_id?: string | null;
  subscription_id?: string | null;
  short_url?: string | null;
};
export type RzpRefund = {
  id: string;
  payment_id: string;
  amount: number;
  status: string;
  created_at?: number;
  notes?: unknown;
};
export type RzpList<T> = { items: T[] };
/** Razorpay returns `[]` for empty notes. */
export const notesOf = (n: RzpNotes | [] | undefined): RzpNotes =>
  n && !Array.isArray(n) ? n : {};
export const fromUnix = (s?: number | null) => (s ? new Date(s * 1000) : null);
