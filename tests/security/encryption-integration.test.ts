import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import {
  CryptoAuthError,
  resetCryptoCacheForTests,
} from "../../lib/security/crypto";
import {
  decryptAttemptTranscript,
  decryptFeedbackReport,
  encryptAttemptTranscript,
  encryptFeedbackReport,
} from "../../lib/security/encrypted-fields";
import { migratedDb } from "../billing-test-db";

test("database stores encrypted transcripts & reports, settles credits atomically, and enforces format constraints", async (t) => {
  process.env.EXAMIFY_CRYPTO_PROVIDER = "env";
  process.env.EXAMIFY_DATA_ACTIVE_KID = "v1";
  process.env.EXAMIFY_DATA_KEYRING_JSON = JSON.stringify({
    v1: randomBytes(32).toString("base64"),
  });
  resetCryptoCacheForTests();

  const db = await migratedDb();
  t.after(() => db.close());

  const userA = randomUUID();
  const userB = randomUUID();
  await db.query(`INSERT INTO auth.users (id, email) VALUES ($1, 'a@example.test'), ($2, 'b@example.test')`, [
    userA,
    userB,
  ]);
  await db.query(
    `INSERT INTO public.billing_accounts (owner_id, role, status) VALUES ($1, 'user', 'active') ON CONFLICT (owner_id) DO NOTHING`,
    [userA],
  );

  const attemptId = randomUUID();
  const workerId = randomUUID();
  await db.query(
    `INSERT INTO public.ai_credit_usage (id, owner_id, operation, state, cost, expires_at)
     VALUES ($1, $2, 'voice', 'reserved', 10, NOW() + interval '5 minutes')`,
    [attemptId, userA],
  );
  await db.query(
    `INSERT INTO public.attempts (id, owner_id, mode, worker_id)
     VALUES ($1, $2, 'practice', $3)`,
    [attemptId, userA, workerId],
  );

  const turns = [
    { role: "assistant" as const, content: "Explain event loop phases." },
    { role: "user" as const, content: "Timers, pending callbacks, poll, check, close." },
  ];
  const turnsEnc = encryptAttemptTranscript(attemptId, userA, turns);

  const cpRes = await db.query<{ ok: boolean }>(
    `SELECT public.checkpoint_credited_voice($1, $2, '[]'::jsonb, true, $3::jsonb, true) AS ok`,
    [attemptId, workerId, JSON.stringify(turnsEnc)],
  );
  assert.equal(cpRes.rows[0].ok, true);

  // Verify plaintext column stayed empty while encrypted column holds valid ciphertext
  const rowRes = await db.query<{
    transcript: unknown[];
    transcript_enc: unknown;
  }>(`SELECT transcript, transcript_enc FROM public.attempts WHERE id = $1`, [attemptId]);
  assert.deepEqual(rowRes.rows[0].transcript, []);
  assert.deepEqual(
    decryptAttemptTranscript(attemptId, userA, rowRes.rows[0].transcript_enc, rowRes.rows[0].transcript),
    turns,
  );

  // Cross-user decryption fails AAD authentication
  assert.throws(
    () => decryptAttemptTranscript(attemptId, userB, rowRes.rows[0].transcript_enc, []),
    CryptoAuthError,
  );

  // Voice credit was consumed
  const creditRes = await db.query<{ state: string }>(
    `SELECT state FROM public.ai_credit_usage WHERE id = $1`,
    [attemptId],
  );
  assert.equal(creditRes.rows[0].state, "consumed");

  // Grading lease + encrypted feedback storage
  const token = randomUUID();
  await db.query(`SELECT public.claim_grading($1, $2)`, [attemptId, token]);
  await db.query(
    `INSERT INTO public.ai_credit_usage (id, owner_id, operation, state, cost, expires_at)
     VALUES ($1, $2, 'grading', 'reserved', 2, NOW() + interval '5 minutes')`,
    [token, userA],
  );

  const report = {
    totalScore: 85,
    categoryScores: [{ name: "Technical Knowledge", score: 85, comment: "Clear explanation." }],
    strengths: ["Concise"],
    areasForImprovement: ["Add examples"],
    finalAssessment: "Strong answer.",
  };
  const reportEnc = encryptFeedbackReport(attemptId, userA, report);

  const gradeRes = await db.query<{ ok: boolean }>(
    `SELECT public.finish_credited_grading($1, $2, '{}'::jsonb, $3::jsonb) AS ok`,
    [attemptId, token, JSON.stringify(reportEnc)],
  );
  assert.equal(gradeRes.rows[0].ok, true);

  const fbRes = await db.query<{ report: Record<string, unknown>; report_enc: unknown }>(
    `SELECT report, report_enc FROM public.feedback WHERE attempt_id = $1`,
    [attemptId],
  );
  assert.deepEqual(fbRes.rows[0].report, {});
  assert.deepEqual(
    decryptFeedbackReport(attemptId, userA, fbRes.rows[0].report_enc, fbRes.rows[0].report),
    report,
  );

  // Malformed ciphertext envelope is rejected by DB CHECK constraint
  await assert.rejects(
    db.query(`UPDATE public.attempts SET transcript_enc = '{"bad":true}'::jsonb WHERE id = $1`, [
      attemptId,
    ]),
  );
});
