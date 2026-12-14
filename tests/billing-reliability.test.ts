import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { migratedDb } from "./billing-test-db";
import { addInterval } from "../lib/billing/server";

test("UTC fallback periods clamp the month end and preserve wall time across leap days and DST", () => {
  for (const [date, interval, expected] of [
    ["2028-01-31T23:59:59.500Z", "month", "2028-02-29T23:59:59.500Z"],
    ["2028-02-29T00:00:00Z", "year", "2029-02-28T00:00:00.000Z"],
    ["2026-03-08T01:30:00-05:00", "month", "2026-04-08T06:30:00.000Z"],
    ["2026-12-31T23:59:59Z", "month", "2027-01-31T23:59:59.000Z"],
  ] as const) assert.equal(addInterval(new Date(date), interval).toISOString(), expected);
});

test("service-only event and job leases expire, retry and fence stale completions", async (t) => {
  const db = await migratedDb();
  t.after(() => db.close());
  const first = randomUUID();
  const second = randomUUID();
  const claim = async (token: string, event = "payment.captured") =>
    (await db.query<{ result: string }>("select public.claim_billing_event('evt_a',$1,$2) as result", [event, token])).rows[0].result;
  const lock = async (token: string) =>
    (await db.query<{ result: boolean }>("select public.claim_billing_job('reconcile',$1,300) as result", [token])).rows[0].result;
  await db.exec("set role service_role");
  assert.equal(await claim(first), "claimed");
  assert.equal(await claim(second), "busy");
  assert.equal(await claim(second,"payment.failed"), "conflict");
  assert.equal(await lock(first), true);
  assert.equal(await lock(second), false);
  await db.exec("update webhook_events set locked_until='-infinity'; update billing_jobs set locked_until='-infinity'");
  assert.equal(await claim(second), "claimed");
  assert.equal(await lock(second), true);
  assert.equal((await db.query("update webhook_events set processed_at=now() where id='evt_a' and lease_token=$1", [first])).affectedRows, 0);
  assert.equal((await db.query("update billing_jobs set locked_until='-infinity' where name='reconcile' and lease_token=$1", [first])).affectedRows, 0);
  await db.exec("update webhook_events set error='provider_rejected', lease_token=null, locked_until='-infinity'");
  assert.equal(await claim(first), "claimed");
  await db.exec("update webhook_events set processed_at=now(),error=null");
  assert.equal(await claim(second), "duplicate");
  assert.equal((await db.query<{attempts:number}>("select attempts from webhook_events")).rows[0].attempts, 3);
  for (const role of ["anon", "authenticated"]) {
    await db.exec("reset role; set role " + role);
    await assert.rejects(claim(first), /permission denied/);
    await assert.rejects(lock(first), /permission denied/);
  }
});

test("a grant failure rolls back the payment and receipt together", async (t) => {
  const db = await migratedDb();
  t.after(() => db.close());
  const owner = randomUUID();
  await db.query("insert into auth.users(id) values ($1)", [owner]);
  await db.exec(`create function private.reject_grant() returns trigger language plpgsql as $$
    begin raise exception 'fixture grant failure'; end $$;
    create trigger reject_grant before insert on private.ai_credit_grants for each row execute function private.reject_grant();`);
  await assert.rejects(db.query("select public.apply_payment($1)", [JSON.stringify({
    id:"pay_atomic",owner_id:owner,kind:"pack",product_id:"starter",amount:9900,currency:"INR",credits:120,status:"captured",razorpay_order_id:"order_atomic"
  })]), /fixture grant failure/);
  assert.deepEqual((await db.query("select id from payments")).rows, []);
  assert.equal((await db.query<{balance:number}>("select public.ai_credit_balance($1) as balance",[owner])).rows[0].balance,20);
});
