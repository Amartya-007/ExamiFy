import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { migratedDb } from "./billing-test-db";

test("direct authenticated RLS requires aal2 for enrolled accounts and retains ownership and suspension",async t=>{
  const db=await migratedDb();
  t.after(()=>db.close());
  const owner=randomUUID(),other=randomUUID();
  await db.query("insert into auth.users(id) values ($1),($2)",[owner,other]);
  await db.query("insert into auth.mfa_factors values($1,'verified'),($2,'unverified')",[owner,other]);
  const asUser=async(id:string,aal:string)=>{
    await db.exec("reset role; set role authenticated");
    await db.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claim.aal',$2,false)",[id,aal]);
    return (await db.query("select id from profiles")).rows;
  };
  assert.deepEqual(await asUser(owner,"aal1"),[]);
  assert.equal((await db.query("update profiles set name='blocked' returning id")).rows.length,0);
  assert.deepEqual(await asUser(owner,""),[]);
  assert.deepEqual(await asUser(other,"aal1"),[{id:other}]);
  assert.deepEqual(await asUser(owner,"aal2"),[{id:owner}]);
  assert.equal((await db.query("select user_id from user_preferences")).rows.length,1);
  await db.exec("reset role");
  await db.query("update billing_accounts set status='suspended' where owner_id=$1",[owner]);
  assert.deepEqual(await asUser(owner,"aal2"),[]);
  await db.exec("reset role; set role service_role");
  assert.equal((await db.query("select id from profiles")).rows.length,2);
  await db.exec("reset role; set role anon");
  await assert.rejects(db.query("select id from profiles"),{code:"42501"});
});
