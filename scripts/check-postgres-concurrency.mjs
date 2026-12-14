// Run with tsx. Requires local PostgreSQL binaries on PATH and the node-postgres
// driver (it may be installed in an isolated verification directory via NODE_PATH).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { authFixture } from "../tests/billing-test-db";
import { EnvironmentKeyProvider, encryptString, decryptString } from "../lib/security/crypto/index";
import { checkAiContention } from "./check-ai-contention.mjs";
import { checkFeedbackPlan } from "./check-feedback-plan.mjs";

const { Client } = createRequire(import.meta.url)("pg");
const fixtureParent = await realpath(tmpdir());
const root = await mkdtemp(join(fixtureParent, "examify-pg-"));
const cluster = join(root, "data");
const password = randomUUID();
const clients = [];
let started = false;
const run = (name, args) => execFileSync(name, args, { windowsHide: true, stdio: "ignore" });

try {
  const probe = createServer();
  const port = await new Promise((resolve, reject) => {
    probe.once("error", reject).listen(0, "127.0.0.1", () => resolve(probe.address().port));
  });
  await new Promise((resolve) => probe.close(resolve));
  const pwfile = join(root, "password");
  await writeFile(pwfile, password, { mode: 0o600 });
  run("initdb", [
    "-D",
    cluster,
    "-U",
    "fixture",
    "-A",
    "scram-sha-256",
    "--pwfile",
    pwfile,
    "--no-locale",
    "-E",
    "UTF8",
  ]);
  await rm(pwfile);
  run("pg_ctl", [
    "-D",
    cluster,
    "-l",
    join(root, "postgres.log"),
    "-o",
    `-p ${port} -h 127.0.0.1`,
    "-w",
    "start",
  ]);
  started = true;
  for (let i = 0; i < 3; i++) {
    const client = new Client({
      host: "127.0.0.1",
      port,
      user: "fixture",
      database: "postgres",
      password,
    });
    await client.connect();
    clients.push(client);
  }
  const [writer, waiting, observer] = clients;
  await writer.query(authFixture);
  const migrations = (await readdir("supabase/migrations"))
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const file of migrations)
    await writer.query(await readFile(join("supabase/migrations", file), "utf8"));
  console.log(
    `PostgreSQL ${(await writer.query("show server_version")).rows[0].server_version}, ${migrations.length} ordered migrations`,
  );
  const [admin, owner] = [randomUUID(), randomUUID()];
  if (process.argv.includes("--plans")) await checkFeedbackPlan(observer);
  await writer.query(
    "insert into auth.users(id,email) values ($1,'admin@example.test'),($2,'customer@example.test')",
    [admin, owner],
  );
  await writer.query("update public.billing_accounts set role='admin' where owner_id=$1", [admin]);
  for (const client of [writer, waiting]) await client.query("set role service_role");
  const adjust = (client, delta, id = randomUUID()) =>
    client.query("select public.adjust_admin_credits($1,$2,$3,$4,'Correction') as result", [
      owner,
      admin,
      id,
      delta,
    ]);
  const read = async (q) => (await q).rows[0].result;
  const balance = async () =>
    read(observer.query("select public.ai_credit_balance($1) as result", [owner]));

  // The second connection must actually be waiting on the first. Observe the
  // server lock graph before releasing the first transaction in each scenario.
  async function overlap(first, second, rollback = false) {
    await writer.query("begin");
    try {
      await first();
      const result = second();
      result.catch(() => {});
      const deadline = Date.now() + 10000;
      while (true) {
        const blocked = await read(
          observer.query("select $1::int = any(pg_blocking_pids($2)) as result", [
            writer.processID,
            waiting.processID,
          ]),
        );
        if (blocked) break;
        assert.ok(Date.now() < deadline, "second session did not wait for the first session");
        await delay(10);
      }
      await writer.query(rollback ? "rollback" : "commit");
      return await result;
    } finally {
      await writer.query("rollback");
    }
  }
  assert.equal(
    await read(
      overlap(
        () => adjust(writer, -15),
        () => adjust(waiting, -15),
      ),
    ),
    "insufficient",
  );
  assert.equal(await balance(), 5);
  console.log("PASS concurrent debits serialize and preserve five credits");
  const request = randomUUID();
  assert.equal(
    await read(
      overlap(
        () => adjust(writer, 10, request),
        () => adjust(waiting, 10, request),
      ),
    ),
    "applied",
  );
  assert.equal(await balance(), 15);
  console.log("PASS concurrent duplicate adjustment creates one grant");
  const reservation = randomUUID();
  assert.equal(
    await read(
      overlap(
        () =>
          writer.query("select public.reserve_ai_credit($1,$2,'questions',10)", [
            owner,
            reservation,
          ]),
        () => adjust(waiting, -10),
      ),
    ),
    "insufficient",
  );
  assert.equal(await balance(), 5);
  console.log("PASS credit hold and concurrent admin debit share a lock");
  await writer.query(
    "update public.billing_accounts set plan='pro_month',plan_status='cancelled',plan_renews_at='2020-01-01',razorpay_subscription_id='sub_old' where owner_id=$1",
    [owner],
  );
  const refreshed = await overlap(
    () =>
      writer.query(
        "select public.sync_subscription('sub_replacement',$1,'pro_year','INR','active','2099-01-01',now())",
        [owner],
      ),
    () =>
      waiting.query(
        "select * from public.expire_cancelled_plan($1,'sub_old','pro_month','2020-01-01')",
        [owner],
      ),
  );
  assert.equal(refreshed.rows[0].razorpay_subscription_id, "sub_replacement");
  assert.equal(refreshed.rows[0].plan_status, "active");
  console.log("PASS stale account expiry returns concurrently synchronized subscription");
  const slot = randomUUID();
  const deletion = randomUUID();
  assert.equal(
    await read(
      overlap(
        () =>
          writer.query("select public.claim_pack_checkout($1,$2,'starter','INR',9900,120)", [
            owner,
            slot,
          ]),
        () =>
          waiting.query("select public.begin_account_deletion($1,$2)->>'state' as result", [
            owner,
            deletion,
          ]),
      ),
    ),
    "checkout",
  );
  assert.equal(
    await read(
      writer.query("select public.claim_pack_checkout($1,$2,'starter','INR',9900,120) as result", [
        owner,
        randomUUID(),
      ]),
    ),
    false,
  );
  console.log("PASS concurrent deletion and checkout preserve the open order and block new orders");
  const payment = JSON.stringify({
    id: "pay_two_connections",
    owner_id: owner,
    kind: "pack",
    product_id: "starter",
    amount: 9900,
    currency: "INR",
    credits: 120,
    status: "captured",
    razorpay_order_id: "order_two_connections",
  });
  const capture = (client) => client.query("select public.apply_payment($1) as result", [payment]);
  assert.equal(
    await read(
      overlap(
        async () => assert.equal(await read(capture(writer)), true),
        () => capture(waiting),
      ),
    ),
    false,
  );
  assert.equal(await balance(), 125);
  console.log("PASS overlapping captured payment grants once");
  const claimEvent = (client, id) =>
    client.query("select public.claim_billing_event($1,'payment.captured',$2) as result", [
      id,
      randomUUID(),
    ]);
  for (const rollback of [false, true]) {
    const id = randomUUID();
    const state = await read(
      overlap(
        async () => assert.equal(await read(claimEvent(writer, id)), "claimed"),
        () => claimEvent(waiting, id),
        rollback,
      ),
    );
    assert.equal(state, rollback ? "claimed" : "busy");
  }
  const claimJob = (client) =>
    client.query("select public.claim_billing_job('reconcile',$1,300) as result", [randomUUID()]);
  assert.equal(
    await read(
      overlap(
        async () => assert.equal(await read(claimJob(writer)), true),
        () => claimJob(waiting),
      ),
    ),
    false,
  );
  console.log(
    "PASS overlapping event claims wait for commit and rollback, job claims exclude overlap",
  );
  await checkAiContention({ writer, waiting, observer, overlap });
  // Match the conditional close in the internal worker callback. A denied
  // startup must never release the reservation of a concurrent winner.
  const caller = randomUUID();
  await observer.query("insert into auth.users(id) values ($1)", [caller]);
  for (const rollback of [false, true]) {
    const attempt = randomUUID();
    const worker = randomUUID();
    await writer.query("insert into public.attempts(id,owner_id,mode) values ($1,$2,'practice')", [
      attempt,
      caller,
    ]);
    assert.equal(
      await read(
        writer.query(
          "select public.reserve_ai_credit($1,$2,'voice',2,interval '35 minutes') as result",
          [caller, attempt],
        ),
      ),
      true,
    );
    const closed = await overlap(
      async () => {
        const status = await read(
          writer.query(
            "select public.admit_ai_provider($1,$2,$3,'voice','openai','fixture','v1',20,$4)->>'status' as result",
            [
              caller,
              attempt,
              worker,
              { day: 1000, month: 1000, userDay: 1000, userMonth: 1000, rpm: 10, concurrency: 10 },
            ],
          ),
        );
        assert.equal(status, "ok");
      },
      () =>
        waiting.query(
          "update public.attempts set ended_at=now() where id=$1 and owner_id=$2 and worker_id is null and ended_at is null returning id",
          [attempt, caller],
        ),
      rollback,
    );
    assert.equal(closed.rowCount, rollback ? 1 : 0);
    if (closed.rowCount) {
      assert.equal(
        await read(waiting.query("select public.settle_ai_credit($1,false) as result", [attempt])),
        true,
      );
    }
    const { rows } = await observer.query(
      "select a.worker_id,a.ended_at is not null as ended,c.state from public.attempts a join public.ai_credit_usage c using(id) where a.id=$1",
      [attempt],
    );
    assert.deepEqual(rows, [
      {
        worker_id: rollback ? null : worker,
        ended: rollback,
        state: rollback ? "released" : "reserved",
      },
    ]);
  }
  console.log(
    "PASS concurrent voice denial protects assigned holds and releases after assignment rollback",
  );
  // A concurrent user edit must win over a backfill based on an older xmin.
  const keyProvider = new EnvironmentKeyProvider({
    EXAMIFY_CRYPTO_PROVIDER: "env",
    EXAMIFY_DATA_ACTIVE_KID: "fixture",
    EXAMIFY_DATA_KEYRING_JSON: JSON.stringify({ fixture: randomBytes(32).toString("base64") }),
  });
  const draft = randomUUID();
  const context = { entity: "attempt", field: "scratchpad", id: draft, ownerId: caller };
  await writer.query(
    "insert into public.attempts(id,owner_id,mode,scratchpad) values ($1,$2,'practice','before')",
    [draft, caller],
  );
  const revision = () =>
    read(
      waiting.query(
        "select revision as result from public.crypto_backfill_page('attempts',null,200) where id=$1",
        [draft],
      ),
    );
  const replace = (rev, value) =>
    waiting.query("select public.crypto_backfill_replace('attempts',$1,$2,$3,$4) as result", [
      draft,
      caller,
      rev,
      { scratchpad_enc: encryptString(value, context, keyProvider) },
    ]);
  const stale = await revision();
  assert.ok(stale);
  assert.equal(
    await read(
      overlap(
        () => writer.query("update public.attempts set scratchpad='after' where id=$1", [draft]),
        () => replace(stale, "before"),
      ),
    ),
    false,
  );
  const notes = async () =>
    (
      await observer.query("select scratchpad,scratchpad_enc from public.attempts where id=$1", [
        draft,
      ])
    ).rows[0];
  assert.deepEqual(await notes(), { scratchpad: "after", scratchpad_enc: null });
  assert.equal(await read(replace(await revision(), "after")), true);
  const saved = await notes();
  assert.equal(saved.scratchpad, "");
  assert.equal(decryptString(saved.scratchpad_enc, context, keyProvider), "after");
  console.log(
    "PASS stale encryption backfill waits for user edit, preserves it and encrypts the reread value",
  );
} finally {
  await Promise.allSettled(clients.map((client) => client.end()));
  if (started) run("pg_ctl", ["-D", cluster, "-m", "fast", "-w", "stop"]);
  const cleanupRoot = await realpath(root);
  assert.equal(dirname(cleanupRoot), fixtureParent);
  assert.equal(cleanupRoot, root);
  assert.match(basename(cleanupRoot), /^examify-pg-[a-zA-Z0-9]{6}$/);
  await rm(cleanupRoot, { recursive: true });
}
