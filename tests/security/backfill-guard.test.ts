import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { migratedDb } from "../billing-test-db";
import {
  encryptAttemptScratchpad,
  encryptAttemptTranscript,
  encryptFeedbackReport,
} from "../../lib/security/encrypted-fields";

test("backfill and rotation reject stale attempts, feedback and mismatched owners without erasing edits", async (t) => {
  const db = await migratedDb();
  t.after(() => db.close());
  process.env.EXAMIFY_DATA_ACTIVE_KID = "test1";
  process.env.EXAMIFY_DATA_KEYRING_JSON = JSON.stringify({
    test1: randomBytes(32).toString("base64"),
  });
  const owner = randomUUID(),
    id = randomUUID();
  await db.query("insert into auth.users(id) values($1)", [owner]);
  await db.query(
    "insert into attempts(id,owner_id,mode,scratchpad) values($1,$2,'practice','first')",
    [id, owner],
  );
  await db.query("insert into feedback(attempt_id,report) values($1,$2)", [id, { score: 42 }]);
  const read = async (scope: string, after: string | null = null) =>
    (
      await db.query<{ revision: string }>("select revision from crypto_backfill_page($1,$2,10)", [
        scope,
        after,
      ])
    ).rows[0]?.revision;
  const write = async (scope: string, revision: string, patch: object, principal = owner) =>
    (
      await db.query<{ ok: boolean }>("select crypto_backfill_replace($1,$2,$3,$4,$5) as ok", [
        scope,
        id,
        principal,
        revision,
        patch,
      ])
    ).rows[0].ok;
  await db.exec("set role service_role");
  const patch = {
    scratchpad_enc: encryptAttemptScratchpad(id, owner, "first"),
    transcript_enc: encryptAttemptTranscript(id, owner, []),
  };
  const stale = await read("attempts");
  assert.ok(stale);
  assert.equal(await read("attempts", id), undefined);
  await db.query("update attempts set scratchpad='newer' where id=$1", [id]);
  assert.equal(await write("attempts", stale, patch), false);
  assert.deepEqual(
    (await db.query("select scratchpad,transcript_enc from attempts where id=$1", [id])).rows,
    [{ scratchpad: "newer", transcript_enc: null }],
  );
  const fresh = await read("attempts");
  patch.scratchpad_enc = encryptAttemptScratchpad(id, owner, "newer");
  assert.equal(await write("attempts", fresh, patch, randomUUID()), false);
  assert.equal(await write("attempts", fresh, patch), true);
  assert.equal(await write("attempts", fresh, patch), false);
  const rotation = await read("attempts");
  const edited = encryptAttemptScratchpad(id, owner, "edited");
  await db.query("update attempts set scratchpad_enc=$1 where id=$2", [edited, id]);
  assert.equal(await write("attempts", rotation, patch), false);
  assert.deepEqual(
    (await db.query("select scratchpad, scratchpad_enc from attempts where id=$1", [id])).rows,
    [{ scratchpad: "", scratchpad_enc: edited }],
  );
  const feedback = { report_enc: encryptFeedbackReport(id, owner, { score: 42 }) };
  const report = await read("feedback");
  assert.equal(await write("feedback", report, feedback, randomUUID()), false);
  assert.equal(await write("feedback", report, feedback), true);
  assert.equal(await write("feedback", report, feedback), false);
  assert.deepEqual(
    (await db.query("select report,report_enc from feedback where attempt_id=$1", [id])).rows,
    [{ report: {}, report_enc: feedback.report_enc }],
  );
  for (const role of ["anon", "authenticated"]) {
    await db.exec("reset role; set role " + role);
    await assert.rejects(read("attempts"), { code: "42501" });
    await assert.rejects(write("attempts", stale, patch), { code: "42501" });
  }
});

import { createClient } from "@supabase/supabase-js";
import { backfillRows } from "../../scripts/security/backfill-rows";
import { decryptAttemptScratchpad } from "../../lib/security/encrypted-fields";

test("backfill keeps fields out of URLs, stops on write conflicts and resumes from committed pages only", async () => {
  const owner = randomUUID(),
    id = randomUUID();
  process.env.EXAMIFY_DATA_ACTIVE_KID = "test1";
  process.env.EXAMIFY_DATA_KEYRING_JSON = JSON.stringify({
    test1: randomBytes(32).toString("base64"),
  });
  const sample = "synthetic private note";
  let confirmed = false;
  let writes = 0;
  let saved = 0;
  const db = createClient("https://db.example.test", "fixture", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (input, init) => {
        const req = new Request(input, init);
        const url = new URL(req.url);
        assert.equal(url.search, "");
        assert.equal(req.method, "POST");
        const args = await req.json();
        if (url.pathname.endsWith("/crypto_backfill_page")) {
          assert.equal(args.p_after, null);
          return Response.json(
            args.p_scope === "attempts"
              ? [
                  {
                    id,
                    owner_id: owner,
                    revision: "123",
                    fields: {
                      scratchpad: sample,
                      scratchpad_enc: null,
                      transcript: [],
                      transcript_enc: null,
                    },
                  },
                ]
              : [],
          );
        }
        assert.ok(url.pathname.endsWith("/crypto_backfill_replace"));
        assert.equal(args.p_revision, "123");
        assert.equal(args.p_owner, owner);
        assert.equal(args.p_id, id);
        assert.equal(JSON.stringify(args).includes(sample), false);
        assert.equal(decryptAttemptScratchpad(id, owner, args.p_patch.scratchpad_enc, ""), sample);
        writes++;
        return Response.json(confirmed);
      },
    },
  });
  const run = (apply: boolean) =>
    backfillRows(db, {
      mode: "backfill",
      batchSize: 10,
      apply,
      delayMs: 0,
      checkpoint: { attemptsCursor: null, feedbackCursor: null },
      save: (cp) => {
        assert.equal(cp.attemptsCursor, id);
        saved++;
      },
    });
  assert.equal((await run(false)).attemptsUpdated, 1);
  assert.equal(writes, 0);
  assert.equal((await run(true)).conflicts, 1);
  assert.equal(saved, 0);
  confirmed = true;
  assert.equal((await run(true)).attemptsUpdated, 1);
  assert.equal(saved, 1);
  assert.equal(writes, 2);
});
