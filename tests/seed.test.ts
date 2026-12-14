import test from "node:test";
import assert from "node:assert/strict";
import { migratedDb } from "./billing-test-db";
import { seedPracticeOwners } from "./seed";

test("repeated practice seeds retain exactly two private owners and one grant per owner",async t=>{
 const db=await migratedDb();
 t.after(()=>db.close());
 const [first]=await seedPracticeOwners(db);
 await seedPracticeOwners(db);
 assert.equal((await db.query("select * from auth.users")).rows.length,2);
 assert.equal((await db.query("select * from private.ai_credit_grants")).rows.length,2);
 await db.exec("set role authenticated");
 await db.query("select set_config('request.jwt.claim.sub',$1,false)",[first]);
 assert.deepEqual((await db.query("select id from profiles")).rows,[{id:first}]);
});
