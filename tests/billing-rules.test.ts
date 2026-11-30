import assert from "node:assert/strict";
import test from "node:test";
import { checkPackPayment, checkPlanCharge, ownedSubscription } from "../lib/billing/rules";
import {
  razorpay,
  totalCount,
  type RzpInvoice,
  type RzpOrder,
  type RzpPayment,
} from "../lib/billing/server";
const owner = "11111111-1111-4111-8111-111111111111";
const order: RzpOrder = {
  id: "order_1",
  amount: 9900,
  currency: "INR",
  status: "paid",
  notes: { uid: owner, productId: "starter", kind: "pack" },
};
const payment: RzpPayment = {
  id: "pay_1",
  order_id: "order_1",
  amount: 9900,
  currency: "INR",
  status: "captured",
};
test("pack payments earn credits only when captured, on our order, for the configured price and the right user", () => {
  assert.deepEqual(checkPackPayment(payment, order, { ownerId: owner, orderId: "order_1" }), {
    ok: true,
    ownerId: owner,
    productId: "starter",
  });
  for (const status of ["authorized", "created", "failed", "refunded"])
    assert.deepEqual(
      checkPackPayment({ ...payment, status }, order),
      { ok: false, reason: status },
      status,
    );
  assert.deepEqual(checkPackPayment(payment, order, { ownerId: randomOwner() }), {
    ok: false,
    reason: "owner_mismatch",
  });
  assert.deepEqual(checkPackPayment(payment, order, { orderId: "order_2" }), {
    ok: false,
    reason: "order_mismatch",
  });
  assert.deepEqual(checkPackPayment(payment, { ...order, amount_paid: 100 }), {
    ok: false,
    reason: "amount_mismatch",
  });
  assert.deepEqual(checkPackPayment({ ...payment, order_id: "order_9" }, order), {
    ok: false,
    reason: "order_mismatch",
  });
  assert.deepEqual(checkPackPayment({ ...payment, amount: 100 }, { ...order, amount: 100 }), {
    ok: false,
    reason: "amount_mismatch",
  });
  assert.deepEqual(
    checkPackPayment(
      { ...payment, amount: 150, currency: "USD" },
      { ...order, amount: 150, currency: "USD" },
    ),
    { ok: true, ownerId: owner, productId: "starter" },
  );
  assert.deepEqual(checkPackPayment({ ...payment, currency: "USD" }, order), {
    ok: false,
    reason: "currency_mismatch",
  });
  assert.deepEqual(
    checkPackPayment(payment, { ...order, notes: { uid: owner, productId: "nope", kind: "pack" } }),
    { ok: false, reason: "not_ours" },
  );
  assert.deepEqual(checkPackPayment(payment, { ...order, notes: [] as never }), {
    ok: false,
    reason: "not_ours",
  });
});
const sub = {
  owner_id: owner,
  product_id: "pro_month",
  currency: "INR" as const,
  razorpay_id: "sub_1",
};
const charge: RzpPayment = {
  id: "pay_2",
  invoice_id: "inv_1",
  amount: 44900,
  currency: "INR",
  status: "captured",
};
const invoice: RzpInvoice = {
  id: "inv_1",
  status: "paid",
  payment_id: "pay_2",
  subscription_id: "sub_1",
};
test("subscription charges need a paid invoice of a subscription we know, for the right user", () => {
  assert.deepEqual(
    checkPlanCharge(charge, invoice, sub, { ownerId: owner, subscriptionId: "sub_1" }),
    { ok: true, ownerId: owner },
  );
  assert.deepEqual(checkPlanCharge({ ...charge, status: "authorized" }, invoice, sub), {
    ok: false,
    reason: "authorized",
  });
  // A card-authentication charge has no invoice, so it can never earn credits.
  assert.deepEqual(checkPlanCharge({ ...charge, invoice_id: null }, invoice, sub), {
    ok: false,
    reason: "not_a_charge",
  });
  assert.deepEqual(checkPlanCharge(charge, { ...invoice, status: "issued" }, sub), {
    ok: false,
    reason: "not_a_charge",
  });
  assert.deepEqual(checkPlanCharge(charge, { ...invoice, payment_id: "pay_other" }, sub), {
    ok: false,
    reason: "not_a_charge",
  });
  assert.deepEqual(checkPlanCharge(charge, { ...invoice, subscription_id: "sub_x" }, sub), {
    ok: false,
    reason: "subscription_mismatch",
  });
  assert.deepEqual(checkPlanCharge(charge, invoice, sub, { subscriptionId: "sub_x" }), {
    ok: false,
    reason: "subscription_mismatch",
  });
  assert.deepEqual(checkPlanCharge(charge, invoice, sub, { ownerId: randomOwner() }), {
    ok: false,
    reason: "owner_mismatch",
  });
  assert.deepEqual(checkPlanCharge(charge, { ...invoice, amount: 1 }, sub), {
    ok: false,
    reason: "amount_mismatch",
  });
  assert.deepEqual(checkPlanCharge(charge, { ...invoice, currency: "USD" }, sub), {
    ok: false,
    reason: "currency_mismatch",
  });
  assert.deepEqual(checkPlanCharge({ ...charge, currency: "USD" }, invoice, sub), {
    ok: false,
    reason: "currency_mismatch",
  });
});
test("a subscription without a registry row is adopted only when it carries our notes and our Razorpay plan", () => {
  const env = {
    RAZORPAY_PLAN_PRO_MONTH: "plan_month_inr",
    RAZORPAY_PLAN_PRO_MONTH_USD: "plan_month_usd",
  };
  const mine = {
    id: "sub_9",
    status: "created",
    plan_id: "plan_month_usd",
    notes: { uid: owner, productId: "pro_month" },
  };
  assert.deepEqual(ownedSubscription(mine, env), {
    owner_id: owner,
    product_id: "pro_month",
    currency: "USD",
    razorpay_id: "sub_9",
  });
  assert.equal(
    ownedSubscription({ ...mine, plan_id: "plan_other" }, env),
    null,
    "another product on the same account",
  );
  assert.equal(ownedSubscription({ ...mine, notes: { productId: "pro_month" } }, env), null);
  assert.equal(ownedSubscription({ ...mine, notes: [] }, env), null);
  assert.equal(ownedSubscription({ ...mine, plan_id: "" }, {}), null);
});
test("subscriptions authorise 10 years: 120 monthly cycles, 10 yearly", () => {
  assert.equal(totalCount("month"), 120);
  assert.equal(totalCount("year"), 10);
});
test("Razorpay reads are retried on temporary failures, writes are not, and failures are classified", async () => {
  process.env.RAZORPAY_KEY_ID = "rzp_test_x";
  process.env.RAZORPAY_KEY_SECRET = "secret";
  const real = globalThis.fetch;
  const calls: string[] = [];
  const script = (...responses: (number | "network")[]) => {
    let i = 0;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      calls.push(init?.method ?? "GET");
      const r = responses[Math.min(i++, responses.length - 1)];
      if (r === "network") throw new TypeError("fetch failed");
      return new Response(JSON.stringify({ id: "ok" }), { status: r });
    }) as typeof fetch;
  };
  const status = (p: Promise<unknown>) =>
    p.then(
      () => 200,
      (e: { status?: number }) => e.status,
    );
  const quiet = console.error;
  const logs: unknown[][] = [];
  console.error = (...args: unknown[]) => logs.push(args);
  try {
    script(429, 503, 200);
    assert.deepEqual(await razorpay("/payments/p"), { id: "ok" });
    assert.equal(calls.length, 3);
    calls.length = 0;
    script("network");
    assert.equal(await status(razorpay("/payments/p")), 503, "still down after 3 tries");
    assert.equal(calls.length, 3);
    calls.length = 0;
    script(500);
    assert.equal(await status(razorpay("/orders", { method: "POST", body: {} })), 503);
    assert.deepEqual(calls, ["POST"], "a create is never repeated");
    script(400);
    assert.equal(await status(razorpay("/payments/p")), 400, "a rejection is permanent");
    assert.deepEqual(logs.at(-1), ["Razorpay request failed", "GET", "/payments", 400]);
    assert.equal(JSON.stringify(logs).includes("/payments/p"), false);
    script(401);
    assert.equal(
      await status(razorpay("/payments/p")),
      500,
      "bad keys are a configuration error, not a payment problem",
    );
  } finally {
    globalThis.fetch = real;
    console.error = quiet;
  }
});
function randomOwner() {
  return "22222222-2222-4222-8222-222222222222";
}
