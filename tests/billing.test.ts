import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

import { authFixture, migratedDb } from "./billing-test-db";

test("payments grant credits once, refunds reclaim unused credits, admin reports agree", async () => {
  const db = await migratedDb();
  try {
    const buyer = randomUUID();
    const other = randomUUID();
    await db.query(
      "insert into auth.users(id, email) values ($1,'buyer@example.com'), ($2,'other@example.com')",
      [buyer, other],
    );

    const balance = async (owner: string) =>
      (await db.query<{ b: number }>("select public.ai_credit_balance($1) as b", [owner])).rows[0]
        .b;
    const pay = async (payment: Record<string, unknown>, renews: string | null = null) =>
      (
        await db.query<{ ok: boolean }>("select public.apply_payment($1::jsonb,$2) as ok", [
          JSON.stringify(payment),
          renews,
        ])
      ).rows[0].ok;

    const pack = {
      id: "pay_1",
      owner_id: buyer,
      kind: "pack",
      product_id: "starter",
      amount: 9900,
      currency: "INR",
      credits: 120,
      status: "captured",
      razorpay_order_id: "order_1",
    };
    assert.equal(await balance(buyer), 20);
    assert.equal(await pay(pack), true);
    assert.equal(await pay(pack), false, "a repeated webhook must not credit twice");
    assert.equal(await balance(buyer), 140);
    await db.query(
      "delete from private.ai_credit_grants where owner_id=$1 and source='pack' and external_reference='pay_1'",
      [buyer],
    );
    assert.equal(
      await pay({ ...pack, credits: 999 }),
      true,
      "a repeated capture repairs a missing allocation using the original credit quantity",
    );
    assert.equal(await balance(buyer), 140);
    assert.equal(await pay(pack), false, "a repaired allocation remains idempotent");

    // A failed payment can later be captured, once.
    const retry = { ...pack, id: "pay_2", status: "failed", credits: 10, amount: 100 };
    assert.equal(await pay(retry), false);
    assert.equal(await pay({ ...retry, status: "captured" }), true);
    assert.equal(await balance(buyer), 150);

    // USD converts at the fixed rate of 83 (500 cents = 5 USD = 415 INR).
    assert.equal(
      await pay(
        {
          id: "pay_3",
          owner_id: other,
          kind: "plan",
          product_id: "pro_month",
          amount: 500,
          currency: "USD",
          credits: 600,
          status: "captured",
          razorpay_subscription_id: "sub_1",
        },
        "2030-01-01T00:00:00Z",
      ),
      true,
    );
    const plan = await db.query<{ plan: string; plan_status: string }>(
      "select plan, plan_status from billing_accounts where owner_id=$1",
      [other],
    );
    assert.deepEqual(plan.rows[0], { plan: "pro_month", plan_status: "active" });

    // Spend 50 credits, then refund the 120-credit pack: only unused credits come back.
    await db.query("select public.reserve_ai_credit($1,$2,'questions',50)", [buyer, randomUUID()]);
    assert.equal(await balance(buyer), 100);
    const refund = async () =>
      (
        await db.query<{ r: string }>(
          'select public.apply_refund(\'{"id":"rfnd_1","payment_id":"pay_1","amount":9900,"status":"processed"}\'::jsonb) as r',
        )
      ).rows[0].r;
    assert.equal(await refund(), "refunded");
    assert.equal(await refund(), "recorded", "a repeated refund event changes nothing");
    assert.equal(await balance(buyer), 0);

    const ledger = await db.query<{ delta: number; reason: string; balance_after: number }>(
      "select * from public.credit_ledger($1, 1000000)",
      [buyer],
    );
    assert.equal(ledger.rows[0].reason, "refund");
    // 20 + 120 + 10 granted, 100 taken back; the open 50-credit hold is not a ledger entry.
    assert.equal(ledger.rows[0].delta, -100);
    assert.equal(ledger.rows[0].balance_after, 50);

    const overview = (
      await db.query<{ o: { totals: Record<string, number>; daily: unknown[] } }>(
        "select public.admin_overview(30) as o",
      )
    ).rows[0].o;
    // pay_1 is refunded, so only pay_2 (1 INR) and the USD plan (415 INR) count.
    assert.equal(Number(overview.totals.revenueINR), 1 + 415);
    assert.equal(overview.daily.length, 30);
    assert.equal(Number(overview.totals.users), 2);
    // Out-of-range days are clamped instead of generating a huge series.
    const wide = (
      await db.query<{ o: { daily: unknown[] } }>("select public.admin_overview(100000) as o")
    ).rows[0].o;
    assert.equal(wide.daily.length, 366);

    const single = await db.query<{ id: string; revenue_inr: number; total: string }>(
      "select * from public.admin_users(p_id => $1)",
      [other],
    );
    assert.equal(single.rows.length, 1);
    assert.equal(single.rows[0].id, other);
    assert.equal(single.rows[0].revenue_inr, 415);
    const all = await db.query<{ total: string }>(
      "select * from public.admin_users(p_sort => 'revenue_inr; drop table payments', p_limit => 0)",
    );
    assert.equal(all.rows.length, 1, "unknown sort falls back and limit is clamped to at least 1");
    assert.equal(Number(all.rows[0].total), 2);

    const payments = await db.query<{ user_email: string }>(
      "select * from public.admin_payments('captured', 'other@')",
    );
    assert.deepEqual(
      payments.rows.map((r) => r.user_email),
      ["other@example.com"],
    );

    const billing = await one<{
      summary: {
        currencies: {
          currency: string;
          capturedAmount: number;
          refundedAmount: number;
          netCollections: number;
          packCollections: number;
          subscriptionCollections: number;
        }[];
        activeSubscriptions: number;
        creditsAllocated: number;
        paymentsMissingCreditGrant: number;
        duplicateCapturedOrders: number;
      };
    }>(db, "select public.admin_billing_summary(NULL) as summary");
    const inr = billing.summary.currencies.find((row) => row.currency === "INR");
    const usd = billing.summary.currencies.find((row) => row.currency === "USD");
    assert.deepEqual(
      [inr?.capturedAmount, inr?.refundedAmount, inr?.netCollections, inr?.packCollections],
      [10000, 9900, 100, 100],
    );
    assert.deepEqual(
      [usd?.capturedAmount, usd?.refundedAmount, usd?.netCollections, usd?.subscriptionCollections],
      [500, 0, 500, 500],
    );
    assert.equal(billing.summary.creditsAllocated, 730);
    assert.equal(billing.summary.paymentsMissingCreditGrant, 0);
    assert.equal(billing.summary.duplicateCapturedOrders, 1);

    const filtered = await db.query<{ id: string }>(
      "select id from public.admin_payments(p_currency => 'USD')",
    );
    assert.deepEqual(
      filtered.rows.map((row) => row.id),
      ["pay_3"],
    );
  } finally {
    await db.close();
  }
});

test("concurrent captured settlement attempts grant the payment once", async () => {
  const db = await migratedDb();
  try {
    const buyer = await user(db, "parallel-buyer@example.com");
    const payment = {
      id: "pay_parallel",
      owner_id: buyer,
      kind: "pack",
      product_id: "starter",
      amount: 9900,
      currency: "INR",
      credits: 120,
      status: "captured",
      razorpay_order_id: "order_parallel",
    };
    const settle = () =>
      db.query<{ granted: boolean }>("select public.apply_payment($1::jsonb) as granted", [
        JSON.stringify(payment),
      ]);
    const results = await Promise.all([settle(), settle()]);
    assert.deepEqual(results.map((result) => result.rows[0].granted).sort(), [false, true]);
    assert.equal(
      (
        await db.query<{ credits: number }>("select public.ai_credit_balance($1) as credits", [
          buyer,
        ])
      ).rows[0].credits,
      140,
    );
    assert.equal(
      (
        await db.query<{ count: number }>(
          "select count(*)::int as count from private.ai_credit_grants where external_reference='pay_parallel'",
        )
      ).rows[0].count,
      1,
    );
  } finally {
    await db.close();
  }
});

test("billing tables and reporting functions are not reachable by clients", async () => {
  const db = await migratedDb();
  try {
    await db.exec("set role authenticated");
    for (const sql of [
      "select * from public.billing_accounts",
      "select * from public.payments",
      "select public.admin_overview(30)",
      "select public.admin_billing_summary(NULL)",
      "select public.ensure_payment_receipt(gen_random_uuid(), 'missing')",
      "select * from public.admin_payments()",
      "select public.apply_payment('{}'::jsonb)",
      "select private.to_inr(100, 'INR')",
    ])
      await assert.rejects(db.query(sql), /permission denied/, sql);
  } finally {
    await db.close();
  }
});

const json = (v: unknown) => JSON.stringify(v);
async function user(db: PGlite, email = "u@example.com") {
  const id = randomUUID();
  await db.query("insert into auth.users(id, email) values ($1,$2)", [id, email]);
  return id;
}
const one = async <T>(db: PGlite, sql: string, args: unknown[] = []) =>
  (await db.query<T>(sql, args)).rows[0];
test("receipts: numbered once at capture, Razorpay time kept, missing receipt details filled in later", async () => {
  const db = await migratedDb();
  try {
    const owner = await user(db);
    const pay = async (p: Record<string, unknown>) =>
      (await one<{ ok: boolean }>(db, "select public.apply_payment($1::jsonb) as ok", [json(p)]))
        .ok;
    const base = {
      owner_id: owner,
      kind: "pack",
      product_id: "starter",
      amount: 9900,
      currency: "INR",
      credits: 120,
      razorpay_order_id: "order_1",
      receipt_snapshot: {
        description: "Starter credit pack",
        product_name: "Starter",
        product_id: "starter",
        credits: 120,
        listed_price_minor: 9900,
        tax_minor: null,
      },
    };
    assert.equal(
      await pay({ ...base, id: "pay_a", status: "failed", failure_reason: "Card declined" }),
      false,
    );
    assert.equal(
      (
        await one<{ receipt_no: number | null; failure_reason: string }>(
          db,
          "select receipt_no, failure_reason from payments where id='pay_a'",
        )
      ).receipt_no,
      null,
    );
    assert.equal(
      await pay({ ...base, id: "pay_a", status: "captured", created_at: "2026-01-02T03:04:05Z" }),
      true,
    );
    assert.equal(
      await pay({
        ...base,
        id: "pay_a",
        status: "captured",
        receipt_url: "https://rzp.io/i/x",
        invoice_id: "inv_1",
        receipt_snapshot: { description: "Changed after purchase" },
      }),
      false,
    );
    assert.equal(await pay({ ...base, id: "pay_b", status: "captured" }), true);
    const rows = (
      await db.query<{
        id: string;
        receipt_no: number;
        receipt_url: string | null;
        razorpay_invoice_url: string | null;
        receipt_snapshot: Record<string, unknown>;
        captured_at: Date;
        failure_reason: string | null;
      }>(
        "select id, receipt_no, receipt_url, razorpay_invoice_url, receipt_snapshot, captured_at, failure_reason from payments order by receipt_no",
      )
    ).rows;
    assert.deepEqual(
      rows.map((r) => [r.id, Number(r.receipt_no)]),
      [
        ["pay_a", 1],
        ["pay_b", 2],
      ],
    );
    assert.equal(rows[0].receipt_url, "https://rzp.io/i/x");
    assert.equal(rows[0].razorpay_invoice_url, "https://rzp.io/i/x");
    assert.deepEqual(rows[0].receipt_snapshot.description, "Starter credit pack");
    assert.equal(rows[0].receipt_snapshot.receipt_no, 1);
    assert.deepEqual(rows[0].receipt_snapshot.customer, { name: "u", email: "u@example.com" });
    assert.equal(
      rows[0].receipt_snapshot.description,
      "Starter credit pack",
      "captured receipt data is immutable",
    );
    assert.equal(rows[0].captured_at.toISOString(), "2026-01-02T03:04:05.000Z");
    assert.equal(rows[0].failure_reason, null, "a later capture clears the failure reason");
  } finally {
    await db.close();
  }
});
test("payment receipts are immutable and survive account deletion without remaining user-addressable", async () => {
  const db = await migratedDb();
  try {
    const owner = await user(db, "deleted@example.com");
    const other = await user(db, "other@example.com");
    await db.query(`select public.apply_payment($1::jsonb)`, [
      json({
        id: "pay_retained",
        owner_id: owner,
        kind: "pack",
        product_id: "starter",
        amount: 9900,
        currency: "INR",
        credits: 120,
        status: "captured",
        receipt_snapshot: { description: "Starter credit pack" },
      }),
    ]);
    await db.query("update auth.users set email=$1, raw_user_meta_data=$2 where id=$3", [
      "changed@example.com",
      JSON.stringify({ full_name: "Changed name" }),
      owner,
    ]);
    await assert.rejects(
      db.query("update payments set receipt_snapshot='{}' where id='pay_retained'"),
      /receipt snapshots are immutable/,
    );
    await db.query("delete from auth.users where id=$1", [owner]);
    const retained = await one<{
      owner_id: string | null;
      receipt_snapshot: Record<string, unknown>;
    }>(db, "select owner_id, receipt_snapshot from payments where id='pay_retained'");
    assert.equal(retained.owner_id, null);
    assert.equal(retained.receipt_snapshot.description, "Starter credit pack");
    assert.equal(
      (retained.receipt_snapshot.customer as { email: string }).email,
      "deleted@example.com",
      "profile changes do not rewrite the purchase-time snapshot",
    );
    assert.equal(
      (
        await db.query<{ id: string }>(
          "select id from payments where id='pay_retained' and owner_id=$1",
          [other],
        )
      ).rows.length,
      0,
    );
    const archived = await one<{ id: string; owner_id: string | null; user_email: string }>(
      db,
      "select id, owner_id, user_email from public.admin_payments('all', 'pay_retained')",
    );
    assert.deepEqual(archived, {
      id: "pay_retained",
      owner_id: null,
      user_email: "deleted@example.com",
    });
  } finally {
    await db.close();
  }
});
test("subscriptions: one open per user, unpaid checkouts reused or replaced, events ordered, old ones cannot take over", async () => {
  const db = await migratedDb();
  try {
    const owner = await user(db);
    const claim = async (product = "pro_month", currency = "INR", replace: string | null = null) =>
      (
        await one<{ c: { state: string; id?: string; razorpay_id?: string } }>(
          db,
          "select public.claim_subscription_slot($1,$2,$3,$4) as c",
          [owner, product, currency, replace],
        )
      ).c;
    const sync = async (id: string, status: string, at: string, end: string | null = null) =>
      (
        await one<{ ok: boolean }>(
          db,
          "select public.sync_subscription($1,$2,'pro_month','INR',$3,$4,$5) as ok",
          [id, owner, status, end, at],
        )
      ).ok;
    const account = () =>
      one<{
        plan: string;
        plan_status: string | null;
        razorpay_subscription_id: string | null;
        plan_renews_at: Date | null;
      }>(db, "select * from billing_accounts where owner_id=$1", [owner]);
    // Repeated clicks: the slot is taken until the Razorpay id is attached.
    const first = await claim();
    assert.equal(first.state, "new");
    assert.equal((await claim()).state, "busy");
    await db.query("update subscriptions set razorpay_id='sub_a', status='created' where id=$1", [
      first.id,
    ]);
    // Same plan: reuse. Other plan: replace (the caller cancels sub_a at Razorpay), then a new slot.
    assert.deepEqual(await claim(), { state: "reuse", razorpay_id: "sub_a" });
    assert.deepEqual(await claim("pro_year"), { state: "replace", razorpay_id: "sub_a" });
    assert.equal((await claim("pro_year", "INR", "sub_a")).state, "new");
    assert.equal(
      (
        await one<{ status: string }>(
          db,
          "select status from subscriptions where razorpay_id='sub_a'",
        )
      ).status,
      "cancelled",
    );
    // The database itself refuses a second open subscription.
    await assert.rejects(
      db.query(
        "insert into subscriptions(owner_id, product_id, currency, status) values ($1,'pro_month','INR','active')",
        [owner],
      ),
      /subscriptions_one_open/,
    );
    // Ordered events for the current subscription.
    await db.query(
      "update subscriptions set razorpay_id='sub_b', status='created', product_id='pro_month' where owner_id=$1 and status='creating'",
      [owner],
    );
    assert.equal(
      await sync("sub_b", "active", "2026-02-01T00:00:00Z", "2026-03-01T00:00:00Z"),
      true,
    );
    const current = await account();
    assert.deepEqual(
      [current.plan, current.plan_status, current.razorpay_subscription_id],
      ["pro_month", "active", "sub_b"],
    );
    assert.equal(current.plan_renews_at?.toISOString(), "2026-03-01T00:00:00.000Z");
    assert.equal(
      await sync("sub_b", "halted", "2026-01-15T00:00:00Z"),
      false,
      "an older event is ignored",
    );
    assert.equal((await account()).plan_status, "active");
    assert.equal(await sync("sub_b", "halted", "2026-02-10T00:00:00Z"), true);
    assert.equal((await account()).plan_status, "past_due");
    assert.equal(await sync("sub_b", "active", "2026-02-10T12:00:00Z"), true);
    assert.equal((await account()).plan_status, "active");
    // A different subscription cannot replace the current one while it is open.
    assert.equal(
      await sync("sub_old", "active", "2026-02-11T00:00:00Z", "2026-03-11T00:00:00Z"),
      false,
    );
    assert.equal((await account()).razorpay_subscription_id, "sub_b");
    // Cancelling at period end keeps the plan running and frees the slot for a new subscription.
    assert.equal(
      (
        await one<{ ok: boolean }>(
          db,
          "select public.schedule_subscription_cancel('sub_b',$1,false) as ok",
          [owner],
        )
      ).ok,
      true,
    );
    assert.equal((await account()).plan_status, "cancelled");
    assert.equal((await claim()).state, "new");
    // The end of that subscription is final: a late "active" event cannot revive it.
    assert.equal(
      await sync("sub_b", "cancelled", "2026-02-20T00:00:00Z", "2026-03-01T00:00:00Z"),
      true,
    );
    assert.equal(await sync("sub_b", "active", "2026-02-21T00:00:00Z"), false);
    assert.equal(
      (
        await one<{ status: string }>(
          db,
          "select status from subscriptions where razorpay_id='sub_b'",
        )
      ).status,
      "cancelled",
    );
    assert.equal((await account()).plan_status, "cancelled");
    // A subscription that keeps failing is replaced as the current plan by one that is paying.
    const payer = await user(db, "p@example.com");
    const syncFor = async (id: string, status: string, at: string) =>
      (
        await one<{ ok: boolean }>(
          db,
          "select public.sync_subscription($1,$2,'pro_month','INR',$3,null,$4) as ok",
          [id, payer, status, at],
        )
      ).ok;
    assert.equal(await syncFor("sub_h1", "halted", "2026-02-01T00:00:00Z"), true);
    assert.equal(await syncFor("sub_h2", "active", "2026-02-05T00:00:00Z"), true);
    assert.equal(
      (
        await one<{ razorpay_subscription_id: string; plan_status: string }>(
          db,
          "select razorpay_subscription_id, plan_status from billing_accounts where owner_id=$1",
          [payer],
        )
      ).razorpay_subscription_id,
      "sub_h2",
    );
    // Another user's subscription id is never touched.
    const other = await user(db, "o@example.com");
    assert.equal(
      (
        await one<{ ok: boolean }>(
          db,
          "select public.sync_subscription('sub_b',$1,'pro_month','INR','active',null,now()) as ok",
          [other],
        )
      ).ok,
      false,
    );
  } finally {
    await db.close();
  }
});
test("renewal payments are credited once and move the plan to the new period", async () => {
  const db = await migratedDb();
  try {
    const owner = await user(db);
    const renewal = (id: string, at: string) => ({
      id,
      owner_id: owner,
      kind: "plan",
      product_id: "pro_month",
      amount: 44900,
      currency: "INR",
      credits: 600,
      status: "captured",
      razorpay_subscription_id: "sub_r",
      invoice_id: "inv_" + id,
      created_at: at,
    });
    const pay = async (p: unknown, end: string) =>
      (
        await one<{ ok: boolean }>(db, "select public.apply_payment($1::jsonb,$2) as ok", [
          json(p),
          end,
        ])
      ).ok;
    const credits = async () =>
      (await one<{ b: number }>(db, "select public.ai_credit_balance($1) as b", [owner])).b;
    assert.equal(
      await pay(renewal("pay_m1", "2026-01-01T00:00:00Z"), "2026-02-01T00:00:00Z"),
      true,
    );
    assert.equal(
      await pay(renewal("pay_m2", "2026-02-01T00:00:00Z"), "2026-03-01T00:00:00Z"),
      true,
    );
    // A missed webhook recovered later, and the webhook arriving after the recovery: no second credit.
    assert.equal(
      await pay(renewal("pay_m2", "2026-02-01T00:00:00Z"), "2026-03-01T00:00:00Z"),
      false,
    );
    assert.equal(await credits(), 20 + 1200);
    const receipt = await one<{ receipt_snapshot: Record<string, unknown>; invoice_id: string }>(
      db,
      "select receipt_snapshot, invoice_id from payments where id='pay_m1'",
    );
    assert.equal(receipt.invoice_id, "inv_pay_m1");
    assert.equal(receipt.receipt_snapshot.subscription_id, "sub_r");
    assert.equal(receipt.receipt_snapshot.invoice_id, "inv_pay_m1");
    assert.equal(receipt.receipt_snapshot.amount_minor, 44900);
    // Recovering an older payment must not move the plan back.
    assert.equal(
      await pay(renewal("pay_m0", "2025-12-01T00:00:00Z"), "2026-01-01T00:00:00Z"),
      true,
    );
    const a = await one<{ plan_renews_at: Date; razorpay_subscription_id: string }>(
      db,
      "select plan_renews_at, razorpay_subscription_id from billing_accounts where owner_id=$1",
      [owner],
    );
    assert.equal(a.plan_renews_at.toISOString(), "2026-03-01T00:00:00.000Z");
    assert.equal(a.razorpay_subscription_id, "sub_r");
    assert.equal(
      Number(
        (
          await one<{ n: string }>(
            db,
            "select count(*) as n from subscriptions where owner_id=$1",
            [owner],
          )
        ).n,
      ),
      1,
    );
  } finally {
    await db.close();
  }
});
test("refunds: partial refunds are recorded without touching credits, full refunds reclaim only unused credits", async () => {
  const db = await migratedDb();
  try {
    const owner = await user(db);
    const credits = async () =>
      (await one<{ b: number }>(db, "select public.ai_credit_balance($1) as b", [owner])).b;
    const refund = async (
      id: string,
      amount: number,
      status: string,
      payment = "pay_1",
      createdAt?: string,
    ) =>
      (
        await one<{ r: string }>(db, "select public.apply_refund($1::jsonb) as r", [
          json({ id, payment_id: payment, amount, status, razorpay_created_at: createdAt }),
        ])
      ).r;
    const payment = () =>
      one<{ status: string; refunded_amount: number }>(
        db,
        "select status, refunded_amount from payments where id='pay_1'",
      );
    await db.query("select public.apply_payment($1::jsonb)", [
      json({
        id: "pay_1",
        owner_id: owner,
        kind: "pack",
        product_id: "starter",
        amount: 9900,
        currency: "INR",
        credits: 120,
        status: "captured",
      }),
    ]);
    const originalSnapshot = (
      await one<{ receipt_snapshot: Record<string, unknown> }>(
        db,
        "select receipt_snapshot from payments where id='pay_1'",
      )
    ).receipt_snapshot;
    assert.equal(await credits(), 140);
    assert.equal(await refund("r0", 100, "processed", "pay_missing"), "unknown_payment");
    const other = await user(db, "late-refund@example.com");
    const latePayment = {
      id: "pay_late",
      owner_id: other,
      kind: "pack",
      product_id: "try",
      amount: 100,
      currency: "INR",
      credits: 10,
      status: "failed",
      razorpay_order_id: "order_late",
    };
    await db.query("select public.apply_payment($1::jsonb)", [json(latePayment)]);
    assert.equal(
      (
        await one<{ r: string }>(db, "select public.apply_refund($1::jsonb) as r", [
          json({ id: "rfnd_late", payment_id: "pay_late", amount: 100, status: "processed" }),
        ])
      ).r,
      "uncaptured_payment",
    );
    assert.equal(
      Number(
        (
          await one<{ count: string }>(
            db,
            "select count(*) as count from payment_refunds where id='rfnd_late'",
          )
        ).count,
      ),
      0,
      "a refund is deferred until the captured payment is settled",
    );
    await db.query("select public.apply_payment($1::jsonb)", [
      json({ ...latePayment, status: "captured" }),
    ]);
    assert.equal(
      (
        await one<{ r: string }>(db, "select public.apply_refund($1::jsonb) as r", [
          json({ id: "rfnd_late", payment_id: "pay_late", amount: 100, status: "processed" }),
        ])
      ).r,
      "refunded",
    );
    assert.equal(
      (await one<{ b: number }>(db, "select public.ai_credit_balance($1) as b", [other])).b,
      20,
      "the captured credits are reversed once after settlement",
    );
    assert.equal(
      (
        await one<{ r: string }>(db, "select public.apply_refund($1::jsonb) as r", [
          json({ id: "rfnd_late", payment_id: "pay_1", amount: 100, status: "processed" }),
        ])
      ).r,
      "refund_mismatch",
      "a provider refund id cannot be rebound to a different payment or amount",
    );
    // Pending and failed refunds are recorded but count for nothing; the reason is kept.
    assert.equal(await refund("r1", 3000, "pending"), "recorded");
    assert.equal(await refund("r2", 3000, "failed"), "recorded");
    assert.deepEqual(await payment(), { status: "captured", refunded_amount: 0 });
    // A partial refund: recorded, flagged for review, credits unchanged.
    assert.equal(
      await refund("r1", 3000, "processed", "pay_1", "2026-11-28T08:00:00Z"),
      "recorded",
    );
    assert.equal(
      (
        await one<{ razorpay_created_at: Date }>(
          db,
          "select razorpay_created_at from payment_refunds where id='r1'",
        )
      ).razorpay_created_at.toISOString(),
      "2026-11-28T08:00:00.000Z",
    );
    assert.equal(
      await refund("r1", 3000, "processed"),
      "recorded",
      "a repeated event is not counted twice",
    );
    assert.equal(
      await refund("r1", 3000, "failed"),
      "recorded",
      "a processed refund is never downgraded",
    );
    assert.deepEqual(await payment(), { status: "captured", refunded_amount: 3000 });
    assert.equal(await credits(), 140);
    assert.equal(
      (
        await one<{ needs_review: boolean }>(
          db,
          "select needs_review from payment_refunds where id='r1'",
        )
      ).needs_review,
      true,
    );
    // Spend some credits, then the refunds add up to the full amount: only unused credits come back.
    await db.query("select public.reserve_ai_credit($1,$2,'questions',100)", [owner, randomUUID()]);
    assert.equal(await credits(), 40);
    assert.equal(await refund("r3", 6900, "processed"), "refunded");
    assert.deepEqual(await payment(), { status: "refunded", refunded_amount: 9900 });
    assert.deepEqual(
      (
        await one<{ receipt_snapshot: Record<string, unknown> }>(
          db,
          "select receipt_snapshot from payments where id='pay_1'",
        )
      ).receipt_snapshot,
      originalSnapshot,
      "refund updates preserve the original receipt snapshot",
    );
    assert.equal(await credits(), 0, "the balance never goes below zero");
    assert.equal(
      await refund("r4", 100, "processed"),
      "recorded",
      "nothing more is taken once refunded",
    );
    assert.equal(await credits(), 0);
    assert.equal(
      (
        await one<{ reason: string; delta: number }>(
          db,
          "select reason, delta from public.credit_ledger($1, 100) order by created_at desc, delta limit 1",
          [owner],
        )
      ).reason,
      "refund",
    );
    assert.equal(
      (
        await one<{ failure_reason: string | null }>(
          db,
          "select failure_reason from payment_refunds where id='r2'",
        )
      ).failure_reason,
      null,
    );
  } finally {
    await db.close();
  }
});
test("webhook events are claimed once, and the reconciliation lock excludes overlapping runs", async () => {
  const db = await migratedDb();
  try {
    const claim = async () =>
      (
        await one<{ c: boolean }>(
          db,
          "select public.claim_webhook_event('evt_1','payment.captured') as c",
        )
      ).c;
    assert.equal(await claim(), true);
    assert.equal(await claim(), true, "an attempt that did not finish is retried");
    await db.query("update webhook_events set processed_at = now() where id='evt_1'");
    assert.equal(await claim(), false);
    const lock = async () =>
      (await one<{ l: boolean }>(db, "select public.try_lock_job('reconcile', 300) as l")).l;
    assert.equal(await lock(), true);
    assert.equal(await lock(), false);
    await db.query("update billing_jobs set locked_until = now() - interval '1 second'");
    assert.equal(await lock(), true, "a crashed run's lock expires");
  } finally {
    await db.close();
  }
});
test("existing subscribers are carried into the registry and keep their plan", async () => {
  const db = new PGlite();
  try {
    await db.exec(authFixture);
    const files = (await readdir("supabase/migrations/")).filter((f) => f.endsWith(".sql")).sort();
    const boundary = "20261129090000_billing_hardening.sql";
    assert.ok(files.includes(boundary), "registry introduction must exist");
    for (const f of files.filter((name) => name < boundary))
      await db.exec(await readFile("supabase/migrations/" + f, "utf8"));
    const owner = await user(db);
    await db.query(
      "update billing_accounts set plan='pro_year', plan_status='cancelled', plan_renews_at='2030-01-01', razorpay_subscription_id='sub_legacy' where owner_id=$1",
      [owner],
    );
    await db.query(
      "insert into payments(id, owner_id, kind, product_id, amount, currency, credits, status, razorpay_subscription_id) values ('pay_old',$1,'plan','pro_year',50,'USD',7200,'captured','sub_legacy'), ('pay_ref',$1,'pack','try',100,'INR',10,'refunded',null)",
      [owner],
    );
    await db.query("select public.add_credit_grant($1,'plan','pay_old',7200,'Legacy plan')", [
      owner,
    ]);
    for (const f of files.filter((name) => name >= boundary))
      await db.exec(await readFile("supabase/migrations/" + f, "utf8"));
    assert.equal(
      (await one<{ b: number }>(db, "select public.ai_credit_balance($1) as b", [owner])).b,
      7220,
    );
    assert.equal(
      (
        await one<{ owner_id: string }>(
          db,
          "select owner_id from payments where id='pay_old' and razorpay_subscription_id='sub_legacy'",
        )
      ).owner_id,
      owner,
    );
    const s = await one<{
      product_id: string;
      currency: string;
      status: string;
      cancel_scheduled: boolean;
    }>(
      db,
      "select product_id, currency, status, cancel_scheduled from subscriptions where razorpay_id='sub_legacy'",
    );
    assert.deepEqual(s, {
      product_id: "pro_year",
      currency: "USD",
      status: "active",
      cancel_scheduled: true,
    });
    assert.equal(
      (
        await one<{ plan: string }>(db, "select plan from billing_accounts where owner_id=$1", [
          owner,
        ])
      ).plan,
      "pro_year",
    );
    const p = (
      await db.query<{
        id: string;
        receipt_no: number;
        refunded_amount: number;
        receipt_snapshot: Record<string, unknown>;
      }>(
        "select id, receipt_no, refunded_amount, receipt_snapshot from payments order by receipt_no",
      )
    ).rows;
    assert.deepEqual(
      p.map((r) => [r.id, Number(r.receipt_no), r.refunded_amount]),
      [
        ["pay_old", 1, 0],
        ["pay_ref", 2, 100],
      ],
    );
    assert.equal(p[0].receipt_snapshot.payment_id, "pay_old");
    assert.equal(p[0].receipt_snapshot.amount_minor, 50);
    assert.equal(p[0].receipt_snapshot.product_id, "pro_year");
    assert.equal(p[0].receipt_snapshot.customer instanceof Object, true);
  } finally {
    await db.close();
  }
});
test("new billing tables and functions are not reachable by clients", async () => {
  const db = await migratedDb();
  try {
    await db.exec("set role authenticated");
    for (const sql of [
      "select * from public.subscriptions",
      "select * from public.payment_refunds",
      "select * from public.webhook_events",
      "select * from public.billing_jobs",
      "select * from public.billing_job_runs",
      "select * from public.admin_audit_log",
      "select public.apply_refund('{}'::jsonb)",
      "select public.sync_subscription('s', gen_random_uuid(), 'pro_month', 'INR', 'active', null, now())",
      "select public.claim_subscription_slot(gen_random_uuid(), 'pro_month', 'INR')",
      "select public.schedule_subscription_cancel('s', gen_random_uuid(), false)",
      "select public.claim_admin_subscription_cancel(gen_random_uuid(), 's', gen_random_uuid())",
      "select public.try_lock_job('x', 1)",
      "select nextval('public.receipt_seq')",
    ])
      await assert.rejects(db.query(sql), /permission denied/, sql);
  } finally {
    await db.close();
  }
});
test("service-only settlement captures a receipt without granting service access to auth.users", async () => {
  const db = await migratedDb();
  try {
    const owner = await user(db, "receipt@example.test");
    const body = {
      id: "pay_service",
      owner_id: owner,
      kind: "pack",
      product_id: "starter",
      amount: 9900,
      currency: "INR",
      credits: 120,
      status: "captured",
      razorpay_order_id: "order_service",
    };
    for (const role of ["anon", "authenticated"]) {
      await db.exec("set role " + role);
      await assert.rejects(
        db.query("select public.apply_payment($1)", [json(body)]),
        /permission denied/,
      );
      await db.exec("reset role");
    }
    await db.exec("set role service_role");
    await assert.rejects(db.query("select email from auth.users"), /permission denied/);
    assert.equal(
      (await one<{ ok: boolean }>(db, "select public.apply_payment($1) as ok", [json(body)])).ok,
      true,
    );
    const receipt = await one<{ email: string; receipt_no: number }>(
      db,
      "select receipt_snapshot->'customer'->>'email' as email, receipt_no from public.payments where id=$1",
      [body.id],
    );
    assert.equal(receipt.email, "receipt@example.test");
    assert.equal(Number(receipt.receipt_no), 1);
    await assert.rejects(
      db.query("select public.apply_payment($1)", [json({ ...body, amount: body.amount + 1 })]),
      /conflicts with recorded payment/,
    );
    await db.query("select public.apply_payment($1)", [
      json({ ...body, id: "pay_failed", status: "failed" }),
    ]);
    await assert.rejects(
      db.query("select public.apply_payment($1)", [
        json({ ...body, id: "pay_failed", credits: 121 }),
      ]),
      /conflicts with recorded payment/,
    );
    assert.equal(
      (
        await one<{ status: string }>(
          db,
          "select status from public.payments where id='pay_failed'",
        )
      ).status,
      "failed",
    );
  } finally {
    await db.close();
  }
});

test("admin credit adjustments audit one authorized intent and apply the live balance limit", async () => {
  const db = await migratedDb();
  try {
    const admin = await user(db);
    const backupAdmin = await user(db);
    const target = await user(db);
    const other = await user(db);
    await db.query("update public.billing_accounts set role='admin' where owner_id=$1", [admin]);
    await db.query("update public.billing_accounts set role='admin' where owner_id=$1", [
      backupAdmin,
    ]);
    const adjust = async (
      n: number,
      request = randomUUID(),
      note = "Correction",
      actor = admin,
      owner = target,
    ) =>
      (
        await one<{ result: string }>(
          db,
          "select public.adjust_admin_credits($1,$2,$3,$4,$5) as result",
          [owner, actor, request, n, note],
        )
      ).result;
    const balance = async () =>
      (
        await one<{ balance: number }>(db, "select public.ai_credit_balance($1) as balance", [
          target,
        ])
      ).balance;
    const id = randomUUID();
    for (const role of ["anon", "authenticated"]) {
      await db.exec("set role " + role);
      await assert.rejects(adjust(1), /permission denied/);
      await db.exec("reset role");
    }
    await db.exec("set role service_role");
    assert.equal(await adjust(10, id), "applied");
    assert.equal(await adjust(10, id), "applied");
    for (const request of [
      adjust(11, id),
      adjust(10, id, "Different reason"),
      adjust(10, id, "Correction", admin, other),
    ]) {
      assert.equal(await request, "conflict");
    }
    assert.equal(await adjust(-5), "applied");
    assert.equal(await adjust(-26), "insufficient");
    assert.equal(await adjust(0), "invalid");
    assert.equal(await adjust(100001), "invalid");
    assert.equal(await adjust(1, randomUUID(), " "), "invalid");
    assert.equal(await adjust(1, randomUUID(), "Correction", target), "forbidden");
    await db.exec("begin");
    assert.equal(await adjust(-25), "applied");
    await db.exec("rollback");
    assert.equal(await balance(), 25);
    const ledger = await db.query<{ amount: number; admin_actor: string }>(
      "select amount,admin_actor from private.ai_credit_grants where owner_id=$1 and source='admin' order by amount",
      [target],
    );
    assert.deepEqual(ledger.rows, [
      { amount: -5, admin_actor: admin },
      { amount: 10, admin_actor: admin },
    ]);
    const adjustments = await db.query<{
      admin_id: string;
      affected_user_id: string;
      reason: string;
      previous_state: { credits: number };
      new_state: { credits: number; delta: number };
      result: string;
    }>(
      "select admin_id,affected_user_id,reason,previous_state,new_state,result from public.admin_audit_log where action='credit.adjust' order by id",
    );
    assert.equal(adjustments.rows.length, 2);
    assert.deepEqual(
      adjustments.rows.map(({ admin_id, affected_user_id, reason, result }) => ({
        admin_id,
        affected_user_id,
        reason,
        result,
      })),
      [
        { admin_id: admin, affected_user_id: target, reason: "Correction", result: "success" },
        { admin_id: admin, affected_user_id: target, reason: "Correction", result: "success" },
      ],
    );
    assert.deepEqual(
      adjustments.rows.map(
        ({ previous_state, new_state }) => new_state.credits - previous_state.credits,
      ),
      [10, -5],
    );
    await db.exec("reset role");
    await db.query("update public.billing_accounts set status='suspended' where owner_id=$1", [
      admin,
    ]);
    assert.equal(await adjust(1), "forbidden");
  } finally {
    await db.close();
  }
});

test("admin user listing filters and sorts by current subscription state", async () => {
  const db = await migratedDb();
  try {
    const active = await user(db, "active@example.test");
    const ending = await user(db, "ending@example.test");
    const noPlan = await user(db, "free@example.test");
    await db.query(
      "insert into public.subscriptions(owner_id,product_id,currency,status,razorpay_id,cancel_scheduled) values ($1,'pro_month','INR','active','sub_active',false),($2,'pro_year','INR','active','sub_ending',true)",
      [active, ending],
    );
    await db.query(
      "update public.billing_accounts set razorpay_subscription_id='sub_active' where owner_id=$1",
      [active],
    );
    await db.query(
      "update public.billing_accounts set razorpay_subscription_id='sub_ending' where owner_id=$1",
      [ending],
    );
    const activeRows = await db.query<{ id: string; subscription_status: string }>(
      "select id,subscription_status from public.admin_users(p_subscription_status=>'active')",
    );
    assert.deepEqual(activeRows.rows, [{ id: active, subscription_status: "active" }]);
    const endingRows = await db.query<{ id: string; subscription_status: string }>(
      "select id,subscription_status from public.admin_users(p_subscription_status=>'cancelled')",
    );
    assert.deepEqual(endingRows.rows, [{ id: ending, subscription_status: "cancelled" }]);
    const sorted = await db.query<{ id: string; subscription_status: string }>(
      "select id,subscription_status from public.admin_users(p_sort=>'subscription_status',p_desc=>false)",
    );
    assert.equal(sorted.rows.length, 3);
    assert.deepEqual(
      sorted.rows.map((row) => row.subscription_status),
      ["active", "cancelled", "none"],
    );
    assert.equal(sorted.rows.at(-1)?.id, noPlan);
  } finally {
    await db.close();
  }
});

test("admin subscription cancellation claims serialize duplicate requests and preserve the last admin", async () => {
  const db = await migratedDb();
  try {
    const owner = await user(db, "subscription-owner@example.test");
    const token = randomUUID();
    const duplicate = randomUUID();
    await db.query(
      "insert into public.subscriptions(owner_id,product_id,currency,status,razorpay_id) values ($1,'pro_month','INR','active','sub_claim')",
      [owner],
    );
    assert.equal(
      (
        await one<{ claimed: boolean }>(
          db,
          "select public.claim_admin_subscription_cancel($1,'sub_claim',$2) as claimed",
          [owner, token],
        )
      ).claimed,
      true,
    );
    assert.equal(
      (
        await one<{ claimed: boolean }>(
          db,
          "select public.claim_admin_subscription_cancel($1,'sub_claim',$2) as claimed",
          [owner, duplicate],
        )
      ).claimed,
      false,
    );
    assert.equal(
      (
        await one<{ token: string }>(
          db,
          "select admin_cancel_token as token from subscriptions where razorpay_id='sub_claim'",
        )
      ).token,
      token,
    );

    const admin = await user(db, "only-admin@example.test");
    await db.query("update public.billing_accounts set role='super_admin' where owner_id=$1", [
      admin,
    ]);
    await assert.rejects(
      db.query("update public.billing_accounts set status='suspended' where owner_id=$1", [admin]),
      /cannot remove the last active administrator/,
    );
    await assert.rejects(
      db.query("delete from auth.users where id=$1", [admin]),
      /cannot remove the last active administrator/,
    );
  } finally {
    await db.close();
  }
});

test("conditional expiry preserves a renewed or replaced plan and returns current state on retry", async () => {
  const db = await migratedDb();
  try {
    const owner = await user(db);
    const expired = "2020-01-01";
    const future = "2099-01-01";
    const expire = () =>
      one<{ plan: string; plan_status: string | null; razorpay_subscription_id: string | null }>(
        db,
        "select * from public.expire_cancelled_plan($1,'sub_old','pro_month',$2)",
        [owner, expired],
      );
    const set = (status: string, id: string, date: string) =>
      db.query(
        "update public.billing_accounts set plan='pro_month',plan_status=$2,razorpay_subscription_id=$3,plan_renews_at=$4 where owner_id=$1",
        [owner, status, id, date],
      );
    await set("active", "sub_old", expired);
    assert.equal((await expire()).plan_status, "active");
    await set("cancelled", "sub_old", future);
    assert.equal((await expire()).plan, "pro_month");
    await set("cancelled", "sub_new", expired);
    assert.equal((await expire()).razorpay_subscription_id, "sub_new");
    await set("cancelled", "sub_old", expired);
    assert.equal((await expire()).plan, "free");
    assert.equal((await expire()).plan, "free");
  } finally {
    await db.close();
  }
});

test("authenticated table policies follow live suspension and reactivation", async () => {
  const db = await migratedDb();
  try {
    const owner = await user(db);
    const setStatus = (status: string) =>
      db.query("update public.billing_accounts set status=$2 where owner_id=$1", [owner, status]);
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [owner]);
    for (const active of [true, false, true]) {
      await setStatus(active ? "active" : "suspended");
      await db.exec("set role authenticated");
      const profile = await db.query("select id from public.profiles where id=$1", [owner]);
      assert.equal(profile.rows.length, Number(active));
      const updated = await db.query(
        "update public.profiles set name='Test name' where id=$1 returning id",
        [owner],
      );
      assert.equal(updated.rows.length, Number(active));
      for (const rpc of [
        "public.reserve_ai_credit($1, gen_random_uuid(),'questions',1)",
        "public.examify_sessions($1)",
      ])
        await assert.rejects(db.query("select " + rpc, [owner]), /permission denied/);
      await db.exec("reset role");
    }
  } finally {
    await db.close();
  }
});

test("checkout and deletion fences preserve unresolved subscriptions and recheck recurring IDs at auth deletion", async () => {
  const db = await migratedDb();
  try {
    const owner = await user(db);
    const token = randomUUID();
    const other = randomUUID();
    const begin = async (key: string) =>
      (
        await one<{ r: { state: string; subscription_ids?: string[] } }>(
          db,
          "select public.begin_account_deletion($1,$2) as r",
          [owner, key],
        )
      ).r;
    const auth = async (ids: string[]) =>
      (
        await one<{ r: boolean }>(db, "select public.authorize_account_deletion($1,$2,$3) as r", [
          owner,
          token,
          ids,
        ])
      ).r;
    const claim = async () =>
      (
        await one<{ r: { state: string; id: string } }>(
          db,
          "select public.claim_subscription_slot($1,'pro_month','INR') as r",
          [owner],
        )
      ).r;
    const slot = await claim();
    await db.query(
      "update public.subscriptions set created_at=now()-interval '1 day' where id=$1",
      [slot.id],
    );
    assert.equal((await claim()).state, "busy");
    assert.equal((await begin(token)).state, "checkout");
    assert.equal((await claim()).state, "deleting");
    const finish = await one<{ r: boolean }>(
      db,
      "select public.finish_subscription_slot($1,$2,'sub_known') as r",
      [owner, slot.id],
    );
    assert.equal(finish.r, false);
    assert.deepEqual(await begin(token), { state: "ready", subscription_ids: ["sub_known"] });
    assert.equal((await begin(other)).state, "busy");
    assert.equal(await auth([]), false);
    assert.equal(await auth(["sub_known"]), true);
    await db.query(
      "insert into public.subscriptions(owner_id,razorpay_id,product_id,currency,status) values($1,'sub_late','pro_month','INR','halted')",
      [owner],
    );
    await assert.rejects(
      db.query("delete from auth.users where id=$1", [owner]),
      /cancellation must be confirmed/,
    );
    assert.equal(await auth(["sub_known", "sub_late"]), true);
    await db.query("delete from auth.users where id=$1", [owner]);
  } finally {
    await db.close();
  }
});

test("in-flight pack checkouts block deletion until completion and preserve their order facts", async () => {
  const db = await migratedDb();
  try {
    const owner = await user(db);
    const token = randomUUID();
    const deleter = randomUUID();
    const claim = async (t: string) =>
      (
        await one<{ r: boolean }>(
          db,
          "select public.claim_pack_checkout($1,$2,'starter','INR',9900,120) as r",
          [owner, t],
        )
      ).r;
    assert.equal(await claim(token), true);
    const begin = () =>
      one<{ state: string }>(db, "select public.begin_account_deletion($1,$2)->>'state' as state", [
        owner,
        deleter,
      ]);
    assert.equal((await begin()).state, "checkout");
    assert.equal(await claim(randomUUID()), false);
    assert.equal(
      (
        await one<{ r: boolean }>(db, "select public.finish_pack_checkout($1,$2,'order_1') as r", [
          owner,
          token,
        ])
      ).r,
      false,
    );
    assert.equal((await begin()).state, "ready");
    assert.equal(
      (
        await one<{ r: string }>(
          db,
          "select razorpay_order_id as r from public.pack_checkouts where token=$1",
          [token],
        )
      ).r,
      "order_1",
    );
  } finally {
    await db.close();
  }
});
test("captured and fully refunded late packs retain an archived checkout and receipt without allocating credits", async () => {
  const db = await migratedDb();
  try {
    const owner = await user(db);
    const other = await user(db);
    const claim = randomUUID();
    await db.query("select public.claim_pack_checkout($1,$2,'starter','INR',9900,120)", [
      owner,
      claim,
    ]);
    await db.query("select public.finish_pack_checkout($1,$2,'order_late')", [owner, claim]);
    const otherClaim = randomUUID();
    await db.query("select public.claim_pack_checkout($1,$2,'starter','INR',9900,120)", [
      other,
      otherClaim,
    ]);
    await db.query("select public.finish_pack_checkout($1,$2,'order_owned')", [other, otherClaim]);
    await db.query("delete from auth.users where id=$1", [owner]);
    const archived = await one<{ owner_id: string | null }>(
      db,
      "select owner_id from public.pack_checkouts where token=$1",
      [claim],
    );
    assert.equal(archived.owner_id, null);
    const late = {
      id: "pay_late",
      owner_id: null,
      kind: "pack",
      product_id: "starter",
      currency: "INR",
      amount: 9900,
      credits: 120,
      status: "captured",
      razorpay_order_id: "order_late",
    };
    const apply = async (p: Record<string, unknown>) =>
      (await one<{ added: boolean }>(db, "select public.apply_payment($1) as added", [json(p)]))
        .added;
    await db.exec("set role service_role");
    for (const mismatch of [
      { amount: 9999 },
      { credits: 121 },
      { currency: "USD" },
      { product_id: "different" },
      { razorpay_order_id: "order_owned" },
      { razorpay_order_id: "order_missing" },
      { razorpay_subscription_id: "sub_other" },
    ]) {
      await assert.rejects(
        apply({ ...late, ...mismatch }),
        /Archived checkout does not match payment/,
      );
    }
    assert.equal(await apply(late), false);
    assert.equal(await apply(late), false);
    const saved = await one<{
      receipt: string;
      owner_id: string | null;
      status: string;
      receipt_no: number;
    }>(
      db,
      "select receipt_snapshot->>'order_id' as receipt,owner_id,status,receipt_no from public.payments where id=$1",
      [late.id],
    );
    assert.equal(saved.receipt, "order_late");
    assert.equal(saved.owner_id, null);
    assert.equal(saved.status, "captured");
    assert.ok(Number(saved.receipt_no) > 0);
    assert.equal(await apply({ ...late, id: "pay_archived_refund", status: "refunded" }), false);
    const refunded = await one<{ amount: number }>(
      db,
      "select refunded_amount as amount from public.payments where id='pay_archived_refund'",
    );
    assert.equal(refunded.amount, 9900);
    assert.equal(
      (
        await db.query(
          "select id from private.ai_credit_grants where external_reference in ('pay_late','pay_archived_refund')",
        )
      ).rows.length,
      0,
    );
  } finally {
    await db.close();
  }
});

test("provider-confirmed full refunds create one receipt, preserve the full amount and debit previously captured payments only via the refund ledger", async () => {
  const db = await migratedDb();
  try {
    const owner = await user(db);
    const payment = {
      id: "pay_full",
      owner_id: owner,
      kind: "pack",
      product_id: "starter",
      amount: 9900,
      currency: "INR",
      credits: 120,
      razorpay_order_id: "order_full",
    };
    await db.exec("set role service_role");
    const apply = async (p: Record<string, unknown>) =>
      (await one<{ granted: boolean }>(db, "select public.apply_payment($1) as granted", [json(p)]))
        .granted;
    const balance = async () =>
      (await one<{ b: number }>(db, "select public.ai_credit_balance($1) as b", [owner])).b;
    const refund = async (id: string, paymentId: string, amount: number) =>
      db.query("select public.apply_refund($1)", [
        json({ id, payment_id: paymentId, amount, status: "processed" }),
      ]);
    const record = (id: string) =>
      one<{
        status: string;
        refunded_amount: number;
        receipt_no: number;
        receipt_snapshot: { payment_status: string };
      }>(
        db,
        "select status,refunded_amount,receipt_no,receipt_snapshot from public.payments where id=$1",
        [id],
      );
    for (const previous of ["new", "pending", "failed"]) {
      const id = payment.id + previous;
      if (previous !== "new") {
        await apply({ ...payment, id, status: previous });
        await assert.rejects(
          apply({ ...payment, id, status: "refunded", currency: "USD" }),
          /conflicts with recorded payment/,
        );
        assert.equal((await record(id)).status, previous);
      }
      assert.equal(await apply({ ...payment, id, status: "refunded" }), false);
      const saved = await record(id);
      assert.equal(saved.status, "refunded");
      assert.equal(saved.refunded_amount, 9900);
      assert.equal(saved.receipt_snapshot.payment_status, "refunded");
      assert.ok(Number(saved.receipt_no) > 0);
      assert.equal(await apply({ ...payment, id, status: "refunded" }), false);
      assert.equal(await apply({ ...payment, id, status: "captured" }), false);
      await refund("refund_partial" + previous, id, 4000);
      assert.equal((await record(id)).refunded_amount, 9900);
      assert.equal((await record(id)).receipt_no, saved.receipt_no);
      assert.equal(await balance(), 20);
    }
    assert.equal(await apply({ ...payment, status: "captured" }), true);
    assert.equal(await apply({ ...payment, status: "refunded" }), false);
    assert.equal((await record(payment.id)).status, "captured");
    assert.equal(await balance(), 140);
    await refund("refund_full", payment.id, 9900);
    assert.equal((await record(payment.id)).status, "refunded");
    assert.equal(await balance(), 20);
  } finally {
    await db.close();
  }
});
