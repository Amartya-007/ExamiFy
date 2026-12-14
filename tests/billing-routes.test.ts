import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import test from "node:test";
import { migratedDb } from "./billing-test-db";
import nextHeaders from "next/headers";

process.env.RAZORPAY_KEY_ID = "rzp_test_x";
process.env.RAZORPAY_KEY_SECRET = "key_secret";
process.env.RAZORPAY_WEBHOOK_SECRET = "hook_secret";
process.env.NEXT_PUBLIC_SUPABASE_URL = "http://db.test";
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "publishable";
process.env.SUPABASE_SECRET_KEY = "service";
process.env.APP_URL = "http://app.test";
process.env.NEXT_PUBLIC_SITE_URL = "https://receipts.example.test";
process.env.NEXT_PUBLIC_BILLING_SUPPORT_EMAIL = "help@example.test";

type Call = { method: string; url: URL; body: unknown };
type Reply = unknown | ((call: Call) => unknown);

// Fakes Razorpay and PostgREST. Routes are "METHOD host/path" prefixes; unmatched calls fail the test.
function fakeNetwork(routes: Record<string, Reply>) {
  // Settlement fixtures exercise independent business idempotency after a successful claim.
  routes = {
    "POST db.test/rest/v1/rpc/claim_billing_event": "claimed",
    "PATCH db.test/rest/v1/webhook_events": { id: "synthetic" },
    ...routes,
  };
  const calls: Call[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = typeof input === "string" || input instanceof URL ? null : input;
    const url = new URL(request?.url ?? input.toString());
    const method = init?.method ?? request?.method ?? "GET";
    const rawBody =
      typeof init?.body === "string" ? init.body : request ? await request.clone().text() : "";
    const body = rawBody ? JSON.parse(rawBody) : undefined;
    const call = { method, url, body };
    calls.push(call);
    const key = Object.keys(routes)
      .filter((k) => `${method} ${url.host}${url.pathname}`.startsWith(k))
      .sort((a, b) => b.length - a.length)[0];
    if (!key) throw new Error(`Unexpected request ${method} ${url}`);
    const reply = routes[key];
    const value = typeof reply === "function" ? await (reply as (c: Call) => unknown)(call) : reply;
    if (value instanceof Response) return value;
    return Response.json(value);
  }) as typeof fetch;
  return calls;
}

const rpcCalls = (calls: Call[], name: string) =>
  calls.filter((c) => c.url.host === "db.test" && c.url.pathname === `/rest/v1/rpc/${name}`);

async function webhook(body: unknown, opts: { secret?: string; eventId?: string } = {}) {
  const { POST } = await import("../app/api/billing/webhook/route");
  const raw = JSON.stringify(body);
  const headers: Record<string, string> = {
    "x-razorpay-signature": createHmac("sha256", opts.secret ?? "hook_secret")
      .update(raw)
      .digest("hex"),
  };
  if (opts.eventId) headers["x-razorpay-event-id"] = opts.eventId;
  return POST(
    new Request("http://app.test/api/billing/webhook", { method: "POST", body: raw, headers }),
  );
}

const owner = "11111111-1111-4111-8111-111111111111";
const ourOrder = {
  id: "order_1",
  amount: 9900,
  currency: "INR",
  status: "paid",
  notes: { uid: owner, productId: "starter", kind: "pack" },
};
const capturedPack = {
  id: "pay_1",
  order_id: "order_1",
  amount: 9900,
  currency: "INR",
  status: "captured",
};
const realFetch = globalThis.fetch;
const quiet = console.error;
test.beforeEach(() => {
  console.error = () => {};
});
test.afterEach(() => {
  globalThis.fetch = realFetch;
  console.error = quiet;
});

test("a browser opens the receipt preview and its owner can request a named PDF", async (t) => {
  const { GET } = await import("../app/api/billing/receipts/[id]/route");
  const jar: { name: string; value: string }[] = [];
  t.mock.method(nextHeaders, "cookies", async () => ({ getAll: () => jar, set() {} }));
  const read = (id: string, accept = "application/pdf", search = "") =>
    GET(
      new Request("http://app.test/api/billing/receipts/" + id + search, { headers: { accept } }),
      {
        params: Promise.resolve({ id }),
      },
    );
  const calls = fakeNetwork({
    "GET db.test/auth/v1/user": { id: owner },
    "GET db.test/rest/v1/account_access": {role:"user",status:"active",permissions:[]},
    "GET db.test/rest/v1/billing_accounts": { role: "user", status: "active" },
    "GET db.test/rest/v1/payments": ({ url }: Call) =>
      url.searchParams.get("id") === "eq.pay_1" &&
      url.searchParams.get("owner_id") === `eq.${owner}`
        ? {
            id: "pay_1",
            product_id: "try",
            kind: "pack",
            credits: 10,
            amount: 100,
            currency: "INR",
            status: "captured",
            receipt_no: 1,
            created_at: "2026-11-27T12:00:00Z",
            receipt_snapshot: {
              receipt_no: 1,
              description: "Historic Starter pack",
              product_name: "Starter at purchase",
              product_id: "starter",
              kind: "pack",
              credits: 10,
              amount_minor: 100,
              currency: "INR",
              payment_id: "pay_1",
              payment_at: "2026-11-27T12:00:00Z",
              customer: { name: "Buyer at purchase", email: "buyer@example.test" },
            },
            razorpay_invoice_url: "https://rzp.io/i/issued",
            refunded_amount: 25,
          }
        : null,
  });
  const { receiptFor } = await import("../lib/billing/receipt");
  const historical = await receiptFor(owner, "pay_1");
  assert.equal(await receiptFor("22222222-2222-4222-8222-222222222222", "pay_1"), null);
  assert.ok(historical);
  assert.equal(historical.item.description, "Historic Starter pack");
  assert.equal(historical.customer?.name, "Buyer at purchase");
  assert.equal(historical.customer?.email, "buyer@example.test");
  assert.equal(historical.status, "partially_refunded");
  assert.equal(historical.statusLabel, "Partially refunded");
  assert.equal(historical.invoiceUrl, "https://rzp.io/i/issued");
  const preview = await read("pay_1", "text/html");
  assert.equal(preview.status, 307);
  assert.equal(preview.headers.get("location"), "/billing/receipts/pay_1");
  const signedOut = await read("pay_1");
  assert.equal(signedOut.status, 401);
  assert.equal((await read("pay_1", "text/html", "?print=1")).status, 401);
  assert.equal(signedOut.headers.get("content-disposition"), null);
  const session = {
    access_token: "test-session",
    refresh_token: "test-refresh",
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: { id: owner },
  };
  jar.push({
    name: "sb-db-auth-token",
    value: "base64-" + Buffer.from(JSON.stringify(session)).toString("base64url"),
  });
  assert.equal((await read("missing")).status, 404);
  assert.equal((await read("missing", "text/html", "?print=1")).status, 404);
  const print = await read("pay_1", "text/html", "?print=1");
  assert.equal(print.status, 200);
  assert.equal(print.headers.get("content-type"), "application/pdf");
  assert.equal(
    print.headers.get("content-disposition"),
    'inline; filename="Examify-Receipt-EXM-000001.pdf"',
  );
  assert.equal(print.headers.get("cache-control"), "private, no-store");
  assert.equal(
    Buffer.from(await print.arrayBuffer())
      .subarray(0, 5)
      .toString(),
    "%PDF-",
  );
  const response = await read("pay_1");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/pdf");
  assert.equal(
    response.headers.get("content-disposition"),
    'attachment; filename="Examify-Receipt-EXM-000001.pdf"',
  );
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(
    Buffer.from(await response.arrayBuffer())
      .subarray(0, 5)
      .toString(),
    "%PDF-",
  );
  const query = calls.findLast((call) => call.url.pathname === "/rest/v1/payments")!.url
    .searchParams;
  assert.equal(query.get("owner_id"), "eq." + owner);
  assert.equal(query.get("status"), "in.(captured,refunded)");
});

test("an incomplete historical receipt gets a permanent number without invented product or tax details", async () => {
  const { receiptFor } = await import("../lib/billing/receipt");
  fakeNetwork({
    "GET db.test/rest/v1/payments": {
      id: "pay_old",
      kind: "pack",
      product_id: "try",
      amount: 100,
      currency: "INR",
      credits: 10,
      status: "captured",
      method: null,
      razorpay_order_id: "order_old",
      razorpay_subscription_id: null,
      receipt_no: null,
      invoice_id: null,
      receipt_url: null,
      razorpay_invoice_url: null,
      receipt_snapshot: null,
      refunded_amount: 0,
      captured_at: "2026-11-27T12:00:00Z",
      created_at: "2026-11-27T12:00:00Z",
    },
    "POST db.test/rest/v1/rpc/ensure_payment_receipt": 8,
  });
  const receipt = await receiptFor(owner, "pay_old");
  assert.equal(receipt?.number, "EXM-000008");
  // Incomplete snapshot: falls back to the product name from config ("Try one").
  assert.ok(receipt?.item.description === "Try one" || receipt?.item.description === "try");
  // No tax, GST, address or registration fields must appear in references.
  assert.equal(
    receipt?.references.some(({ label }) => /tax|GST|address/i.test(label)),
    false,
  );
});

test("Standard Checkout binds the price, order, signature and captured payment to the account", async (t) => {
  const checkout = await import("../app/api/billing/checkout/route");
  const verify = await import("../app/api/billing/verify/route");
  const post = (body: unknown) =>
    new Request("http://app.test/api/billing", { method: "POST", body: JSON.stringify(body) });
  const pack = { kind: "pack", productId: "starter", currency: "INR" };
  const jar: { name: string; value: string }[] = [];
  t.mock.method(nextHeaders, "cookies", async () => ({ getAll: () => jar, set() {} }));
  const charge = {
    razorpay_payment_id: capturedPack.id,
    razorpay_order_id: ourOrder.id,
    razorpay_signature: createHmac("sha256", "key_secret").update("order_1|pay_1").digest("hex"),
  };
  let orderStatus = 200;
  const calls = fakeNetwork({
    "POST api.razorpay.com/v1/orders": () =>
      orderStatus === 200 ? ourOrder : new Response(null, {status: orderStatus}),
    "GET db.test/auth/v1/user": { id: owner, email: "buyer@example.test" },
    "GET db.test/rest/v1/account_access": {role:"user",status:"active",permissions:[]},
    "GET db.test/rest/v1/billing_accounts": {
      owner_id: owner,
      role: "user",
      status: "active",
      plan: "free",
    },
    "GET db.test/rest/v1/profiles": { name: "Buyer" },
    "POST db.test/rest/v1/rpc/claim_pack_checkout": true,
    "POST db.test/rest/v1/rpc/finish_pack_checkout": true,
    "GET db.test/rest/v1/payments": null,
    "GET api.razorpay.com/v1/payments/pay_1": capturedPack,
    "GET api.razorpay.com/v1/orders/order_1": ourOrder,
    "POST db.test/rest/v1/rpc/apply_payment": true,
    "POST db.test/rest/v1/rpc/ai_credit_balance": 140,
  });
  assert.equal((await checkout.POST(post(pack))).status, 401);
  assert.equal((await verify.POST(post(charge))).status, 401);
  const session = {
    access_token: "test-session",
    refresh_token: "test-refresh",
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: { id: owner },
  };
  jar.push({
    name: "sb-db-auth-token",
    value: "base64-" + Buffer.from(JSON.stringify(session)).toString("base64url"),
  });
  const orders = () => calls.filter(c=>c.method==="POST" && c.url.pathname==="/v1/orders");
  assert.equal((await checkout.POST(post({ ...pack, amount: 99 }))).status, 400);
  assert.equal(orders().length, 0);
  const created = await checkout.POST(post(pack));
  assert.equal(created.status, 200);
  assert.equal((await created.json()).order_id, ourOrder.id);
  const data = orders()[0].body as typeof ourOrder & { receipt: string };
  assert.equal(data.amount, 9900);
  assert.equal(data.currency, "INR");
  assert.deepEqual(data.notes, { ...ourOrder.notes, checkoutId: data.receipt });
  assert.ok(data.receipt.length > 0 && data.receipt.length <= 40);
  for (const statusCode of [401, 503]) {
    orderStatus = statusCode;
    assert.equal((await checkout.POST(post(pack))).status, statusCode === 401 ? 500 : 503);
  }
  assert.equal(orders().length,3);
  assert.equal(rpcCalls(calls,"finish_pack_checkout").length,3);
  for (const invalid of [
    { ...charge, razorpay_signature: undefined },
    { ...charge, razorpay_order_id: undefined },
    { ...charge, razorpay_signature: "0".repeat(64) },
  ]) {
    assert.equal((await verify.POST(post(invalid))).status, 400);
  }
  assert.equal(rpcCalls(calls, "apply_payment").length, 0);
  const verified = await verify.POST(post(charge));
  assert.equal(verified.status, 200);
  assert.equal((await verified.json()).settled, true);
  assert.equal(rpcCalls(calls, "apply_payment").length, 1);
});

test("a future-dated subscription's card check is shown as scheduled, records the subscription and grants nothing", async (t) => {
  const verify = await import("../app/api/billing/verify/route");
  const jar = [
    {
      name: "sb-db-auth-token",
      value:
        "base64-" +
        Buffer.from(
          JSON.stringify({
            access_token: "test-session",
            refresh_token: "test-refresh",
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            user: { id: owner },
          }),
        ).toString("base64url"),
    },
  ];
  t.mock.method(nextHeaders, "cookies", async () => ({ getAll: () => jar, set() {} }));
  const startAt = 1_798_396_200; // 27 Dec 2026, when the cancelled plan's paid period ends
  const sub = {
    id: "sub_later",
    plan_id: "plan_m",
    status: "authenticated",
    start_at: startAt,
    notes: { uid: owner, productId: "pro_month" },
  };
  const subRow = {
    owner_id: owner,
    product_id: "pro_month",
    currency: "INR",
    razorpay_id: "sub_later",
  };
  const calls = fakeNetwork({
    "GET db.test/auth/v1/user": { id: owner, email: "buyer@example.test" },
    "GET db.test/rest/v1/account_access": {role:"user",status:"active",permissions:[]},
    "GET db.test/rest/v1/billing_accounts": {
      owner_id: owner,
      role: "user",
      status: "active",
      plan: "pro_month",
    },
    // Razorpay's ₹5 mandate check: authorized, no order and no invoice.
    "GET api.razorpay.com/v1/payments/pay_auth": {
      id: "pay_auth",
      amount: 500,
      currency: "INR",
      status: "authorized",
    },
    "GET api.razorpay.com/v1/subscriptions/sub_later": sub,
    "GET db.test/rest/v1/subscriptions": ({ url }: Call) =>
      url.searchParams.get("owner_id") === `eq.${owner}` ? { id: "row_1" } : subRow,
    "POST db.test/rest/v1/rpc/sync_subscription": true,
    "POST db.test/rest/v1/rpc/ai_credit_balance": 20,
  });
  const body = (signature: string, subscription = "sub_later") =>
    new Request("http://app.test/api/billing/verify", {
      method: "POST",
      body: JSON.stringify({
        razorpay_payment_id: "pay_auth",
        razorpay_subscription_id: subscription,
        razorpay_signature: signature,
      }),
    });
  const signed = createHmac("sha256", "key_secret").update("pay_auth|sub_later").digest("hex");
  const res = await verify.POST(body(signed));
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.settled, false);
  assert.equal(json.startsAt, new Date(startAt * 1000).toISOString());
  const synced = rpcCalls(calls, "sync_subscription").map((c) => c.body as Record<string, unknown>);
  assert.deepEqual(
    synced.map((b) => [b.p_razorpay_id, b.p_status]),
    [["sub_later", "authenticated"]],
  );
  assert.equal(rpcCalls(calls, "apply_payment").length, 0, "no credits for a card check");
  // A forged signature never reaches the subscription.
  assert.equal((await verify.POST(body("0".repeat(64)))).status, 400);
  assert.equal(rpcCalls(calls, "sync_subscription").length, 1);
});

test("subscription checkout checks the configured Razorpay plan before showing its price", async (t) => {
  const checkout = await import("../app/api/billing/checkout/route");
  const previousPlan = process.env.RAZORPAY_PLAN_PRO_MONTH;
  process.env.RAZORPAY_PLAN_PRO_MONTH = "plan_month_inr";
  t.after(() => {
    if (previousPlan === undefined) delete process.env.RAZORPAY_PLAN_PRO_MONTH;
    else process.env.RAZORPAY_PLAN_PRO_MONTH = previousPlan;
  });
  const jar: { name: string; value: string }[] = [];
  t.mock.method(nextHeaders, "cookies", async () => ({ getAll: () => jar, set() {} }));
  jar.push({
    name: "sb-db-auth-token",
    value:
      "base64-" +
      Buffer.from(
        JSON.stringify({
          access_token: "test-session",
          refresh_token: "test-refresh",
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          user: { id: owner },
        }),
      ).toString("base64url"),
  });
  let planAmount = 44900;
  const calls = fakeNetwork({
    "GET db.test/auth/v1/user": { id: owner, email: "buyer@example.test" },
    "GET db.test/rest/v1/account_access": {role:"user",status:"active",permissions:[]},
    "GET db.test/rest/v1/billing_accounts": {
      owner_id: owner,
      role: "user",
      status: "active",
      plan: "free",
    },
    "GET db.test/rest/v1/profiles": { name: "Buyer" },
    "GET api.razorpay.com/v1/plans/plan_month_inr": () => ({
      id: "plan_month_inr",
      period: "monthly",
      interval: 1,
      item: { amount: planAmount, currency: "INR", active: true },
    }),
    "POST db.test/rest/v1/rpc/claim_subscription_slot": { state: "new", id: "slot_1" },
    "POST api.razorpay.com/v1/subscriptions": {
      id: "sub_created",
      plan_id: "plan_month_inr",
      status: "created",
    },
    "POST db.test/rest/v1/rpc/finish_subscription_slot": true,
  });
  const post = () =>
    checkout.POST(
      new Request("http://app.test/api/billing/checkout", {
        method: "POST",
        body: JSON.stringify({ kind: "plan", productId: "pro_month", currency: "INR" }),
      }),
    );

  const valid = await post();
  assert.equal(valid.status, 200);
  assert.equal((await valid.json()).amount, 44900);
  assert.equal(calls.filter((call) => call.url.pathname === "/v1/subscriptions").length, 1);

  planAmount = 1;
  const mismatch = await post();
  assert.equal(mismatch.status, 503);
  assert.equal(
    calls.filter((call) => call.url.pathname === "/rest/v1/rpc/claim_subscription_slot").length,
    1,
  );
});

test("admin reconciliation rejects a regular account before starting the provider job", async (t) => {
  const { POST } = await import("../app/api/admin/reconcile/route");
  const jar: { name: string; value: string }[] = [];
  t.mock.method(nextHeaders, "cookies", async () => ({ getAll: () => jar, set() {} }));
  jar.push({
    name: "sb-db-auth-token",
    value:
      "base64-" +
      Buffer.from(
        JSON.stringify({
          access_token: "test-session",
          refresh_token: "test-refresh",
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          user: { id: owner },
        }),
      ).toString("base64url"),
  });
  const calls = fakeNetwork({
    "GET db.test/auth/v1/user": { id: owner, email: "buyer@example.test" },
    "GET db.test/rest/v1/account_access": {role:"user",status:"active",permissions:[]},
    "GET db.test/rest/v1/billing_accounts": {
      owner_id: owner,
      role: "user",
      status: "active",
      plan: "free",
    },
  });
  const response = await POST(
    new Request("http://app.test/api/admin/reconcile", {
      method: "POST",
      body: JSON.stringify({ days: 90 }),
    }),
  );
  assert.equal(response.status, 404);
  assert.equal(rpcCalls(calls, "claim_billing_job").length, 0);
});

test("admin payment history forwards currency and inclusive calendar date filters", async (t) => {
  const { GET } = await import("../app/api/admin/payments/route");
  const jar: { name: string; value: string }[] = [];
  t.mock.method(nextHeaders, "cookies", async () => ({ getAll: () => jar, set() {} }));
  jar.push({
    name: "sb-db-auth-token",
    value:
      "base64-" +
      Buffer.from(
        JSON.stringify({
          access_token: "test-session",
          refresh_token: "test-refresh",
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          user: { id: owner },
        }),
      ).toString("base64url"),
  });
  const calls = fakeNetwork({
    "GET db.test/auth/v1/user": { id: owner, email: "admin@example.test" },
    "GET db.test/rest/v1/account_access": {role:"admin",status:"active",permissions:["admin.access","payments.view"]},
    "GET db.test/rest/v1/billing_accounts": {
      owner_id: owner,
      role: "admin",
      status: "active",
      plan: "free",
    },
    "POST db.test/rest/v1/rpc/admin_payments": [],
  });
  const response = await GET(
    new Request(
      "http://app.test/api/admin/payments?status=captured&currency=USD&from=2026-01-02&to=2026-01-03&q=pay&page=2&pageSize=25",
    ),
  );
  assert.equal(response.status, 200);
  assert.deepEqual(rpcCalls(calls, "admin_payments")[0].body, {
    p_status: "captured",
    p_q: "pay",
    p_currency: "USD",
    p_from: "2026-01-02T00:00:00.000Z",
    p_to: "2026-01-04T00:00:00.000Z",
    p_limit: 25,
    p_offset: 25,
  });
});

test("webhook: a forged signature is rejected", async () => {
  fakeNetwork({});
  assert.equal(
    (await webhook({ event: "payment.captured", payload: {} }, { secret: "wrong" })).status,
    400,
  );
});

test("webhook: valid events that are unused or not ours are acknowledged with 2xx", async () => {
  const calls = fakeNetwork({
    "GET api.razorpay.com/v1/orders/order_x": {
      ...ourOrder,
      id: "order_x",
      notes: { app: "other" },
    },
  });
  for (const event of [
    "order.paid",
    "invoice.expired",
    "payment.authorized",
    "payment.dispute.created",
  ])
    assert.equal((await webhook({ event, payload: {} })).status, 200, event);
  // A captured payment for an order another integration created on the same account.
  const res = await webhook({
    event: "payment.captured",
    payload: { payment: { entity: { ...capturedPack, order_id: "order_x" } } },
  });
  assert.equal(res.status, 200);
  assert.equal(rpcCalls(calls, "apply_payment").length, 0);
  const completed = calls.find((c) => c.method === "PATCH")?.body as {
    processed_at: string;
    error: null;
  };
  assert.ok(completed.processed_at);
  assert.equal(completed.error, null);
  // A permanent provider rejection (e.g. a payment Razorpay no longer has) is not retried.
  fakeNetwork({ "GET api.razorpay.com/v1/orders/": new Response("{}", { status: 400 }) });
  assert.equal(
    (await webhook({ event: "payment.captured", payload: { payment: { entity: capturedPack } } }))
      .status,
    200,
  );
});

for (const event of ["payment.captured", "subscription.charged"]) {
  test(`webhook: ${event} mismatch stays unprocessed for review`, async () => {
    const calls = fakeNetwork({
      "GET api.razorpay.com/v1/orders/order_1": ourOrder,
      "GET db.test/rest/v1/subscriptions": [],
    });
    const payload = event === "payment.captured"
      ? { payment: { entity: { ...capturedPack, currency: "USD" } } }
      : {
          payment: { entity: { ...capturedPack, subscription_id: "sub_wrong" } },
          subscription: { entity: { id: "sub_expected", status: "active", plan_id: "plan_1" } },
        };
    const res = await webhook({ event, payload }, { eventId: "evt_mismatch" });
    assert.equal(res.status, 200);
    const updates = calls.filter((c) => c.method === "PATCH");
    assert.equal(updates.length, 1);
    assert.deepEqual(updates[0].body, {
      lease_token: null,
      locked_until: "-infinity",
      error: "provider_rejected",
    });
    assert.equal(rpcCalls(calls, "apply_payment").length, 0);
    assert.equal(calls.some((call) => call.url.pathname.endsWith("/subscriptions")), false);
    assert.equal(rpcCalls(calls, "sync_subscription").length, 0);
  });
}

test("reconciliation marks mismatches unsuccessful and excludes unrelated payments", async () => {
  const { runReconciliation } = await import("../lib/billing/reconcile-job");
  const calls = fakeNetwork({
    "POST db.test/rest/v1/rpc/claim_billing_job": true,
    "POST db.test/rest/v1/billing_job_runs": { id: 9 },
    "GET db.test/rest/v1/billing_job_runs": [],
    "PATCH db.test/rest/v1/billing_job_runs": {},
    "PATCH db.test/rest/v1/billing_jobs": {},
    "DELETE db.test/rest/v1/webhook_events": [],
    "GET api.razorpay.com/v1/payments": { items: [
      { ...capturedPack, currency: "USD" },
      { ...capturedPack, id: "pay_unrelated", order_id: "order_other" },
    ] },
    "GET api.razorpay.com/v1/orders/order_1": ourOrder,
    "GET api.razorpay.com/v1/orders/order_other": { ...ourOrder, id: "order_other", notes: {} },
    "GET db.test/rest/v1/payments": [],
    "GET api.razorpay.com/v1/refunds": { items: [] },
    "GET db.test/rest/v1/subscriptions": [],
  });
  const result = await runReconciliation(3);
  assert.ok("errors" in result);
  assert.equal(result.paymentsUnmatched, 1);
  assert.equal(result.creditsGranted, 0);
  assert.deepEqual(result.errors, ["payment mismatch: failed"]);
  const saved = calls.find(
    (call) => call.method === "PATCH" && call.url.pathname.endsWith("/billing_job_runs"),
  )?.body as { ok: boolean };
  assert.equal(saved.ok, false);
});

test("webhook: a provider outage answers 5xx so Razorpay retries, and the attempt is recorded", async () => {
  const calls = fakeNetwork({
    "POST db.test/rest/v1/rpc/claim_billing_event": "claimed",
    "PATCH db.test/rest/v1/webhook_events": { id: "evt_1" },
    "GET api.razorpay.com/v1/orders/": new Response("{}", { status: 503 }),
  });
  const res = await webhook(
    { event: "payment.captured", payload: { payment: { entity: capturedPack } } },
    { eventId: "evt_1" },
  );
  assert.equal(res.status, 503);
  const updates = calls.filter((c) => c.method === "PATCH");
  assert.equal(updates.length, 1);
  assert.ok((updates[0].body as { error?: string }).error, "the failure is stored");
  assert.equal((updates[0].body as { processed_at?: string }).processed_at, undefined);
});

test("webhook: an event already processed is not applied again", async () => {
  const calls = fakeNetwork({ "POST db.test/rest/v1/rpc/claim_billing_event": "duplicate" });
  const res = await webhook(
    { event: "payment.captured", payload: { payment: { entity: capturedPack } } },
    { eventId: "evt_1" },
  );
  assert.deepEqual(await res.json(), { ok: true, duplicate: true });
  assert.equal(calls.length, 1);
});

test("webhook: only a captured payment for our order at the configured price is credited", async () => {
  const calls = fakeNetwork({
    "GET api.razorpay.com/v1/orders/order_1": ourOrder,
    "POST db.test/rest/v1/rpc/apply_payment": true,
  });
  // An authorized (not yet captured) payment never earns credits.
  await webhook({
    event: "payment.captured",
    payload: { payment: { entity: { ...capturedPack, status: "authorized" } } },
  });
  assert.equal(rpcCalls(calls, "apply_payment").length, 0);
  assert.equal(
    (await webhook({ event: "payment.captured", payload: { payment: { entity: capturedPack } } }))
      .status,
    200,
  );
  const [apply] = rpcCalls(calls, "apply_payment");
  const applied = (apply.body as { p_payment: Record<string, unknown> }).p_payment;
  assert.deepEqual(applied, {
    id: "pay_1",
    owner_id: owner,
    kind: "pack",
    product_id: "starter",
    amount: 9900,
    currency: "INR",
    credits: 120,
    status: "captured",
    razorpay_order_id: "order_1",
    method: null,
    invoice_id: null,
    razorpay_invoice_url: null,
    receipt_snapshot: {
      description: "Starter credit pack",
      product_name: "Starter",
      product_id: "starter",
      kind: "pack",
      credits: 120,
      listed_price_minor: 9900,
      amount_minor: 9900,
      currency: "INR",
      payment_id: "pay_1",
      order_id: "order_1",
      subscription_id: null,
      invoice_id: null,
      payment_method: null,
      payment_status: "captured",
      payment_at: null,
      business: {
        name: "Examify",
        support_email: "help@example.test",
        website_url: "https://receipts.example.test",
      },
    },
  });
});

test("captured pack payments retain Razorpay invoice references separately", async () => {
  const calls = fakeNetwork({
    "GET api.razorpay.com/v1/orders/order_1": ourOrder,
    "GET api.razorpay.com/v1/invoices/inv_pack": {
      id: "inv_pack",
      payment_id: "pay_pack_invoice",
      order_id: "order_1",
      short_url: "https://rzp.io/i/pack",
      status: "paid",
    },
    "POST db.test/rest/v1/rpc/apply_payment": true,
  });
  const response = await webhook({
    event: "payment.captured",
    payload: {
      payment: {
        entity: { ...capturedPack, id: "pay_pack_invoice", invoice_id: "inv_pack" },
      },
    },
  });
  assert.equal(response.status, 200);
  const payment = (
    rpcCalls(calls, "apply_payment")[0].body as { p_payment: Record<string, unknown> }
  ).p_payment;
  assert.equal(payment.invoice_id, "inv_pack");
  assert.equal(payment.razorpay_invoice_url, "https://rzp.io/i/pack");
  assert.equal(
    payment.receipt_url,
    undefined,
    "the provider invoice URL is not stored as the internal receipt URL",
  );
  assert.equal((payment.receipt_snapshot as { invoice_id: string }).invoice_id, "inv_pack");
});

test("subscription settlement stores the paid Razorpay invoice without overwriting receipt fields", async () => {
  const sub = {
    id: "sub_1",
    plan_id: "plan_m",
    status: "active",
    current_end: 1_800_000_000,
    notes: { uid: owner, productId: "pro_month" },
  };
  const calls = fakeNetwork({
    "GET api.razorpay.com/v1/plans/plan_m": {
      id: "plan_m",
      interval: 1,
      period: "monthly",
      item: { amount: 44900, currency: "INR" },
    },
    "GET api.razorpay.com/v1/invoices/inv_plan": {
      id: "inv_plan",
      status: "paid",
      payment_id: "pay_plan",
      subscription_id: "sub_1",
      short_url: "https://rzp.io/i/plan",
      amount: 44900,
      currency: "INR",
    },
    "GET api.razorpay.com/v1/subscriptions/sub_1": sub,
    "GET db.test/rest/v1/subscriptions": {
      owner_id: owner,
      product_id: "pro_month",
      currency: "INR",
      razorpay_id: "sub_1",
    },
    "POST db.test/rest/v1/rpc/apply_payment": true,
    "POST db.test/rest/v1/rpc/sync_subscription": true,
  });
  const response = await webhook({
    event: "subscription.charged",
    payload: {
      subscription: { entity: sub },
      payment: {
        entity: {
          id: "pay_plan",
          invoice_id: "inv_plan",
          amount: 44900,
          currency: "INR",
          status: "captured",
          method: "card",
          created_at: 1_790_000_000,
        },
      },
    },
  });
  assert.equal(response.status, 200);
  const payment = (
    rpcCalls(calls, "apply_payment")[0].body as { p_payment: Record<string, unknown> }
  ).p_payment;
  assert.equal(payment.invoice_id, "inv_plan");
  assert.equal(payment.razorpay_invoice_url, "https://rzp.io/i/plan");
  assert.equal(payment.receipt_url, undefined);
  assert.equal(payment.razorpay_subscription_id, "sub_1");
  assert.equal((payment.receipt_snapshot as { invoice_id: string }).invoice_id, "inv_plan");
});

test("a captured subscription payment without an invoice validates against its Razorpay plan", async () => {
  const sub = {
    id: "sub_1",
    plan_id: "plan_m",
    status: "active",
    current_end: 1_800_000_000,
    notes: { uid: owner, productId: "pro_month" },
  };
  const baseRoutes = {
    "GET api.razorpay.com/v1/subscriptions/sub_1": sub,
    "GET api.razorpay.com/v1/plans/plan_m": {
      id: "plan_m",
      period: "monthly",
      interval: 1,
      item: { amount: 44900, currency: "INR", active: true },
    },
    "GET db.test/rest/v1/subscriptions": {
      owner_id: owner,
      product_id: "pro_month",
      currency: "INR",
      razorpay_id: "sub_1",
    },
    "POST db.test/rest/v1/rpc/apply_payment": true,
  };
  const calls = fakeNetwork(baseRoutes);
  const response = await webhook({
    event: "payment.captured",
    payload: {
      payment: {
        entity: {
          id: "pay_plan_no_invoice",
          subscription_id: "sub_1",
          amount: 44900,
          currency: "INR",
          status: "captured",
          method: "card",
          created_at: 1_790_000_000,
        },
      },
    },
  });
  assert.equal(response.status, 200);
  const payment = (
    rpcCalls(calls, "apply_payment")[0].body as { p_payment: Record<string, unknown> }
  ).p_payment;
  assert.equal(payment.amount, 44900);
  assert.equal(payment.invoice_id, null);
  assert.equal(payment.razorpay_invoice_url, null);

  const invalidCalls = fakeNetwork(baseRoutes);
  const invalidResponse = await webhook({
    event: "payment.captured",
    payload: {
      payment: {
        entity: {
          id: "pay_plan_underpaid",
          subscription_id: "sub_1",
          amount: 1,
          currency: "INR",
          status: "captured",
          created_at: 1_790_000_000,
        },
      },
    },
  });
  assert.equal(invalidResponse.status, 200);
  assert.equal(rpcCalls(invalidCalls, "apply_payment").length, 0);
});

test("webhook: refund conflicts stay open, missing payment records retry and unrelated refunds finish", async () => {
  const refund = { id: "rfnd_1", payment_id: capturedPack.id, amount: 100, status: "processed" };
  for (const [result, payment, reason] of [
    ["refund_mismatch", capturedPack, "provider_rejected"],
    ["unknown_payment", { ...capturedPack, currency: "USD" }, "provider_rejected"],
    ["unknown_payment", capturedPack, "retryable"],
    ["uncaptured_payment", { ...capturedPack, status: "authorized" }, "retryable"],
    ["unknown_payment", { ...capturedPack, order_id: "order_other" }, null],
  ] as const) {
    const calls = fakeNetwork({
      "POST db.test/rest/v1/rpc/apply_refund": result,
      "GET api.razorpay.com/v1/payments/pay_1": payment,
      "GET api.razorpay.com/v1/orders/order_1": ourOrder,
      "GET api.razorpay.com/v1/orders/order_other": { ...ourOrder, id: "order_other", notes: {} },
      "POST db.test/rest/v1/rpc/apply_payment": false,
    });
    const res = await webhook({ event: "refund.processed", payload: { refund: { entity: refund } } });
    assert.equal(res.status, reason === "retryable" ? 503 : 200);
    const patch = calls.find((call) => call.method === "PATCH")?.body as {
      error: string | null;
      processed_at?: string;
    };
    assert.equal(patch.error, reason);
    assert.equal("processed_at" in patch, reason === null);
    if (reason !== "retryable") assert.equal(rpcCalls(calls, "apply_payment").length, 0);
  }
});

test("webhook: failed payments and failed refunds are recorded without credits", async () => {
  const calls = fakeNetwork({
    "GET api.razorpay.com/v1/orders/order_1": ourOrder,
    "POST db.test/rest/v1/rpc/apply_payment": false,
    "POST db.test/rest/v1/rpc/apply_refund": "recorded",
  });
  await webhook({
    event: "payment.failed",
    payload: {
      payment: {
        entity: { ...capturedPack, status: "failed", error_description: "Card declined" },
      },
    },
  });
  const failed = (
    rpcCalls(calls, "apply_payment")[0].body as { p_payment: Record<string, unknown> }
  ).p_payment;
  assert.equal(failed.status, "failed");
  assert.equal(failed.failure_reason, "Card declined");
  assert.equal(
    (
      await webhook({
        event: "refund.failed",
        payload: {
          refund: {
            entity: {
              id: "rfnd_1",
              payment_id: "pay_1",
              amount: 9900,
              status: "failed",
              created_at: 1_790_000_000,
            },
          },
        },
      })
    ).status,
    200,
  );
  const refund = (rpcCalls(calls, "apply_refund")[0].body as { p_refund: Record<string, unknown> })
    .p_refund;
  assert.equal(refund.status, "failed");
  assert.ok(refund.failure_reason);
  assert.equal(refund.razorpay_created_at, new Date(1_790_000_000_000).toISOString());
});

test("webhook: subscription failures and cancellations are applied with the event time", async () => {
  const sub = {
    id: "sub_1",
    plan_id: "plan_m",
    status: "halted",
    current_end: null,
    notes: { uid: owner, productId: "pro_month" },
  };
  const calls = fakeNetwork({
    "GET db.test/rest/v1/subscriptions": {
      owner_id: owner,
      product_id: "pro_month",
      currency: "INR",
      razorpay_id: "sub_1",
    },
    "POST db.test/rest/v1/rpc/sync_subscription": true,
    "PATCH db.test/rest/v1/subscriptions": [],
  });
  for (const [event, status] of [
    ["subscription.halted", "halted"],
    ["subscription.pending", "pending"],
    ["subscription.cancelled", "cancelled"],
  ])
    assert.equal(
      (
        await webhook({
          event,
          created_at: 1_800_000_000,
          payload: { subscription: { entity: { ...sub, status } } },
        })
      ).status,
      200,
    );
  const synced = rpcCalls(calls, "sync_subscription").map((c) => c.body as Record<string, unknown>);
  assert.deepEqual(
    synced.map((b) => b.p_status),
    ["halted", "pending", "cancelled"],
  );
  assert.ok(
    synced.every((b) => b.p_event_at === new Date(1_800_000_000_000).toISOString()),
    "events are ordered by Razorpay's time",
  );
});

test("reconciliation credits missed captures, applies refunds and cancels abandoned checkouts", async () => {
  const { reconcile } = await import("../lib/billing/reconcile");
  const old = new Date(Date.now() - 2 * 86_400_000).toISOString();
  const fresh = new Date(Date.now() - 60_000).toISOString();
  const calls = fakeNetwork({
    "DELETE db.test/rest/v1/": [],
    "GET api.razorpay.com/v1/payments": {
      items: [capturedPack, { ...capturedPack, id: "pay_2", status: "authorized" }],
    },
    "GET db.test/rest/v1/payments": [],
    "GET api.razorpay.com/v1/orders/order_1": ourOrder,
    "POST db.test/rest/v1/rpc/apply_payment": true,
    "GET api.razorpay.com/v1/refunds": {
      items: [{ id: "rfnd_1", payment_id: "pay_1", amount: 3000, status: "processed" }],
    },
    "POST db.test/rest/v1/rpc/apply_refund": "recorded",
    "GET db.test/rest/v1/subscriptions": ({ url }: Call) =>
      url.searchParams.get("status") === "eq.creating"
        ? []
        : url.searchParams.get("razorpay_id")?.startsWith("eq.")
          ? {
              owner_id: owner,
              product_id: "pro_month",
              currency: "INR",
              razorpay_id: url.searchParams.get("razorpay_id")!.slice(3),
            }
          : [
              {
                razorpay_id: "sub_old",
                status: "created",
                cancel_scheduled: false,
                current_end: null,
                created_at: old,
              },
              {
                razorpay_id: "sub_new",
                status: "created",
                cancel_scheduled: false,
                current_end: null,
                created_at: fresh,
              },
            ],
    "GET api.razorpay.com/v1/subscriptions/": ({ url }: Call) => ({
      id: url.pathname.split("/").pop(),
      plan_id: "plan_m",
      status: "created",
    }),
    "POST api.razorpay.com/v1/subscriptions/sub_old/cancel": { id: "sub_old", status: "cancelled" },
    "POST db.test/rest/v1/rpc/sync_subscription": true,
    "PATCH db.test/rest/v1/subscriptions": [],
  });
  const s = await reconcile(3);
  assert.deepEqual(
    { ...s, errors: s.errors.length },
    {
      paymentsSeen: 1,
      paymentsSettled: 1,
      creditsGranted: 1,
      creditsRepaired: 0,
      paymentsUnmatched: 0,
      refundsSeen: 1,
      subscriptionsSynced: 2,
      abandonedCancelled: 1,
      cancelAnomalies: 0,
      errors: 0,
      partial: false,
    },
  );
  const cancels = calls.filter((c) => c.method === "POST" && c.url.pathname.endsWith("/cancel"));
  assert.deepEqual(
    cancels.map((c) => [c.url.pathname, c.body]),
    [["/v1/subscriptions/sub_old/cancel", { cancel_at_cycle_end: false }]],
  );
  const statuses = rpcCalls(calls, "sync_subscription").map(
    (c) => (c.body as { p_status: string }).p_status,
  );
  assert.deepEqual(statuses, ["cancelled", "created"]);
});

test("reconciliation keeps going when one phase fails", async () => {
  const { reconcile } = await import("../lib/billing/reconcile");
  fakeNetwork({
    "DELETE db.test/rest/v1/": [],
    "GET api.razorpay.com/v1/payments": new Response("{}", { status: 503 }),
    "GET api.razorpay.com/v1/refunds": { items: [] },
    "GET db.test/rest/v1/subscriptions": [],
  });
  const s = await reconcile(3);
  assert.equal(s.errors.length, 1);
  assert.match(s.errors[0], /^payments:/);
});

test("Razorpay Checkout's script is loaded once, even for concurrent purchases, and a failed load can be retried", async () => {
  const { loadRazorpay } = await import("../components/billing/useCheckout");
  const scripts: {
    src: string;
    isConnected: boolean;
    listeners: Record<string, () => void>;
    remove(): void;
  }[] = [];
  const g = globalThis as unknown as { window: Record<string, unknown>; document: unknown };
  g.window = {};
  g.document = {
    querySelector: (sel: string) =>
      scripts.find((s) => s.isConnected && sel.includes(s.src)) ?? null,
    createElement: () => {
      const s = {
        src: "",
        async: false,
        isConnected: false,
        listeners: {} as Record<string, () => void>,
        addEventListener(ev: string, cb: () => void) {
          this.listeners[ev] = cb;
        },
        remove() {
          this.isConnected = false;
        },
      };
      return s;
    },
    body: {
      appendChild: (s: (typeof scripts)[number]) => {
        s.isConnected = true;
        scripts.push(s);
      },
    },
  };
  try {
    const a = loadRazorpay();
    const b = loadRazorpay();
    assert.equal(a, b);
    assert.equal(scripts.length, 1);
    scripts[0].listeners.error();
    await assert.rejects(a, /Couldn't load Razorpay/);
    assert.equal(scripts[0].isConnected, false, "the failed tag is removed");
    const c = loadRazorpay();
    assert.equal(scripts.length, 2);
    scripts[1].listeners.load();
    await assert.rejects(c, /Couldn't load Razorpay/);
    const d = loadRazorpay();
    g.window.Razorpay = function Razorpay() {};
    scripts[2].listeners.load();
    await d;
    await loadRazorpay();
    assert.equal(scripts.length, 3, "nothing is loaded once Razorpay is present");
  } finally {
    delete (globalThis as { window?: unknown }).window;
    delete (globalThis as { document?: unknown }).document;
  }
});

function mockDeletionSession(
  t: import("node:test").TestContext,
  authenticatedAt = Math.floor(Date.now() / 1000),
) {
  const jar: { name: string; value: string }[] = [];
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    sub: owner,
    role: "authenticated",
    aud: "authenticated",
    email: "buyer@example.test",
    iat: now,
    exp: now + 3600,
    amr: [{ method: "password", timestamp: authenticatedAt }],
  };
  const jwt = [
    Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url"),
    Buffer.from(JSON.stringify(claims)).toString("base64url"),
    "test-signature",
  ].join(".");
  jar.push({
    name: "sb-db-auth-token",
    value:
      "base64-" +
      Buffer.from(
        JSON.stringify({
          access_token: jwt,
          refresh_token: "test-refresh",
          expires_at: now + 3600,
          user: { id: owner, email: "buyer@example.test" },
        }),
      ).toString("base64url"),
  });
  t.mock.method(nextHeaders, "cookies", async () => ({ getAll: () => jar, set() {} }));
}

test("account deletion cancels active Razorpay subscriptions before removing the user", async (t) => {
  const { DELETE } = await import("../app/api/settings/account/route");
  mockDeletionSession(t);
  const subscription = { id: "sub_1", plan_id: "plan_1", status: "active" };
  const calls = fakeNetwork({
    "GET db.test/auth/v1/user": { id: owner, email: "buyer@example.test" },
    "GET db.test/auth/v1/.well-known/jwks.json": { keys: [] },
    "GET db.test/rest/v1/account_access": {role:"user",status:"active",permissions:[]},
    "GET db.test/rest/v1/billing_accounts": { status: "active", role: "user" },
    "POST db.test/rest/v1/rpc/begin_account_deletion": {
      state: "ready",
      subscription_ids: ["sub_1"],
    },
    "POST db.test/rest/v1/rpc/authorize_account_deletion": true,
    "POST db.test/rest/v1/rpc/schedule_subscription_cancel": true,
    "POST db.test/rest/v1/rpc/release_account_deletion": true,
    "GET api.razorpay.com/v1/subscriptions/sub_1": subscription,
    "POST api.razorpay.com/v1/subscriptions/sub_1/cancel": {
      ...subscription,
      status: "cancelled",
    },
    "POST db.test/auth/v1/logout": {},
    [`GET db.test/auth/v1/admin/users/${owner}`]: {
      user: { id: owner, email: "buyer@example.test" },
    },
    [`DELETE db.test/auth/v1/admin/users/${owner}`]: {},
  });
  const response = await DELETE(
    new Request("http://app.test/api/settings/account", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmEmail: "buyer@example.test" }),
    }),
  );
  assert.equal(
    response.status,
    204,
    `${await response.clone().text()} calls=${calls.map((call) => `${call.method} ${call.url.pathname}`).join(",")}`,
  );
  const cancelIndex = calls.findIndex((call) => call.url.pathname.endsWith("/sub_1/cancel"));
  const deleteIndex = calls.findIndex((call) => call.method === "DELETE");
  assert.ok(cancelIndex >= 0 && deleteIndex > cancelIndex);
  const cancelBody = calls.find((call) => call.url.pathname === "/v1/subscriptions/sub_1/cancel")
    ?.body as { cancel_at_cycle_end: boolean };
  assert.equal(cancelBody.cancel_at_cycle_end, false);

  const blockedCalls = fakeNetwork({
    "GET db.test/auth/v1/user": { id: owner, email: "buyer@example.test" },
    "GET db.test/auth/v1/.well-known/jwks.json": { keys: [] },
    "GET db.test/rest/v1/account_access": {role:"user",status:"active",permissions:[]},
    "GET db.test/rest/v1/billing_accounts": { status: "active", role: "user" },
    "POST db.test/rest/v1/rpc/begin_account_deletion": {
      state: "ready",
      subscription_ids: ["sub_1"],
    },
    "POST db.test/rest/v1/rpc/authorize_account_deletion": true,
    "POST db.test/rest/v1/rpc/schedule_subscription_cancel": true,
    "POST db.test/rest/v1/rpc/release_account_deletion": true,
    "GET api.razorpay.com/v1/subscriptions/sub_1": new Response("{}", { status: 503 }),
  });
  const blocked = await DELETE(
    new Request("http://app.test/api/settings/account", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmEmail: "buyer@example.test" }),
    }),
  );
  assert.equal(blocked.status, 503);
  assert.equal(
    blockedCalls.some((call) => call.url.pathname.startsWith("/auth/v1/admin/users/")),
    false,
    "the account remains when an active subscription cannot be verified and cancelled",
  );
});
test("browser verification and webhook replays allocate each invoiced pack once in either order or concurrently", async (t) => {
  const { POST } = await import("../app/api/billing/verify/route");
  const db = await migratedDb();
  t.after(() => db.close());
  mockDeletionSession(t);
  await db.query("insert into auth.users (id,email) values ($1,'buyer@example.test')", [owner]);
  let token: string;
  let orderId: string;
  let paymentId = "";
  const payment = () => ({
    ...capturedPack,
    id: paymentId,
    order_id: orderId,
    invoice_id: "inv_" + paymentId,
  });
  const calls = fakeNetwork({
    "GET db.test/auth/v1/user": { id: owner, email: "buyer@example.test" },
    "GET db.test/rest/v1/account_access": {role:"user",status:"active",permissions:[]},
    "GET db.test/rest/v1/billing_accounts": { role: "user", status: "active", plan: "free" },
    "GET db.test/rest/v1/pack_checkouts": async ({ url }: Call) =>
      (
        await db.query("select * from pack_checkouts where token=$1", [
          url.searchParams.get("token")?.slice(3),
        ])
      ).rows[0],
    "GET api.razorpay.com/v1/payments/": payment,
    "GET api.razorpay.com/v1/invoices/": () => ({
      id: "inv_" + paymentId,
      status: "paid",
      payment_id: paymentId,
      order_id: orderId,
      amount: 9900,
      currency: "INR",
    }),
    "GET api.razorpay.com/v1/orders/": () => ({
      ...ourOrder,
      id: orderId,
      notes: { ...ourOrder.notes, checkoutId: token },
      receipt: token,
    }),
    "POST db.test/rest/v1/rpc/apply_payment": async ({ body }: Call) => {
      const { p_payment } = body as { p_payment: Record<string, unknown> };
      return (
        await db.query<{ applied: boolean }>(
          "select public.apply_payment($1::jsonb,null) as applied",
          [JSON.stringify(p_payment)],
        )
      ).rows[0].applied;
    },
    "POST db.test/rest/v1/rpc/ai_credit_balance": async () =>
      (await db.query<{ b: number }>("select public.ai_credit_balance($1) as b", [owner])).rows[0]
        .b,
  });
  const verify = () =>
    POST(
      new Request("http://app.test/api/billing/verify", {
        method: "POST",
        body: JSON.stringify({
          razorpay_order_id: orderId,
          razorpay_payment_id: paymentId,
          razorpay_signature: createHmac("sha256", "key_secret")
            .update(orderId + "|" + paymentId)
            .digest("hex"),
        }),
      }),
    );
  const deliver = () =>
    webhook({ event: "payment.captured", payload: { payment: { entity: payment() } } });
  for (const mode of ["browser-first", "webhook-first", "concurrent"]) {
    paymentId = "pay_" + mode;
    orderId = "order_" + mode;
    token = randomUUID();
    await db.query("select public.claim_pack_checkout($1,$2,'starter','INR',9900,120)", [
      owner,
      token,
    ]);
    await db.query("select public.finish_pack_checkout($1,$2,$3)", [owner, token, orderId]);
    const responses =
      mode === "concurrent"
        ? await Promise.all([verify(), deliver()])
        : mode === "browser-first"
          ? [await verify(), await deliver()]
          : [await deliver(), await verify()];
    assert.deepEqual(
      responses.map((r) => r.status),
      [200, 200],
      mode,
    );
    assert.equal((await deliver()).status, 200);
  }
  const grants = await db.query(
    "select external_reference from private.ai_credit_grants where source='pack'",
  );
  assert.equal(grants.rows.length, 3);
  const ledger = await db.query<{ b: number }>("select public.ai_credit_balance($1) as b", [owner]);
  assert.equal(ledger.rows[0].b, 380);
  const payments = await db.query<{
    id: string;
    invoice_id: string;
    receipt_no: number;
    receipt_snapshot: { payment_id: string };
  }>("select id,invoice_id,receipt_no,receipt_snapshot from payments");
  assert.equal(payments.rows.length, 3);
  for (const row of payments.rows) {
    assert.equal(row.invoice_id, "inv_" + row.id);
    assert.ok(row.receipt_no);
    assert.equal(row.receipt_snapshot.payment_id, row.id);
  }
  assert.equal(rpcCalls(calls, "apply_payment").length, 9);
});

test("invoice lookup uncertainty is retryable and conflicting invoice, order, or purchase bindings cannot settle", async () => {
  const { settlePayment } = await import("../lib/billing/settle");
  const payment = { ...capturedPack, currency: "INR" as const, invoice_id: "inv_1" };
  const invoice = {
    id: "inv_1",
    status: "paid",
    payment_id: "pay_1",
    order_id: "order_1",
    amount: 9900,
    currency: "INR",
  };
  for (const [override, reason] of [
    [{ order_id: "order_other" }, "invoice_mismatch"],
    [{ payment_id: "pay_other" }, "invoice_mismatch"],
    [{ amount: 1 }, "amount_mismatch"],
    [{ currency: "USD" }, "currency_mismatch"],
  ] as const) {
    const calls = fakeNetwork({
      "GET api.razorpay.com/v1/invoices/inv_1": { ...invoice, ...override },
    });
    assert.deepEqual(await settlePayment(payment), { settled: false, reason });
    assert.equal(rpcCalls(calls, "apply_payment").length, 0);
  }
  for (const result of [new Response("{}", { status: 404 }), { ...invoice, payment_id: null }]) {
    const calls = fakeNetwork({ "GET api.razorpay.com/v1/invoices/inv_1": result });
    assert.equal(
      (await webhook({ event: "payment.captured", payload: { payment: { entity: payment } } }))
        .status,
      503,
    );
    assert.equal(rpcCalls(calls, "apply_payment").length, 0);
  }
  const calls = fakeNetwork({
    "GET api.razorpay.com/v1/invoices/inv_1": invoice,
    "GET api.razorpay.com/v1/orders/order_1": {
      ...ourOrder,
      receipt: "token_1",
      notes: { ...ourOrder.notes, checkoutId: "token_1" },
    },
    "GET db.test/rest/v1/pack_checkouts": {
      ...ourOrder,
      owner_id: owner,
      product_id: "starter",
      credits: 120,
      razorpay_order_id: "different_order",
    },
  });
  assert.deepEqual(await settlePayment(payment), { settled: false, reason: "purchase_mismatch" });
  assert.equal(rpcCalls(calls, "apply_payment").length, 0);
});

test("Settings action retries ambiguous billing and local deletion failures, preserving receipts and fencing checkout", async (t) => {
  const { deleteAccount } = await import("../lib/actions/auth.action");
  const db = await migratedDb();
  t.after(() => db.close());
  mockDeletionSession(t);
  await db.query("insert into auth.users (id,email) values ($1,'buyer@example.test')", [owner]);
  await db.query(
    "insert into subscriptions (owner_id,product_id,currency,status,razorpay_id) values ($1,'pro_month','INR','active','sub_a'),($1,'pro_month','INR','halted','sub_b'),($1,'pro_month','INR','cancelled','sub_c')",
    [owner],
  );
  const pack = {
    id: "pay_retained",
    owner_id: owner,
    kind: "pack",
    product_id: "starter",
    amount: 9900,
    currency: "INR",
    credits: 120,
    status: "captured",
    razorpay_order_id: "order_1",
  };
  await db.query("select public.apply_payment($1::jsonb)", [JSON.stringify(pack)]);
  const query = async (sql: string, args: unknown[]) =>
    (await db.query<{ result: unknown }>(sql, args)).rows[0].result;
  const provider = new Map([
    ["sub_a", "active"],
    ["sub_b", "halted"],
    ["sub_c", "cancelled"],
  ]);
  let blocked = true;
  let localFailure = true;
  const calls = fakeNetwork({
    "GET db.test/auth/v1/user": { id: owner, email: "buyer@example.test" },
    "GET db.test/auth/v1/.well-known/jwks.json": { keys: [] },
    "GET db.test/rest/v1/account_access": {role:"user",status:"active",permissions:[]},
    "GET db.test/rest/v1/billing_accounts": { status: "active", role: "user" },
    "POST db.test/rest/v1/rpc/begin_account_deletion": ({ body }: Call) => {
      const { p_owner, p_token } = body as { p_owner: string; p_token: string };
      return query("select public.begin_account_deletion($1,$2) as result", [p_owner, p_token]);
    },
    "POST db.test/rest/v1/rpc/authorize_account_deletion": ({ body }: Call) => {
      const { p_owner, p_token, p_confirmed_ids } = body as {
        p_owner: string;
        p_token: string;
        p_confirmed_ids: string[];
      };
      return query("select public.authorize_account_deletion($1,$2,$3) as result", [
        p_owner,
        p_token,
        p_confirmed_ids,
      ]);
    },
    "POST db.test/rest/v1/rpc/release_account_deletion": ({ body }: Call) => {
      const { p_owner, p_token } = body as { p_owner: string; p_token: string };
      return query("select public.release_account_deletion($1,$2) as result", [p_owner, p_token]);
    },
    "POST db.test/rest/v1/rpc/schedule_subscription_cancel": ({ body }: Call) => {
      const { p_owner, p_razorpay_id } = body as { p_owner: string; p_razorpay_id: string };
      return query("select public.schedule_subscription_cancel($1,$2,true) as result", [
        p_razorpay_id,
        p_owner,
      ]);
    },
    "GET api.razorpay.com/v1/subscriptions/": ({ url }: Call) => {
      const id = url.pathname.split("/").pop()!;
      return { id, status: provider.get(id), plan_id: "plan_m" };
    },
    "POST api.razorpay.com/v1/subscriptions/": ({ url }: Call) => {
      const id = url.pathname.split("/").at(-2)!;
      if (blocked && id === "sub_b") return { id, status: "pending" };
      provider.set(id, "cancelled");
      return { id, status: "cancelled" };
    },
    "POST db.test/auth/v1/logout": {},
    [`GET db.test/auth/v1/admin/users/${owner}`]: {
      user: { id: owner, email: "buyer@example.test" },
    },
    [`DELETE db.test/auth/v1/admin/users/${owner}`]: async () => {
      if (localFailure) return new Response("{}", { status: 503 });
      await db.query("delete from auth.users where id=$1", [owner]);
      return {};
    },
  });
  assert.equal((await deleteAccount()).success, false);
  assert.equal(
    await query("select exists(select 1 from auth.users where id=$1) as result", [owner]),
    true,
  );
  assert.equal(
    calls.some((c) => c.method === "DELETE" || c.url.pathname.endsWith("/logout")),
    false,
  );
  assert.deepEqual(
    await query("select public.claim_subscription_slot($1,'pro_month','INR') as result", [owner]),
    { state: "deleting" },
  );
  blocked = false;
  assert.equal((await deleteAccount()).success, false);
  assert.equal(
    await query("select exists(select 1 from auth.users where id=$1) as result", [owner]),
    true,
  );
  localFailure = false;
  const completed = await deleteAccount();
  assert.equal(
    completed.success,
    true,
    JSON.stringify({ completed, calls: calls.map((c) => c.method + " " + c.url.pathname) }),
  );
  assert.equal(
    await query("select exists(select 1 from auth.users where id=$1) as result", [owner]),
    false,
  );
  assert.equal(
    await query(
      "select owner_id is null and receipt_no is not null and receipt_snapshot->'customer'->>'email' = 'buyer@example.test' as result from payments where id='pay_retained'",
      [],
    ),
    true,
  );
  const cancellations = calls.filter(
    (c) => c.method === "POST" && c.url.host === "api.razorpay.com",
  );
  assert.equal(cancellations.filter((c) => c.url.pathname.endsWith("/sub_a/cancel")).length, 1);
  assert.equal(cancellations.filter((c) => c.url.pathname.endsWith("/sub_b/cancel")).length, 2);
  assert.equal(cancellations.filter((c) => c.url.pathname.endsWith("/sub_c/cancel")).length, 0);
});

test("profile DELETE removes an account without recurring charges and requires recent owner authentication", async (t) => {
  const { DELETE } = await import("../app/api/profile/route");
  const request = () =>
    new Request("http://app.test/api/profile", {
      method: "DELETE",
      body: JSON.stringify({ confirmation: "DELETE" }),
    });
  const routes = {
    "GET db.test/auth/v1/user": { id: owner, email: "buyer@example.test" },
    "GET db.test/auth/v1/.well-known/jwks.json": { keys: [] },
    "GET db.test/rest/v1/account_access": {role:"user",status:"active",permissions:[]},
    "GET db.test/rest/v1/billing_accounts": { status: "active", role: "user" },
    "POST db.test/rest/v1/rpc/begin_account_deletion": { state: "ready", subscription_ids: [] },
    "POST db.test/rest/v1/rpc/authorize_account_deletion": true,
    "POST db.test/auth/v1/logout": {},
    [`GET db.test/auth/v1/admin/users/${owner}`]: {
      user: { id: owner, email: "buyer@example.test" },
    },
    [`DELETE db.test/auth/v1/admin/users/${owner}`]: {},
  };
  for (const [name, age, status] of [
    ["current", 0, 200],
    ["stale", 700, 403],
    ["signed out", null, 401],
  ] as const) {
    await t.test(name, async (subtest) => {
      if (age === null)
        subtest.mock.method(nextHeaders, "cookies", async () => ({ getAll: () => [], set() {} }));
      else mockDeletionSession(subtest, Math.floor(Date.now() / 1000) - age);
      const calls = fakeNetwork(routes);
      const result = await DELETE(request());
      assert.equal(
        result.status,
        status,
        JSON.stringify({
          message: await result.clone().text(),
          calls: calls.map((c) => c.method + " " + c.url.pathname),
        }),
      );
      assert.equal(
        calls.some((c) => c.method === "DELETE"),
        status === 200,
      );
      assert.equal(
        calls.some((c) => c.url.host === "api.razorpay.com"),
        false,
      );
    });
  }
});

test("a timed-out subscription creation keeps the slot until reconciliation attaches its provider ID", async (t) => {
  const { POST } = await import("../app/api/billing/checkout/route");
  const { reconcile } = await import("../lib/billing/reconcile");
  const db = await migratedDb();
  t.after(() => db.close());
  const previous = process.env.RAZORPAY_PLAN_PRO_MONTH;
  process.env.RAZORPAY_PLAN_PRO_MONTH = "plan_local";
  t.after(() => {
    if (previous === undefined) delete process.env.RAZORPAY_PLAN_PRO_MONTH;
    else process.env.RAZORPAY_PLAN_PRO_MONTH = previous;
  });
  mockDeletionSession(t);
  await db.query("insert into auth.users(id,email) values ($1,'buyer@example.test')", [owner]);
  let checkoutId = "";
  let visible = false;
  const calls = fakeNetwork({
    "GET db.test/auth/v1/user": { id: owner, email: "buyer@example.test" },
    "GET db.test/rest/v1/account_access": {role:"user",status:"active",permissions:[]},
    "GET db.test/rest/v1/billing_accounts": { role: "user", status: "active", plan: "free" },
    "GET db.test/rest/v1/profiles": { name: "Buyer" },
    "GET api.razorpay.com/v1/plans/plan_local": {
      id: "plan_local",
      interval: 1,
      period: "monthly",
      item: { amount: 44900, currency: "INR" },
    },
    "POST db.test/rest/v1/rpc/claim_subscription_slot": async () =>
      (
        await db.query<{ slot: unknown }>(
          "select public.claim_subscription_slot($1,'pro_month','INR') as slot",
          [owner],
        )
      ).rows[0].slot,
    "POST api.razorpay.com/v1/subscriptions": ({ body }: Call) => {
      checkoutId = (body as { notes: { checkoutId: string } }).notes.checkoutId;
      throw new TypeError("test timeout");
    },
    "GET db.test/rest/v1/subscriptions": async ({ url }: Call) =>
      url.searchParams.get("status") === "eq.creating"
        ? (
            await db.query(
              "select id,owner_id,product_id,created_at from subscriptions where status='creating'",
            )
          ).rows
        : [],
    "GET api.razorpay.com/v1/subscriptions": () => ({
      items: visible
        ? [
            {
              id: "sub_recovered",
              status: "created",
              plan_id: "plan_local",
              notes: { checkoutId, uid: owner, productId: "pro_month" },
            },
          ]
        : [],
    }),
    "POST db.test/rest/v1/rpc/finish_subscription_slot": async ({ body }: Call) => {
      const { p_owner, p_token, p_razorpay_id } = body as {
        p_owner: string;
        p_token: string;
        p_razorpay_id: string;
      };
      return (
        await db.query<{ result: boolean }>(
          "select public.finish_subscription_slot($1,$2,$3) as result",
          [p_owner, p_token, p_razorpay_id],
        )
      ).rows[0].result;
    },
    "PATCH db.test/rest/v1/subscriptions": [],
    "DELETE db.test/rest/v1/webhook_events": [],
    "GET api.razorpay.com/v1/payments": { items: [] },
    "GET api.razorpay.com/v1/refunds": { items: [] },
  });
  const checkout = () =>
    POST(
      new Request("http://app.test/api/billing/checkout", {
        method: "POST",
        body: JSON.stringify({ kind: "plan", productId: "pro_month", currency: "INR" }),
      }),
    );
  assert.equal((await checkout()).status, 503);
  assert.ok(checkoutId);
  assert.equal((await checkout()).status, 409);
  await db.query("update subscriptions set created_at=now()-interval '20 minutes' where id=$1", [
    checkoutId,
  ]);
  const lease = randomUUID();
  const begin = async () =>
    (
      await db.query<{ claim: unknown }>("select public.begin_account_deletion($1,$2) as claim", [
        owner,
        lease,
      ])
    ).rows[0].claim;
  assert.deepEqual(await begin(), { state: "checkout" });
  assert.match((await reconcile(1)).errors.join(" "), /pending provider confirmation/);
  assert.deepEqual(await begin(), { state: "checkout" });
  visible = true;
  assert.equal((await reconcile(1)).errors.length, 0);
  assert.deepEqual(await begin(), { state: "ready", subscription_ids: ["sub_recovered"] });
  assert.equal(
    calls.filter((call) => call.method === "POST" && call.url.pathname === "/v1/subscriptions")
      .length,
    1,
  );
  assert.equal(
    calls.filter((call) => call.method === "DELETE" && call.url.pathname.endsWith("/subscriptions"))
      .length,
    0,
  );
});

test("late pack capture after account deletion and refund-before-capture both retain financial history", async (t) => {
  const db = await migratedDb();
  t.after(() => db.close());
  const deletedOwner = randomUUID();
  const token = randomUUID();
  const lateOrder = "order_late";
  const late = { ...capturedPack, id: "pay_late", order_id: lateOrder };
  const full = {
    ...capturedPack,
    id: "pay_refunded_first",
    status: "refunded",
    refund_status: "full",
    amount_refunded: 9900,
  };
  let refundedAmount = 1000;

  await db.query(
    "insert into auth.users (id,email) values ($1,'buyer@example.test'),($2,'removed@example.test')",
    [owner, deletedOwner],
  );
  await db.query("select public.claim_pack_checkout($1,$2,'starter','INR',9900,120)", [
    deletedOwner,
    token,
  ]);
  await db.query("select public.finish_pack_checkout($1,$2,$3)", [deletedOwner, token, lateOrder]);
  await db.query("delete from auth.users where id=$1", [deletedOwner]);

  fakeNetwork({
    "GET api.razorpay.com/v1/orders/order_late": {
      ...ourOrder,
      id: lateOrder,
      receipt: token,
      notes: { ...ourOrder.notes, uid: deletedOwner, checkoutId: token },
    },
    "GET api.razorpay.com/v1/orders/order_1": ourOrder,
    "GET api.razorpay.com/v1/payments/pay_refunded_first": () => ({
      ...full,
      amount_refunded: refundedAmount,
    }),
    "GET db.test/rest/v1/pack_checkouts": async () =>
      (await db.query("select * from pack_checkouts where token=$1", [token])).rows[0],
    "POST db.test/rest/v1/rpc/apply_payment": async ({ body }: Call) =>
      (
        await db.query<{ value: boolean }>("select public.apply_payment($1::jsonb) as value", [
          JSON.stringify((body as { p_payment: unknown }).p_payment),
        ])
      ).rows[0].value,
    "POST db.test/rest/v1/rpc/apply_refund": async ({ body }: Call) =>
      (
        await db.query<{ value: string }>("select public.apply_refund($1::jsonb) as value", [
          JSON.stringify((body as { p_refund: unknown }).p_refund),
        ])
      ).rows[0].value,
  });
  const capture = (payment: typeof late) =>
    webhook({ event: "payment.captured", payload: { payment: { entity: payment } } });
  assert.equal((await capture(late)).status, 200);
  assert.equal((await capture(late)).status, 200);
  const refund = {
    event: "refund.processed",
    payload: {
      refund: {
        entity: { id: "rfnd_full", payment_id: full.id, amount: 9900, status: "processed" },
      },
    },
  };
  assert.equal((await webhook(refund)).status, 503);
  assert.equal((await db.query("select id from payments")).rows.length, 1);
  refundedAmount = full.amount_refunded;
  assert.equal((await webhook(refund)).status, 200);
  assert.equal((await capture({ ...full, status: "captured" })).status, 200);

  const rows = (
    await db.query<{
      id: string;
      owner_id: string | null;
      status: string;
      refunded_amount: number;
      receipt_no: number;
    }>("select id,owner_id,status,refunded_amount,receipt_no from payments order by id")
  ).rows;
  assert.deepEqual(
    rows.map(({ id, owner_id, status, refunded_amount }) => ({
      id,
      owner_id,
      status,
      refunded_amount,
    })),
    [
      { id: late.id, owner_id: null, status: "captured", refunded_amount: 0 },
      { id: full.id, owner_id: owner, status: "refunded", refunded_amount: 9900 },
    ],
  );
  assert.ok(rows.every((row) => row.receipt_no));
  assert.equal((await db.query("select id from payment_refunds")).rows.length, 1);
  assert.equal(
    (await db.query("select 1 from private.ai_credit_grants where source in ('pack','refund')"))
      .rows.length,
    0,
  );
});

test("reconciliation gives refunds and checkout recovery time and resumes an unfinished payment page", async (t) => {
  const { reconcile } = await import("../lib/billing/reconcile");
  let clock = Date.now();
  t.mock.method(Date, "now", () => clock);
  const items = Array.from({ length: 3 }, (_, i) => ({ ...capturedPack, id: "pay_page_" + i }));
  const calls = fakeNetwork({
    "DELETE db.test/rest/v1/webhook_events": [],
    "GET api.razorpay.com/v1/payments": ({ url }: Call) => ({
      items: items.slice(Number(url.searchParams.get("skip"))),
    }),
    "GET api.razorpay.com/v1/orders/order_1": () => {
      clock += 6;
      return ourOrder;
    },
    "GET db.test/rest/v1/payments": [],
    "POST db.test/rest/v1/rpc/apply_payment": true,
    "GET api.razorpay.com/v1/refunds": { items: [] },
    "GET db.test/rest/v1/subscriptions": [],
  });
  const first = await reconcile(3, 30);
  assert.equal(first.partial, true);
  assert.equal(first.resume?.payments, 2);
  assert.equal(first.resume?.refunds, null);
  assert.ok(calls.some((call) => call.url.pathname.endsWith("/refunds")));
  assert.ok(calls.some((call) => call.url.pathname.endsWith("/subscriptions")));
  clock += 3_600_000;
  const second = await reconcile(3, 90, first.resume);
  assert.equal(second.partial, false);
  assert.equal(second.paymentsSettled, 1);
  assert.equal(second.resume, undefined);
  const pages = calls.filter(
    (call) => call.url.host === "api.razorpay.com" && call.url.pathname === "/v1/payments",
  );
  assert.deepEqual(
    pages.map((call) => call.url.searchParams.get("skip")),
    ["0", "2"],
  );
  assert.equal(pages[0].url.searchParams.get("to"), pages[1].url.searchParams.get("to"));
});

test("the reconciliation job loads a frozen checkpoint and saves its next state", async () => {
  const { runReconciliation } = await import("../lib/billing/reconcile-job");
  const resume = { from: 1760000000, to: 1760260000, payments: 25, refunds: null };
  const calls = fakeNetwork({
    "POST db.test/rest/v1/rpc/claim_billing_job": true,
    "POST db.test/rest/v1/billing_job_runs": { id: 8 },
    "GET db.test/rest/v1/billing_job_runs": ({ url }: Call) => {
      assert.equal(url.searchParams.get("summary->>days"), "eq.3");
      return { summary: { days: 3, partial: true, resume } };
    },
    "PATCH db.test/rest/v1/billing_job_runs": {},
    "PATCH db.test/rest/v1/billing_jobs": {},
    "DELETE db.test/rest/v1/webhook_events": [],
    "GET api.razorpay.com/v1/payments": ({ url }: Call) => {
      assert.equal(url.searchParams.get("skip"), String(resume.payments));
      assert.equal(url.searchParams.get("to"), String(resume.to));
      return { items: [] };
    },
    "GET db.test/rest/v1/subscriptions": [],
  });
  const result = await runReconciliation(3);
  const lease = (rpcCalls(calls, "claim_billing_job")[0].body as {p_token:string}).p_token;
  const released = calls.find((call) => call.url.pathname.endsWith("/billing_jobs"));
  assert.equal(released?.url.searchParams.get("lease_token"), "eq." + lease);
  assert.ok("partial" in result);
  assert.equal(result.partial, false);
  assert.equal(
    calls.some((call) => call.url.pathname.endsWith("/refunds")),
    false,
  );
  const saved = calls.find(
    (call) => call.method === "PATCH" && call.url.pathname.endsWith("/billing_job_runs"),
  )?.body as { ok: boolean; summary: { days: number; resume?: unknown } };
  assert.equal(saved.ok, true);
  assert.equal(saved.summary.days, 3);
  assert.equal(saved.summary.resume, undefined);
});

test("webhook: a concurrent claim is retried and a terminal failure remains visible for replay", async () => {
  const event = {event:"payment.captured",payload:{payment:{entity:capturedPack}}};
  const calls = fakeNetwork({"POST db.test/rest/v1/rpc/claim_billing_event":"busy"});
  assert.equal((await webhook(event,{eventId:"evt_busy"})).status,503);
  assert.equal(calls.length,1);
  const failed = fakeNetwork({
    "POST db.test/rest/v1/rpc/claim_billing_event":"claimed",
    "GET api.razorpay.com/v1/orders/":new Response("{}",{status:400}),
    "PATCH db.test/rest/v1/webhook_events":{id:"evt_fail"},
  });
  assert.equal((await webhook(event,{eventId:"evt_fail"})).status,200);
  const settled = failed.find(call=>call.method==="PATCH")!;
  assert.equal((settled.body as {error:string}).error,"provider_rejected");
  const token = (rpcCalls(failed,"claim_billing_event")[0].body as {p_token:string}).p_token;
  assert.equal(settled.url.searchParams.get("lease_token"),"eq."+token);
  assert.equal(failed.filter(call=>call.method==="PATCH").length,1);
});

test("webhook: signed events without an ID use a stable local fingerprint, no raw payload",async()=>{
  const calls=fakeNetwork({"POST db.test/rest/v1/rpc/claim_billing_event":"duplicate"});
  const event = {event:"payment.captured",payload:{payment:{entity:capturedPack}}};
  for(let i=0;i<2;i++) assert.equal((await webhook(event)).status,200);
  const ids=rpcCalls(calls,"claim_billing_event").map(call=>(call.body as {p_id:string}).p_id);
  assert.equal(ids.length,2);
  assert.match(ids[0],/^sha256:[a-f0-9]{64}$/);
  assert.equal(ids[0],ids[1]);
});

test("reconciliation reports cleanup failure, limits deletion to successful events and redacts provider details",async()=>{
  const {reconcile}=await import("../lib/billing/reconcile");
  const calls=fakeNetwork({
    "DELETE db.test/rest/v1/webhook_events": Response.json({message:"private@example.test"},{status:400}),
    "GET api.razorpay.com/v1/payments":{items:[capturedPack]},
    "GET db.test/rest/v1/payments":Response.json({message:"secret diagnostic"},{status:400}),
    "GET api.razorpay.com/v1/refunds":{items:[]},
    "GET db.test/rest/v1/subscriptions":[],
  });
  const result=await reconcile(3);
  assert.equal(calls[0].url.searchParams.get("processed_at"),"not.is.null");
  assert.equal(calls[0].url.searchParams.get("error"),"is.null");
  assert.equal(result.errors.length,2);
  assert.doesNotMatch(JSON.stringify(result),/private@|secret diagnostic/);
});

const historySession=()=>[{name:"sb-db-auth-token",value:"base64-"+Buffer.from(JSON.stringify({
  access_token:"test-session",refresh_token:"test-refresh",expires_at:Math.floor(Date.now()/1000)+3600,user:{id:owner}
})).toString("base64url")}];

test("history cursors respect timestamp ties and reject untrusted PostgREST syntax",async t=>{
  const {GET:payments}=await import("../app/api/billing/payments/route");
  const {GET:sets}=await import("../app/api/interviews/route");
  const {GET:attempts}=await import("../app/api/attempts/route");
  const {GET:users}=await import("../app/api/admin/users/route");
  const {GET:subs}=await import("../app/api/billing/subscriptions/route");
  t.mock.method(nextHeaders,"cookies",async()=>({getAll:historySession,set(){}}));
  const stamp="2026-11-28T14:55:10.123456+00:00";
  const rows=["pay_c","pay_b","pay_a"].map(id=>({id,created_at:stamp,owner_id:owner}));
  const calls=fakeNetwork({
    "GET db.test/auth/v1/user": {id:owner},
    "GET db.test/rest/v1/account_access": {role:"admin",status:"active",permissions:["admin.access","users.view","payments.view"]},
    "GET db.test/rest/v1/payments":({url}:Call)=>url.searchParams.has("or")?rows.slice(2):rows,
    "GET db.test/rest/v1/interviews":[],
    "GET db.test/rest/v1/attempts":[],
    "GET db.test/rest/v1/subscriptions":[],
    "POST db.test/rest/v1/rpc/admin_users":[],
  });
  const request=(q:string)=>new Request("http://app.test/api/history?"+q);
  for (const get of [payments,sets,attempts,subs,users]) {
    assert.equal((await get(request("pageSize=101"))).status,400);
    assert.equal((await get(request("pageSize=0"))).status,400);
  }
  for(const get of [payments,sets,attempts,subs]){
    assert.equal((await get(request("cursor="+encodeURIComponent(stamp+"|pay_a,owner_id.eq.1")))).status,400);
  }
  const first = await (await payments(request("pageSize=2"))).json();
  assert.deepEqual(first.items.map((r:PaymentRecord)=>r.id),["pay_c","pay_b"]);
  assert.equal(first.nextCursor,stamp+"|pay_b");
  const second = await (await payments(request("pageSize=2&cursor="+encodeURIComponent(first.nextCursor)))).json();
  assert.deepEqual(second.items.map((r:PaymentRecord)=>r.id),["pay_a"]);
  assert.equal(second.nextCursor,null);
  const filter=calls.filter(c=>c.url.pathname.endsWith("/payments"))[1].url.searchParams;
  assert.equal(filter.get("owner_id"),"eq."+owner);
  assert.equal(filter.get("order"),"created_at.desc,id.desc");
  assert.equal(filter.get("limit"),"3");
  assert.equal(filter.get("or"),"(created_at.lt."+stamp+",and(created_at.eq."+stamp+",id.lt.pay_b))");
  assert.ok(Array.isArray(await (await payments(request(""))).json()));
  assert.deepEqual((await (await sets(request("pageSize=2"))).json()).nextCursor,null);
});

test("dashboard history checks session ownership and uses a constant number of batched reads",async t=>{
  const {getInterviewsByUserId,getFeedbacksByUserId}=await import("../lib/actions/general.action");
  t.mock.method(nextHeaders,"cookies",async()=>({getAll:historySession,set(){}}));
  for(const count of [1,100]){
    const calls=fakeNetwork({
      "GET db.test/auth/v1/user":{id:owner},
      "GET db.test/rest/v1/account_access":{role:"user",status:"active",permissions:[]},
      "GET db.test/rest/v1/interviews":Array.from({length:count},(_,i)=>({id:String(i),owner_id:owner})),
      "GET db.test/rest/v1/attempts":Array.from({length:count},(_,i)=>({id:String(i),feedback:{report:{}}})),
    });
    assert.equal((await getInterviewsByUserId(owner)).length,count);
    assert.equal((await getFeedbacksByUserId(owner)).length,count);
    assert.deepEqual(await getInterviewsByUserId(randomUUID()),[]);
    assert.deepEqual(await getFeedbacksByUserId(randomUUID()),[]);
    const records=calls.filter(c=>/\/(attempts|interviews)$/.test(c.url.pathname));
    assert.equal(records.length,2);
    for(const {url} of records)assert.equal(url.searchParams.get("owner_id"),"eq."+owner);
  }
});
