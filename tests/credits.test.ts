import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

test("credit migration backfills and grants 20 credits once, with private history and refundable holds", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth;
      create table auth.users(id uuid primary key, email text, raw_user_meta_data jsonb, created_at timestamptz default now(), invited_at timestamptz, email_confirmed_at timestamptz);
      create table auth.sessions(id uuid primary key, user_id uuid, user_agent text,
        not_after timestamptz, refreshed_at timestamp, created_at timestamptz default now());
      create function auth.uid() returns uuid language sql stable as
        $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      grant usage on schema auth to authenticated;
    `);
    const path = "supabase/migrations/";
    const files = (await readdir(path)).filter((file) => file.endsWith(".sql")).sort();
    const existing = randomUUID();
    const newcomer = randomUUID();
    for (const file of files) {
      if (file.endsWith("_ai_credits.sql"))
        await db.query("insert into auth.users(id) values ($1)", [existing]);
      await db.exec(await readFile(path + file, "utf8"));
    }
    await db.query("insert into auth.users(id) values ($1)", [newcomer]);
    await db.query("update profiles set name='Keep my profile' where id=$1", [existing]);
    await db.query("delete from user_preferences where user_id=$1", [existing]);
    const repair = await readFile(
      path + files.find((file) => file.endsWith("_idempotent_user_initialization.sql")),
      "utf8",
    );
    await db.exec(repair);
    await db.exec(repair);
    assert.equal(
      (await db.query<{ name: string }>("select name from profiles where id=$1", [existing]))
        .rows[0].name,
      "Keep my profile",
    );
    assert.equal(
      (await db.query("select user_id from user_preferences where user_id=$1", [existing])).rows
        .length,
      1,
    );
    const grants = await db.query<{ owner_id: string; amount: number }>(
      "select owner_id, amount from private.ai_credit_grants",
    );
    assert.equal(grants.rows.length, 2);
    for (const owner of [existing, newcomer])
      assert.deepEqual(
        grants.rows.filter((row) => row.owner_id === owner),
        [{ owner_id: owner, amount: 20 }],
      );

    const reserve = async (id: string) =>
      (
        await db.query<{ allowed: boolean }>(
          "select public.reserve_ai_credit($1,$2,'questions',1) as allowed",
          [existing, id],
        )
      ).rows[0].allowed;
    const holds = Array.from({ length: 20 }, () => randomUUID());
    assert.deepEqual(await Promise.all(holds.map(reserve)), Array(20).fill(true));
    assert.equal(await reserve(randomUUID()), false);
    assert.equal(await reserve(holds[0]), true);
    await db.query("select public.settle_ai_credit($1,false)", [holds[0]]);
    await db.query("select public.settle_ai_credit($1,true)", [holds[1]]);
    await db.query("select public.settle_ai_credit($1,false)", [holds[1]]);
    assert.equal(await reserve(randomUUID()), true);
    assert.equal(await reserve(randomUUID()), false);
    await db.query("update public.ai_credit_usage set expires_at=now() where id=$1", [holds[2]]);
    assert.equal(await reserve(randomUUID()), true);

    const voiceAttempt = randomUUID();
    const worker = randomUUID();
    await db.query("insert into attempts(id, owner_id, mode) values ($1,$2,'setup')", [
      voiceAttempt,
      newcomer,
    ]);
    const open = () =>
      db.query("select id from public.open_credited_voice_job($1,$2)", [voiceAttempt, worker]);
    assert.equal((await open()).rows.length, 0);
    await db.query("select public.reserve_ai_credit($1,$2,'voice',1)", [newcomer, voiceAttempt]);
    assert.equal((await open()).rows.length, 1);
    const checkpoint = (id: string, turns: unknown[], end: boolean) =>
      db.query("select public.checkpoint_credited_voice($1,$2,$3,$4)", [
        voiceAttempt,
        id,
        JSON.stringify(turns),
        end,
      ]);
    const state = async () =>
      (
        await db.query<{ state: string }>("select state from ai_credit_usage where id=$1", [
          voiceAttempt,
        ])
      ).rows[0].state;
    const assistant = [{ role: "assistant", content: "Tell me about your experience." }];
    await checkpoint(randomUUID(), assistant, false);
    assert.equal(await state(), "reserved");
    await checkpoint(worker, assistant, false);
    assert.equal(await state(), "consumed");

    const setupCredit = randomUUID();
    await db.query("select public.reserve_ai_credit($1,$2,'questions',1)", [newcomer, setupCredit]);
    const setupInterview = JSON.stringify({
      id: voiceAttempt,
      owner_id: newcomer,
      role: "Developer",
      level: "Junior",
      type: "Mixed",
      techstack: [],
      questions: ["a", "b", "c"],
      source: "voice",
    });
    const finalize = async (workerId: string, credit: string | null) =>
      (
        await db.query<{ result: string }>(
          "select public.save_credited_voice_setup($1,$2,$3,$4) as result",
          [voiceAttempt, workerId, credit, setupInterview],
        )
      ).rows[0].result;
    assert.equal(await finalize(worker, null), "pending");
    assert.equal(await finalize(randomUUID(), setupCredit), "stale");
    assert.equal(
      (await db.query("select id from interviews where id=$1", [voiceAttempt])).rows.length,
      0,
    );
    assert.equal(await finalize(worker, setupCredit), "saved");
    assert.equal(await finalize(worker, null), "existing");
    assert.deepEqual(
      (await db.query("select interview_id from attempts where id=$1", [voiceAttempt])).rows,
      [{ interview_id: voiceAttempt }],
    );
    await checkpoint(worker, assistant, true);
    assert.equal(await state(), "consumed");

    const interview = {
      id: randomUUID(),
      owner_id: newcomer,
      role: "Developer",
      level: "Junior",
      type: "Mixed",
      techstack: [],
      questions: ["a", "b", "c"],
      source: "form",
    };
    const questionCredit = randomUUID();
    const save = () =>
      db.query("select public.save_credited_interview($1,$2)", [
        questionCredit,
        JSON.stringify(interview),
      ]);
    await assert.rejects(save(), /Question credit unavailable/);
    assert.equal(
      (await db.query("select id from interviews where id=$1", [interview.id])).rows.length,
      0,
    );
    await db.query("select public.reserve_ai_credit($1,$2,'questions',1)", [
      newcomer,
      questionCredit,
    ]);
    await save();

    const gradedAttempt = randomUUID();
    const gradingToken = randomUUID();
    await db.query(
      "insert into attempts(id, owner_id, mode, ended_at) values ($1,$2,'practice',now())",
      [gradedAttempt, newcomer],
    );
    await db.query("select public.claim_grading($1,$2)", [gradedAttempt, gradingToken]);
    const grade = () =>
      db.query("select public.finish_credited_grading($1,$2,'{}')", [gradedAttempt, gradingToken]);
    await assert.rejects(grade(), /Grading credit unavailable/);
    assert.equal(
      (await db.query("select attempt_id from feedback where attempt_id=$1", [gradedAttempt])).rows
        .length,
      0,
    );
    await db.query("select public.reserve_ai_credit($1,$2,'grading',1)", [newcomer, gradingToken]);
    await grade();
    assert.equal(
      (await db.query("select attempt_id from feedback where attempt_id=$1", [gradedAttempt])).rows
        .length,
      1,
    );
    assert.equal(
      (
        await db.query("select id from ai_credit_usage where owner_id=$1 and state='consumed'", [
          newcomer,
        ])
      ).rows.length,
      4,
    );

    await db.exec("set role authenticated");
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [newcomer]);
    const visible = await db.query<{ id: string }>("select id from public.ai_credit_usage");
    assert.deepEqual(
      new Set(visible.rows.map(({ id }) => id)),
      new Set([voiceAttempt, setupCredit, questionCredit, gradingToken]),
    );
    await assert.rejects(
      db.query("select public.settle_ai_credit($1,false)", [holds[1]]),
      /permission denied/,
    );
    await assert.rejects(
      db.query("update public.ai_credit_usage set state='released'"),
      /permission denied/,
    );
  } finally {
    await db.close();
  }
});
