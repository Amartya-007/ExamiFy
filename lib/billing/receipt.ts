import { privilegedDb } from "../db";
import { planById, packById, receiptBusiness } from "./config";

// Receipt data. Historical values come from the snapshot stored at payment time; current prices are
// never used. Optional values are left out rather than shown empty. Rendering lives elsewhere
// (receipt-pdf.ts and the receipt page), so both always show the same information.

type Snapshot = {
  receipt_no?: number;
  description?: string;
  product_name?: string;
  product_id?: string;
  kind?: "pack" | "plan";
  credits?: number;
  amount_minor?: number;
  currency?: "INR" | "USD";
  payment_id?: string;
  order_id?: string | null;
  subscription_id?: string | null;
  invoice_id?: string | null;
  payment_method?: string | null;
  payment_at?: string | null;
  customer?: { name?: string; email?: string };
  business?: { name?: string; support_email?: string; website_url?: string };
};

export type PaymentRow = {
  id: string;
  kind: "pack" | "plan";
  product_id: string;
  amount: number;
  currency: "INR" | "USD";
  credits: number | null;
  status: "captured" | "refunded";
  method: string | null;
  razorpay_order_id: string | null;
  razorpay_subscription_id: string | null;
  receipt_no: number | null;
  invoice_id: string | null;
  receipt_url: string | null;
  razorpay_invoice_url: string | null;
  receipt_snapshot: Snapshot | null;
  refunded_amount: number | null;
  captured_at: string | null;
  created_at: string;
};

export type ReceiptStatus = "paid" | "partially_refunded" | "refunded";

export type Receipt = {
  number: string;
  filename: string;
  status: ReceiptStatus;
  statusLabel: string;
  currency: "INR" | "USD";
  /** Long date for the header, e.g. "29 November 2026". */
  dateLabel: string | null;
  /** Date and time with an explicit timezone, e.g. "29 Nov 2026, 7:04 PM IST". */
  dateTimeLabel: string | null;
  method: string | null;
  total: string;
  /** Set only when something was refunded. */
  refunded: string | null;
  net: string | null;
  customer: { name: string | null; email: string | null } | null;
  item: {
    description: string;
    detail: string | null;
    credits: number | null;
    quantity: 1;
    amount: string;
  };
  references: { label: string; value: string }[];
  invoiceUrl: string | null;
  business: {
    name: string;
    websiteUrl: string | null;
    websiteLabel: string | null;
    supportEmail: string | null;
  };
};

// Receipts use one timezone so every copy of a receipt reads the same.
const TIME_ZONE = "Asia/Kolkata";
const TIME_ZONE_LABEL = "IST";

const METHODS: Record<string, string> = {
  card: "Card",
  upi: "UPI",
  netbanking: "Net banking",
  wallet: "Wallet",
  emi: "EMI",
  paylater: "Pay later",
  bank_transfer: "Bank transfer",
};
const methodLabel = (m: string | null | undefined) =>
  m ? (METHODS[m.toLowerCase()] ?? m.charAt(0).toUpperCase() + m.slice(1)) : null;

const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const httpsUrl = (v: unknown) => (typeof v === "string" && /^https:\/\//.test(v) ? v : null);

export function formatReceiptMoney(minor: number, currency: "INR" | "USD") {
  return new Intl.NumberFormat(currency === "INR" ? "en-IN" : "en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(minor / 100);
}

function dates(iso: string | null) {
  const at = iso ? new Date(iso) : null;
  if (!at || Number.isNaN(at.getTime())) return { dateLabel: null, dateTimeLabel: null };
  const part = (locale: string, o: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, { timeZone: TIME_ZONE, ...o }).format(at);
  return {
    dateLabel: part("en-GB", { day: "numeric", month: "long", year: "numeric" }),
    dateTimeLabel: `${part("en-GB", { day: "numeric", month: "short", year: "numeric" })}, ${part("en-US", { hour: "numeric", minute: "2-digit", hour12: true })} ${TIME_ZONE_LABEL}`,
  };
}

/** Pure: turns a stored payment into the receipt both the PDF and the web page render. */
export function buildReceipt(
  p: PaymentRow,
  receiptNo: number,
  current = receiptBusiness(),
): Receipt {
  const s = (p.receipt_snapshot ?? {}) as Snapshot;
  const currency = s.currency ?? p.currency;
  const money = (minor: number) => formatReceiptMoney(minor, currency);
  const number = `EXM-${String(s.receipt_no ?? receiptNo).padStart(6, "0")}`;
  const amount = s.amount_minor ?? p.amount;
  // A fully refunded payment from before refunds were itemised refunded its whole amount.
  const refundedMinor = Math.min(
    amount,
    p.status === "refunded" ? p.refunded_amount || amount : (p.refunded_amount ?? 0),
  );
  const status: ReceiptStatus =
    p.status === "refunded" || refundedMinor >= amount
      ? "refunded"
      : refundedMinor > 0
        ? "partially_refunded"
        : "paid";
  const kind = s.kind ?? p.kind;
  const productId = s.product_id ?? p.product_id;
  const interval = kind === "plan" ? planById(productId)?.interval : undefined;
  const credits = typeof (s.credits ?? p.credits) === "number" ? (s.credits ?? p.credits)! : null;
  const name = text(s.customer?.name);
  const email = text(s.customer?.email);
  const website =
    httpsUrl(s.business?.website_url) ??
    text(s.business?.website_url) ??
    current.website_url ??
    null;
  const ref = (label: string, value: unknown) =>
    text(value) ? [{ label, value: text(value)! }] : [];

  return {
    number,
    filename: `Examify-Receipt-${number.replace(/[^a-zA-Z0-9_-]/g, "_")}.pdf`,
    status,
    statusLabel: { paid: "Paid", partially_refunded: "Partially refunded", refunded: "Refunded" }[
      status
    ],
    currency,
    ...dates(s.payment_at ?? p.captured_at ?? p.created_at),
    method: methodLabel(s.payment_method ?? p.method),
    total: money(amount),
    refunded: refundedMinor > 0 ? money(refundedMinor) : null,
    net: refundedMinor > 0 ? money(amount - refundedMinor) : null,
    customer: name || email ? { name, email } : null,
    item: {
      description:
        s.description ??
        s.product_name ??
        (kind === "pack" ? packById(productId)?.name : planById(productId)?.name) ??
        productId,
      detail:
        interval === "month"
          ? "Billed monthly"
          : interval === "year"
            ? "Billed yearly"
            : kind === "pack"
              ? "One-time credit pack"
              : null,
      credits,
      quantity: 1,
      amount: money(amount),
    },
    references: [
      ...ref("Payment ID", s.payment_id ?? p.id),
      ...ref("Order ID", s.order_id ?? p.razorpay_order_id),
      ...ref("Subscription ID", s.subscription_id ?? p.razorpay_subscription_id),
      ...ref("Razorpay invoice ID", s.invoice_id ?? p.invoice_id),
    ],
    invoiceUrl: httpsUrl(p.razorpay_invoice_url ?? p.receipt_url),
    business: {
      name: text(s.business?.name) ?? current.name,
      websiteUrl: website,
      websiteLabel: website ? website.replace(/^https?:\/\//, "").replace(/\/$/, "") : null,
      supportEmail: text(s.business?.support_email) ?? current.support_email ?? null,
    },
  };
}

export async function receiptFor(ownerId: string, id: string): Promise<Receipt | null> {
  const { data: p, error } = await privilegedDb()
    .from("payments")
    .select(
      "id, kind, product_id, amount, currency, credits, status, method, razorpay_order_id, razorpay_subscription_id, receipt_no, invoice_id, receipt_url, razorpay_invoice_url, receipt_snapshot, refunded_amount, captured_at, created_at",
    )
    .eq("id", id)
    .eq("owner_id", ownerId)
    .in("status", ["captured", "refunded"])
    .maybeSingle();
  if (error) throw error;
  if (!p) return null;

  let receiptNo = p.receipt_no;
  if (receiptNo == null) {
    const { data, error: receiptError } = await privilegedDb().rpc("ensure_payment_receipt", {
      p_owner: ownerId,
      p_payment_id: id,
    });
    if (receiptError) throw receiptError;
    receiptNo = data == null ? null : Number(data);
  }
  if (receiptNo == null) return null;
  return buildReceipt(p as PaymentRow, receiptNo);
}
