import { PGlite } from "@electric-sql/pglite";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { readdir,readFile } from "node:fs/promises";
import test from "node:test";
import { authFixture } from "./billing-test-db";
import { catalogQuery } from "./catalog";

test("upgrade legacy rows, rehearse prior readers and restore a disposable PGlite snapshot", async (t) => {
  const files = (await readdir("supabase/migrations")).filter(f=>f.endsWith(".sql")).sort();
  const versions=files.map(f=>f.slice(0,14));
  assert.ok(versions.every(v=>/^\d{14}$/.test(v)));
  assert.equal(new Set(versions).size,versions.length);
  const boundary=files.indexOf("20261130130000_centralized_rbac.sql")+1;
  assert.ok(boundary > 0 && boundary < files.length);
  const owner=randomUUID(), other=randomUUID();
  const db = new PGlite();
  const apply=async(file:string)=>{
    await db.exec(await readFile("supabase/migrations/"+file,"utf8"));
    await db.query("insert into supabase_migrations.schema_migrations(version) values($1)",[file.slice(0,14)]);
  };
  const payment=JSON.stringify({id:"pay_restore",owner_id:owner,kind:"pack",product_id:"starter",amount:9900,currency:"INR",credits:120,status:"captured",razorpay_order_id:"order_restore"});
  const facts = async (client:PGlite) => (await client.query<{balance:number;receipt_snapshot:unknown;refunded_amount:number}>(`
    select p.status,p.receipt_no,p.receipt_snapshot,p.refunded_amount,
      public.ai_credit_balance(p.owner_id) as balance,
      (select count(*) from public.payment_refunds where payment_id=p.id) as refunds
    from public.payments p where id='pay_restore'`)).rows;
  let image:Blob;
  let original, catalog;
  try {
    await db.exec(authFixture + "create schema supabase_migrations; create table supabase_migrations.schema_migrations(version text primary key)");
    for(const file of files.slice(0,boundary)) await apply(file);
    await db.query("insert into auth.users(id) values ($1),($2)",[owner,other]);
    await db.query("select apply_payment($1)",[payment]);
    await db.query("select apply_refund($1)",[JSON.stringify({id:"ref_restore",payment_id:"pay_restore",amount:100,status:"processed"})]);
    original=await facts(db);
    assert.equal(original[0].balance,140);
    assert.ok(original[0].receipt_snapshot);
    assert.equal(original[0].refunded_amount,100);
    await db.exec("select claim_webhook_event('old','payment.captured'); update webhook_events set processed_at=now()");
    for(const file of files.slice(boundary)) await apply(file);
    // The pre-upgrade app can still read and replay previously completed items.
    await db.exec("set role service_role");
    assert.equal((await db.query<{claimed:boolean}>("select claim_webhook_event('old','payment.captured') as claimed")).rows[0].claimed,false);
    assert.equal((await db.query<{credited:boolean}>("select apply_payment($1) as credited",[payment])).rows[0].credited,false);
    await db.exec("reset role");
    assert.deepEqual(await facts(db),original);
    catalog=(await db.query(catalogQuery)).rows;
    image=await db.dumpDataDir();
  } finally {
    await db.close();
  }
  const start=performance.now();
  const restored = new PGlite({loadDataDir:image});
  t.after(()=>restored.close());
  await restored.waitReady;
  const ready = performance.now();
  assert.deepEqual((await restored.query(catalogQuery)).rows,catalog);
  assert.deepEqual((await restored.query<{version:string}>("select version from supabase_migrations.schema_migrations order by version")).rows.map(r=>r.version),versions);
  assert.deepEqual(await facts(restored),original);
  await assert.rejects(restored.query("insert into payment_refunds(id,payment_id,amount,status) values('orphan','absent',1,'pending')"),{code:"23503"});
  await restored.exec("set role authenticated");
  await restored.query("select set_config('request.jwt.claim.sub',$1,false)",[other]);
  assert.deepEqual((await restored.query("select id from profiles")).rows,[{id:other}]);
  await assert.rejects(restored.query("select * from payments"),{code:"42501"});
  await restored.exec("reset role; set role service_role");
  assert.equal((await restored.query<{credited:boolean}>("select apply_payment($1) as credited",[payment])).rows[0].credited,false);
  await restored.exec("reset role");
  assert.deepEqual(await facts(restored),original);
  t.diagnostic(`PGlite image ${image.size} bytes, ready in ${Math.round(ready-start)} ms, checks complete in ${Math.round(performance.now()-start)} ms, ${versions.length} versions, ${catalog.length} catalog entries`);
});
