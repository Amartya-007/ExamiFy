// Renders sample receipt PDFs for visual review: node scripts/receipt-samples.mts [outDir]
// Uses fixed fixtures only; no database or network access.
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildReceipt, type PaymentRow } from "../lib/billing/receipt.ts";
import { renderReceiptPdf } from "../lib/billing/receipt-pdf.ts";

const business = {
  name: "Examify",
  support_email: "support@examify.app",
  website_url: "https://examify-omil.vercel.app",
};
const base: PaymentRow = {
  id: "pay_ExampleReceipt01",
  kind: "plan",
  product_id: "pro_month",
  amount: 44900,
  currency: "INR",
  credits: 600,
  status: "captured",
  method: "upi",
  razorpay_order_id: null,
  razorpay_subscription_id: "sub_ExampleReceipt01",
  receipt_no: 42,
  invoice_id: "inv_ExampleReceipt01",
  receipt_url: null,
  razorpay_invoice_url: "https://example.com/receipts/sample",
  refunded_amount: 0,
  captured_at: "2026-11-29T13:34:12Z",
  created_at: "2026-11-29T13:34:12Z",
  receipt_snapshot: {
    receipt_no: 42,
    description: "Pro monthly subscription",
    product_id: "pro_month",
    kind: "plan",
    credits: 600,
    amount_minor: 44900,
    currency: "INR",
    payment_id: "pay_ExampleReceipt01",
    subscription_id: "sub_ExampleReceipt01",
    invoice_id: "inv_ExampleReceipt01",
    payment_method: "upi",
    payment_at: "2026-11-29T13:34:12Z",
    customer: { name: "Sample Customer", email: "customer@example.com" },
    business,
  },
};
const pack = (over: Partial<PaymentRow>, snap: Record<string, unknown> = {}): PaymentRow => ({
  ...base,
  kind: "pack",
  product_id: "starter",
  amount: 9900,
  credits: 120,
  method: "card",
  razorpay_order_id: "order_ExampleReceipt01",
  razorpay_subscription_id: null,
  invoice_id: null,
  razorpay_invoice_url: null,
  ...over,
  receipt_snapshot: {
    ...base.receipt_snapshot!,
    description: "Starter credit pack",
    product_id: "starter",
    kind: "pack",
    credits: 120,
    amount_minor: 9900,
    order_id: "order_ExampleReceipt01",
    subscription_id: null,
    invoice_id: null,
    payment_method: "card",
    ...snap,
  },
});

const samples: Record<string, PaymentRow> = {
  "1-subscription-inr": base,
  "2-credit-pack-inr": pack({}),
  "3-partially-refunded": pack({ refunded_amount: 3000 }),
  "4-fully-refunded": { ...base, status: "refunded", refunded_amount: 44900 },
  "5-usd-yearly": {
    ...base,
    product_id: "pro_year",
    amount: 5000,
    currency: "USD",
    credits: 7200,
    method: "card",
    receipt_snapshot: {
      ...base.receipt_snapshot!,
      description: "Pro yearly subscription",
      product_id: "pro_year",
      credits: 7200,
      amount_minor: 5000,
      currency: "USD",
      payment_method: "card",
    },
  },
  "6-no-customer": pack(
    {},
    { customer: undefined, business: { name: "Examify", website_url: business.website_url } },
  ),
  "7-long-values": pack(
    {},
    {
      description:
        "Plus credit pack purchased for the Bengaluru engineering interview preparation cohort, autumn intake",
      payment_id: "pay_" + "example".repeat(9),
      order_id: "order_" + "example".repeat(9),
      customer: {
        name: "Venkatanarasimharajuvaripeta Subrahmanya Lakshminarasimha Chakravarthy",
        email:
          "venkatanarasimharajuvaripeta.subrahmanya.chakravarthy@a-very-long-company-domain.example.com",
      },
    },
  ),
  "8-historical-incomplete": {
    ...pack({
      id: "pay_old",
      product_id: "try",
      amount: 100,
      credits: 10,
      method: null,
      razorpay_order_id: "order_old",
    }),
    receipt_no: null,
    receipt_snapshot: null,
  },
};

const out = process.argv[2] ?? join(tmpdir(), "examify-receipts");
await mkdir(out, { recursive: true });
for (const [name, row] of Object.entries(samples)) {
  const receipt = buildReceipt(row, row.receipt_no ?? 8, business);
  await writeFile(join(out, `${name}.pdf`), Buffer.from(await renderReceiptPdf(receipt)));
}
console.log(`Wrote ${Object.keys(samples).length} receipts to ${out}`);
