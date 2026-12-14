import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { migratedDb } from "./billing-test-db";

test("provider spend is fenced by service role, current actor, owner, budget, concurrency and cooldown", async (t) => {
  const db = await migratedDb();
  t.after(() => db.close());
  const [owner, other, actor, credit, second, request] = Array.from({ length: 6 }, () =>
    randomUUID(),
  );
  await db.query("insert into auth.users(id) values ($1),($2),($3)", [owner, other, actor]);
  await db.query("update billing_accounts set role='super_admin' where owner_id=$1", [actor]);
  await db.exec("set role service_role");
  for (const id of [credit, second])
    await db.query("select reserve_ai_credit($1,$2,'questions',0)", [owner, id]);
  const query = async (sql: string, params: unknown[]) =>
    (await db.query<{ v: string }>("select " + sql + " as v", params)).rows[0].v;
  const policy = { userDay: 100, userMonth: 150, day: 200, month: 300, rpm: 10, concurrency: 1 };
  const admit = (id = credit, req = request, user = owner, limits = policy) =>
    query("admit_ai_provider($1,$2,$3,'questions','openai','mock','v1',90,$4)->>'status'", [
      user,
      id,
      req,
      limits,
    ]);
  const pause = (user: string, switchOn: boolean) =>
    query("pause_ai_provider($1,$2)", [user, switchOn]);
  await assert.rejects(pause(owner, true), /Access denied/);
  await pause(actor, true);
  assert.equal(await admit(), "paused");
  await pause(actor, false);
  assert.equal(await admit(credit, request, other), "invalid");
  assert.equal(await admit(), "ok");
  assert.equal(await admit(), "duplicate");
  assert.equal(await admit(second, randomUUID()), "busy");
  const finish = (amount: number) =>
    query("finish_ai_provider($1,$2,'success',10,5,2,$3,0)", [request, credit, amount]);
  await finish(60);
  await finish(0);
  assert.equal(await admit(second, randomUUID()), "budget");
  assert.equal(
    await admit(second, randomUUID(), owner, { ...policy, userDay: 1000, rpm: 1 }),
    "busy",
  );
  await db.exec("reset role");
  assert.equal(
    (
      await db.query<{ n: number }>(
        "select count(*)::int as n from admin_audit_log where action='ai.pause'",
      )
    ).rows[0].n,
    2,
  );
  await db.exec(
    "update private.ai_attempts set started_at=date_trunc('month',now() at time zone 'UTC') at time zone 'UTC' - interval '1 minute'; set role service_role",
  );
  const next = randomUUID();
  assert.equal(await admit(second, next), "ok");
  await query("finish_ai_provider($1,$2,'throttled',null,null,null,null,60)", [next, second]);
  assert.equal(await admit(credit, randomUUID()), "cooldown");
  await db.exec(
    "reset role; update billing_accounts set status='suspended' where role='user'; set role service_role",
  );
  assert.equal(await admit(credit, randomUUID()), "invalid");
  for (const role of ["anon", "authenticated"]) {
    await db.exec("reset role; set role " + role);
    await assert.rejects(admit(), /permission denied/);
    await assert.rejects(pause(actor, false), /permission denied/);
    await assert.rejects(db.query("select * from private.ai_attempts"), /permission denied/);
    await assert.rejects(db.query("select ai_usage_summary()"), /permission denied/);
  }
});
