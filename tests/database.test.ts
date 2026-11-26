import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

test("migration enforces isolation, supports retakes and makes grading retry-safe", async (t) => {
  const db = new PGlite();
  const owner = randomUUID(),
    other = randomUUID(),
    shared = randomUUID(),
    draft = randomUUID();
  const first = randomUUID(),
    retake = randomUUID(),
    privateAttempt = randomUUID();
  const migration = await readFile(
    "supabase/migrations/20261126114350_examify_backend.sql",
    "utf8",
  );
  try {
    // Supply the platform roles and identity function that Supabase installs before app migrations.
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb);
      create function auth.uid() returns uuid language sql stable as
        $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      grant usage on schema auth to authenticated,service_role;
      grant all on all tables in schema auth to service_role;`);
    await db.exec(migration);
    await db.query(
      "insert into auth.users values ($1,'one@example.test','{}'), ($2,'two@example.test','{}')",
      [owner, other],
    );
    await db.query(
      `insert into interviews(id,owner_id,role,type,level,techstack,questions,finalized)
      select i,$1,'Developer','Mixed','Junior','{}',array['a','b','c','d','e'],f from
      (values($2::uuid,true),($3::uuid,false)) v(i,f)`,
      [owner, shared, draft],
    );
    await db.query(
      `insert into attempts(id,owner_id,mode,interview_id,ended_at) values
      ($1,$4,'practice',$5,now()), ($2,$4,'practice',$5,now()), ($3,$6,'practice',$5,now())`,
      [first, retake, privateAttempt, other, shared, owner],
    );
    await db.query("insert into feedback values ($1,'{}',now())", [
      privateAttempt,
    ]);

    await t.test(
      "a replacement worker resumes saved turns and fences out the old worker",
      async () => {
        const session = randomUUID(),
          worker = randomUUID(),
          replacement = randomUUID();
        await db.query(
          "insert into attempts(id,mode,owner_id) values ($1,'setup',$2)",
          [session, owner],
        );
        const claim = async (id: string) =>
          (
            await db.query<{ transcript: unknown[] }>(
              "select transcript from open_voice_job($1,$2)",
              [session, id],
            )
          ).rows[0];
        assert.deepEqual((await claim(worker)).transcript, []);
        const turns = [{ role: "user", content: "Developer" }];
        await db.query(
          "update attempts set transcript=$2 where id=$1 and worker_id=$3",
          [session, JSON.stringify(turns), worker],
        );
        assert.deepEqual((await claim(replacement)).transcript, turns);
        const stale = await db.query(
          "update attempts set transcript='[]' where id=$1 and worker_id=$2 returning id",
          [session, worker],
        );
        assert.equal(stale.rows.length, 0);
      },
    );
    await t.test(
      "paid operations have independent per-account hourly limits",
      async () => {
        const reserve = async (user: string, operation: string) =>
          (
            await db.query<{ allowed: boolean }>(
              "select reserve_ai_use($1,$2) as allowed",
              [user, operation],
            )
          ).rows[0].allowed;
        for (let count = 0; count < 12; count++)
          assert.equal(await reserve(owner, "voice"), true);
        assert.equal(await reserve(owner, "voice"), false);
        assert.equal(await reserve(other, "voice"), true);
        assert.equal(await reserve(owner, "questions"), true);
      },
    );
    await t.test(
      "five questions are stored; only finalized community sets are visible",
      async () => {
        await db.exec("set role authenticated");
        await db.query("select set_config('request.jwt.claim.sub',$1,false)", [
          other,
        ]);
        const { rows } = await db.query<{ id: string; questions: string[] }>(
          "select id,questions from interviews",
        );
        assert.deepEqual(
          rows.map((r) => r.id),
          [shared],
        );
        assert.equal(rows[0].questions.length, 5);
      },
    );
    await t.test(
      "profiles, transcripts and reports are private; two retakes are distinct",
      async () => {
        const { rows } = await db.query<{ id: string }>(
          "select id from attempts",
        );
        assert.deepEqual(
          new Set(rows.map((r) => r.id)),
          new Set([first, retake]),
        );
        assert.deepEqual((await db.query("select id from profiles")).rows, [
          { id: other },
        ]);
        assert.deepEqual((await db.query("select * from feedback")).rows, []);
        await assert.rejects(
          db.query("update attempts set transcript='[]'"),
          /permission denied/,
        );
        await assert.rejects(
          db.query("select claim_grading($1,$2)", [first, randomUUID()]),
          /permission denied/,
        );
      },
    );
    await t.test(
      "failed grading releases its lease, concurrent retries produce one saved report",
      async () => {
        await db.exec("reset role; set role service_role");
        const acquire = async (token: string) =>
          (
            await db.query<{ ok: boolean }>(
              "select claim_grading($1,$2) as ok",
              [first, token],
            )
          ).rows[0].ok;
        const finish = async (token: string, report: string | null) =>
          (
            await db.query<{ ok: boolean }>(
              "select finish_grading($1,$2,$3) as ok",
              [first, token, report],
            )
          ).rows[0].ok;
        const initial = randomUUID(),
          retry = randomUUID();
        assert.equal(await acquire(initial), true);
        assert.equal(await acquire(retry), false);
        assert.equal(await finish(initial, null), true);
        assert.equal(await acquire(retry), true);
        assert.equal(await finish(initial, "{}"), false);
        assert.equal(await finish(retry, '{"totalScore":81}'), true);
        assert.equal(await acquire(randomUUID()), false);
        assert.deepEqual(
          (
            await db.query("select report from feedback where attempt_id=$1", [
              first,
            ])
          ).rows,
          [{ report: { totalScore: 81 } }],
        );
        await db.exec("reset role; set role authenticated");
        assert.deepEqual(
          (await db.query("select attempt_id from feedback")).rows,
          [{ attempt_id: first }],
        );
      },
    );
    await t.test(
      "deleting the question author preserves another candidate's completed report",
      async () => {
        await db.exec("reset role");
        await db.query("delete from auth.users where id=$1", [owner]);
        assert.deepEqual(
          (
            await db.query("select interview_id from attempts where id=$1", [
              first,
            ])
          ).rows,
          [{ interview_id: null }],
        );
        assert.deepEqual(
          (await db.query("select attempt_id from feedback")).rows,
          [{ attempt_id: first }],
        );
      },
    );
  } finally {
    await db.close();
  }
});
