import assert from "node:assert/strict";

// Runs exclusively inside the loopback-only disposable cluster created by
// check-postgres-concurrency.mjs. The rollback discards every synthetic row.
export async function checkFeedbackPlan(client) {
  await client.query("begin");
  try {
    await client.query(`
      create temporary table owners as select n,gen_random_uuid() id from generate_series(1,40) n;
      insert into auth.users(id) select id from owners;
      insert into public.attempts(owner_id,mode,created_at,ended_at)
      select id,case when i % 10=0 then 'setup' else 'practice' end,
        now() - make_interval(mins => i*2),
        case when i % 4 <> 0 then now() - make_interval(mins => i*2-1) end
      from owners cross join generate_series(1,1000) i;
      insert into public.feedback(attempt_id,report)
        select id,'{}' from public.attempts where ended_at is not null and mode='practice';
      analyze public.attempts;
      analyze public.feedback;
      select set_config('request.jwt.claim.sub',(select id::text from owners where n=1),true);
    `);
    const query = `select a.id, a.interview_id, a.transcript, a.ended_at, f.report
        from public.attempts a join public.feedback f on f.attempt_id = a.id
        where a.owner_id = (select auth.uid()) and a.mode='practice' and a.ended_at is not null
        order by a.ended_at desc limit 100`;
    const measure = async (statement = query) => {
      await client.query("set local role authenticated");
      const rows = (await client.query(statement)).rows;
      assert.equal(rows.length, 100);
      const times = [];
      let plan;
      for (let i = 0; i < 9; i++) {
        const result = await client.query("explain (analyze,buffers,format json) " + statement);
        plan = result.rows[0]["QUERY PLAN"][0];
        times.push(plan["Execution Time"]);
      }
      await client.query("reset role");
      return {
        rows,
        medianMs: times.sort((a, b) => a - b)[4],
        blocks: plan.Plan["Shared Hit Blocks"],
        indexes: [
          ...new Set(
            [...JSON.stringify(plan).matchAll(/"Index Name":"([^"]+)"/g)].map((m) => m[1]),
          ),
        ],
      };
    };
    // Omit the PostgREST embedding so this isolates the attempts cursor predicate.
    const listing = `select id,interview_id,created_at,ended_at from public.attempts
      where owner_id=(select auth.uid()) and mode='practice'`;
    const ordered = " order by created_at desc,id desc limit 100";
    const { rows: expected } = await measure(listing + ordered + " offset 720");
    const boundary = "(now() - interval '1598 minutes')";
    const { rows: deepRows, ...deep } = await measure(
      listing +
        ` and (created_at < ${boundary}
      or (created_at = ${boundary} and id < '00000000-0000-0000-0000-000000000000'))` +
        ordered,
    );
    assert.deepEqual(deepRows, expected);
    console.log("Practice cursor after 720 visible rows", JSON.stringify(deep));

    // Run the same write batch on each schema in a savepoint. WAL bytes
    // measure work even when a timing sample is distorted by other processes.
    const writeCost = async () => {
      await client.query("savepoint writes");
      const result = await client.query(`explain (analyze,wal,format json)
        insert into public.attempts(owner_id,mode,created_at,ended_at)
        select id,'practice',now()+make_interval(mins=>i),now()+make_interval(mins=>i+1)
        from owners cross join generate_series(1,100) i`);
      await client.query("rollback to savepoint writes; release savepoint writes");
      const plan = result.rows[0]["QUERY PLAN"][0];
      return { ms: plan["Execution Time"], walBytes: plan.Plan["WAL Bytes"] };
    };
    const candidate = "attempts_completed_history";
    const exists = (
      await client.query(
        "select to_regclass('public.attempts_completed_history') is not null as present",
      )
    ).rows[0].present;
    if (exists) await client.query("drop index public.attempts_completed_history");
    const { rows, ...before } = await measure();
    before.insert4000 = await writeCost();
    await client.query(
      "create index attempts_completed_history on public.attempts(owner_id,ended_at desc) where mode='practice' and ended_at is not null",
    );
    const { rows: afterRows, ...after } = await measure();
    after.insert4000 = await writeCost();
    assert.deepEqual(afterRows, rows);
    const bytes = (
      await client.query("select pg_relation_size('public.attempts_completed_history')::int bytes")
    ).rows[0].bytes;
    console.log("Feedback plan on 40,000 attempts", JSON.stringify({ before, after, bytes }));
    assert.ok(after.indexes.includes(candidate));
  } finally {
    await client.query("rollback");
  }
}
