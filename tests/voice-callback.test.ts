import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import policy from "./fixtures/ai-policy.fixture.json";
import { POST } from "../app/api/internal/voice/[id]/route";
import { encryptAttemptTranscript } from "../lib/security/encrypted-fields";

const model = policy.providers.openai.voice.model;
process.env.EXAMIFY_DATA_ACTIVE_KID = "voice-test";
process.env.EXAMIFY_DATA_KEYRING_JSON = JSON.stringify({
  "voice-test": randomBytes(32).toString("base64"),
});

// (a) Valid 'open' action — admit returns ok, route returns 200 with session details.
test("valid open action returns HTTP 200 with session details", async (t) => {
  const id = randomUUID(),
    owner = randomUUID(),
    key = randomUUID(),
    worker = randomUUID();
  Object.assign(process.env, {
    AGENT_CALLBACK_SECRET: key,
    SUPABASE_SECRET_KEY: "fixture",
    NEXT_PUBLIC_SUPABASE_URL: "https://db.example.test",
    AI_POLICY_JSON: JSON.stringify(policy),
  });
  const calls: string[] = [];
  const turns = [{ role: "user" as const, content: "Synthetic answer" }];
  const job = {
    mode: "practice",
    owner_id: owner,
    questions: ["Synthetic question"],
    created_at: new Date().toISOString(),
    transcript: [],
    transcript_enc: encryptAttemptTranscript(id, owner, turns),
    privateField: "must never be forwarded",
  };
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const { pathname } = new URL(req.url);
    const name = pathname.split("/").at(-1);
    calls.push(req.method + " " + name);
    if (name === "attempts" && req.method === "GET")
      return Response.json({
        id,
        mode: "practice",
        owner_id: owner,
        worker_id: null,
        ended_at: null,
      });
    if (name === "admit_ai_provider") return Response.json({ status: "ok", job });
    throw Error("unexpected call: " + req.method + " " + name);
  });
  const response = await POST(
    new Request("https://example.test/api/internal/voice/" + id, {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "x-worker-id": worker },
      body: JSON.stringify({ action: "open", provider: "openai", model }),
    }),
    { params: Promise.resolve({ id }) },
  );
  assert.equal(response.status, 200);
  const body = (await response.json()) as Record<string, unknown>;
  assert.equal(body.owner_id, owner);
  assert.deepEqual(body.transcript, turns);
  assert.deepEqual(Object.keys(body).sort(), [
    "created_at",
    "maxInputBytes",
    "maxOutputTokens",
    "mode",
    "owner_id",
    "questions",
    "transcript",
  ]);
  assert.deepEqual(calls, ["GET attempts", "POST admit_ai_provider"]);
});

for (const fault of ["missing key", "wrong owner", "invalid transcript"]) {
  test("voice startup refuses " + fault + " without usable provider admission", async (t) => {
    const id = randomUUID(),
      owner = randomUUID(),
      worker = randomUUID(),
      key = randomUUID();
    Object.assign(process.env, {
      AGENT_CALLBACK_SECRET: key,
      SUPABASE_SECRET_KEY: "fixture",
      NEXT_PUBLIC_SUPABASE_URL: "https://db.example.test",
      AI_POLICY_JSON: JSON.stringify(policy),
    });
    if (fault === "missing key") {
      const previous = process.env.EXAMIFY_DATA_KEYRING_JSON!;
      delete process.env.EXAMIFY_DATA_KEYRING_JSON;
      t.after(() => {
        process.env.EXAMIFY_DATA_KEYRING_JSON = previous;
      });
    }
    const calls: string[] = [];
    let finalized: Record<string, unknown> | undefined;
    t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      const { pathname, searchParams } = new URL(req.url);
      const name = pathname.split("/").at(-1);
      calls.push(req.method + " " + name);
      if (name === "attempts" && req.method === "GET")
        return Response.json({
          id,
          mode: "practice",
          owner_id: owner,
          worker_id: null,
          ended_at: null,
        });
      if (name === "admit_ai_provider")
        return Response.json({
          status: "ok",
          job: {
            mode: "practice",
            owner_id: fault === "wrong owner" ? randomUUID() : owner,
            created_at: new Date().toISOString(),
            questions: ["Synthetic question"],
            transcript: [{ role: "user", content: "forbidden legacy fallback" }],
            transcript_enc: fault === "invalid transcript" ? { v: 1 } : null,
          },
        });
      if (name === "finish_ai_provider") {
        finalized = await req.json();
        return Response.json(true);
      }
      if (name === "attempts" && req.method === "PATCH") {
        assert.equal(
          searchParams.get("worker_id"),
          fault === "missing key" ? "is.null" : "eq." + worker,
        );
        assert.equal(searchParams.get("ended_at"), "is.null");
        return Response.json([{ id }]);
      }
      if (name === "settle_ai_credit") return Response.json(true);
      throw Error("Unexpected callback action");
    });
    const response = await POST(
      new Request("https://example.test/api/internal/voice/" + id, {
        method: "POST",
        headers: { Authorization: "Bearer " + key, "x-worker-id": worker },
        body: JSON.stringify({ action: "open", provider: "openai", model }),
      }),
      { params: Promise.resolve({ id }) },
    );
    assert.equal(response.status, 503);
    if (fault !== "missing key") {
      assert.equal(finalized?.p_request, worker);
      assert.equal(finalized?.p_credit, id);
      assert.equal(finalized?.p_estimate, 0);
      assert.equal(finalized?.p_outcome, "failed");
    }
    assert.doesNotMatch(await response.text(), /forbidden legacy fallback/);
    assert.deepEqual(calls, [
      "GET attempts",
      ...(fault === "missing key" ? [] : ["POST admit_ai_provider", "POST finish_ai_provider"]),
      "PATCH attempts",
      "POST settle_ai_credit",
    ]);
  });
}

// (b) Unrecognized admit status → HTTP 503; cleanup PATCH and settle_ai_credit must fire.
//     Note: admit_ai_provider never returns {status:"expired"} in production. This test
//     exercises the default branch in admit() as a safety net for unknown future statuses.
test("unrecognized admit status triggers HTTP 503, cleanup PATCH, and settle_ai_credit", async (t) => {
  const id = randomUUID(),
    owner = randomUUID(),
    key = randomUUID(),
    worker = randomUUID();
  Object.assign(process.env, {
    AGENT_CALLBACK_SECRET: key,
    SUPABASE_SECRET_KEY: "fixture",
    NEXT_PUBLIC_SUPABASE_URL: "https://db.example.test",
    AI_POLICY_JSON: JSON.stringify(policy),
  });
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const { pathname, searchParams } = new URL(req.url);
    const name = pathname.split("/").at(-1);
    calls.push(req.method + " " + name);
    if (name === "attempts" && req.method === "GET")
      return Response.json({
        id,
        mode: "practice",
        owner_id: owner,
        worker_id: null,
        ended_at: null,
      });
    if (name === "admit_ai_provider")
      // 'expired' is not a real status; it hits admit()'s default branch → throws unavailable() → HTTP 503
      return Response.json({ status: "expired" });
    if (name === "attempts" && req.method === "PATCH") {
      assert.equal(searchParams.get("id"), "eq." + id);
      assert.equal(searchParams.get("owner_id"), "eq." + owner);
      assert.equal(searchParams.get("worker_id"), "is.null");
      assert.equal(searchParams.get("ended_at"), "is.null");
      assert.ok((await req.json()).ended_at, "PATCH body must set ended_at");
      return Response.json([{ id }]);
    }
    if (name === "settle_ai_credit") {
      assert.deepEqual(await req.json(), { p_id: id, p_consume: false });
      return Response.json(true);
    }
    throw Error("unexpected call: " + req.method + " " + name);
  });
  const response = await POST(
    new Request("https://example.test/api/internal/voice/" + id, {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "x-worker-id": worker },
      body: JSON.stringify({ action: "open", provider: "openai", model }),
    }),
    { params: Promise.resolve({ id }) },
  );
  assert.equal(response.status, 503);
  assert.deepEqual(calls, [
    "GET attempts",
    "POST admit_ai_provider",
    "PATCH attempts",
    "POST settle_ai_credit",
  ]);
});

// (b2) Expired credit (real production path) — admit_ai_provider returns {status:"invalid"} →
//      admit() throws HttpError(409); cleanup PATCH and settle_ai_credit must fire.
test("expired credit (invalid status) triggers HTTP 409, cleanup PATCH, and settle_ai_credit", async (t) => {
  const id = randomUUID(),
    owner = randomUUID(),
    key = randomUUID(),
    worker = randomUUID();
  Object.assign(process.env, {
    AGENT_CALLBACK_SECRET: key,
    SUPABASE_SECRET_KEY: "fixture",
    NEXT_PUBLIC_SUPABASE_URL: "https://db.example.test",
    AI_POLICY_JSON: JSON.stringify(policy),
  });
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const { pathname, searchParams } = new URL(req.url);
    const name = pathname.split("/").at(-1);
    calls.push(req.method + " " + name);
    if (name === "attempts" && req.method === "GET")
      return Response.json({
        id,
        mode: "practice",
        owner_id: owner,
        worker_id: null,
        ended_at: null,
      });
    if (name === "admit_ai_provider")
      // The real expiry path: admit_ai_provider returns {status:"invalid"} → admit() throws HttpError(409)
      return Response.json({ status: "invalid" });
    if (name === "attempts" && req.method === "PATCH") {
      assert.equal(searchParams.get("id"), "eq." + id);
      assert.equal(searchParams.get("owner_id"), "eq." + owner);
      assert.equal(searchParams.get("worker_id"), "is.null");
      assert.equal(searchParams.get("ended_at"), "is.null");
      assert.ok((await req.json()).ended_at, "PATCH body must set ended_at");
      return Response.json([{ id }]);
    }
    if (name === "settle_ai_credit") {
      assert.deepEqual(await req.json(), { p_id: id, p_consume: false });
      return Response.json(true);
    }
    throw Error("unexpected call: " + req.method + " " + name);
  });
  const response = await POST(
    new Request("https://example.test/api/internal/voice/" + id, {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "x-worker-id": worker },
      body: JSON.stringify({ action: "open", provider: "openai", model }),
    }),
    { params: Promise.resolve({ id }) },
  );
  assert.equal(response.status, 409);
  assert.deepEqual(calls, [
    "GET attempts",
    "POST admit_ai_provider",
    "PATCH attempts",
    "POST settle_ai_credit",
  ]);
});

// (c) Second callback after cleanup — ended_at is already set → HTTP 409 CONFLICT.
test("second callback after cleanup returns HTTP 409 when ended_at is set", async (t) => {
  const id = randomUUID(),
    owner = randomUUID(),
    key = randomUUID(),
    worker = randomUUID();
  Object.assign(process.env, {
    AGENT_CALLBACK_SECRET: key,
    SUPABASE_SECRET_KEY: "fixture",
    NEXT_PUBLIC_SUPABASE_URL: "https://db.example.test",
    AI_POLICY_JSON: JSON.stringify(policy),
  });
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const { pathname } = new URL(req.url);
    const name = pathname.split("/").at(-1);
    calls.push(req.method + " " + name);
    // Session already closed by the cleanup from the first callback.
    if (name === "attempts" && req.method === "GET")
      return Response.json({
        id,
        mode: "practice",
        owner_id: owner,
        worker_id: null,
        ended_at: new Date().toISOString(),
      });
    throw Error("unexpected call: " + req.method + " " + name);
  });
  const response = await POST(
    new Request("https://example.test/api/internal/voice/" + id, {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "x-worker-id": worker },
      body: JSON.stringify({ action: "open", provider: "openai", model }),
    }),
    { params: Promise.resolve({ id }) },
  );
  assert.equal(response.status, 409);
  const body = (await response.json()) as Record<string, { code: string }>;
  assert.equal(body.error.code, "CONFLICT");
  // Only the GET should fire; no admit, no PATCH, no credit release.
  assert.deepEqual(calls, ["GET attempts"]);
});

// (d) Assigned-worker guard — worker_id is set on the session; cleanup PATCH must be skipped.
test("assigned-worker guard skips cleanup PATCH when worker_id is set", async (t) => {
  const id = randomUUID(),
    owner = randomUUID(),
    key = randomUUID(),
    worker = randomUUID();
  Object.assign(process.env, {
    AGENT_CALLBACK_SECRET: key,
    SUPABASE_SECRET_KEY: "fixture",
    NEXT_PUBLIC_SUPABASE_URL: "https://db.example.test",
    AI_POLICY_JSON: JSON.stringify(policy),
  });
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const { pathname } = new URL(req.url);
    const name = pathname.split("/").at(-1);
    calls.push(req.method + " " + name);
    // Session has a different worker already assigned.
    if (name === "attempts" && req.method === "GET")
      return Response.json({
        id,
        mode: "practice",
        owner_id: owner,
        worker_id: randomUUID(),
        ended_at: null,
      });
    if (name === "admit_ai_provider") return Response.json({ status: "expired" });
    // PATCH must not be called; throw if it is.
    throw Error("unexpected call: " + req.method + " " + name);
  });
  const response = await POST(
    new Request("https://example.test/api/internal/voice/" + id, {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "x-worker-id": worker },
      body: JSON.stringify({ action: "open", provider: "openai", model }),
    }),
    { params: Promise.resolve({ id }) },
  );
  // admit fails → error rethrown → 503; cleanup is skipped because worker_id != null.
  assert.equal(response.status, 503);
  assert.deepEqual(calls, ["GET attempts", "POST admit_ai_provider"]);
});
