import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import policy from "./fixtures/ai-policy.fixture.json";
import { POST } from "../app/api/internal/voice/[id]/route";

for (const state of ["unassigned", "assigned", "lost race"]) {
  test("denied worker startup protects the " + state + " credit hold", async (t) => {
    const id = randomUUID(),
      owner = randomUUID(),
      key = randomUUID();
    Object.assign(process.env, {
      AGENT_CALLBACK_SECRET: key,
      SUPABASE_SECRET_KEY: "fixture",
      EXAMIFY_DATA_ACTIVE_KID: "voice-test",
      EXAMIFY_DATA_KEYRING_JSON: JSON.stringify({
        "voice-test": randomBytes(32).toString("base64"),
      }),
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
          worker_id: state === "assigned" ? randomUUID() : null,
          ended_at: null,
        });
      if (name === "admit_ai_provider") return Response.json({ status: "budget" });
      if (name === "attempts" && req.method === "PATCH") {
        assert.equal(searchParams.get("id"), "eq." + id);
        assert.equal(searchParams.get("owner_id"), "eq." + owner);
        assert.equal(searchParams.get("worker_id"), "is.null");
        assert.equal(searchParams.get("ended_at"), "is.null");
        assert.ok((await req.json()).ended_at);
        return Response.json(state === "lost race" ? [] : [{ id }]);
      }
      if (name === "settle_ai_credit") {
        assert.deepEqual(await req.json(), { p_id: id, p_consume: false });
        return Response.json(true);
      }
      throw Error("unexpected call");
    });
    const response = await POST(
      new Request("https://example.test/api/internal/voice/" + id, {
        method: "POST",
        headers: { Authorization: "Bearer " + key, "x-worker-id": randomUUID() },
        body: JSON.stringify({
          action: "open",
          provider: "openai",
          model: policy.providers.openai.voice.model,
        }),
      }),
      { params: Promise.resolve({ id }) },
    );
    assert.equal(response.status, 429);
    assert.deepEqual(calls, [
      "GET attempts",
      "POST admit_ai_provider",
      ...(state === "assigned" ? [] : ["PATCH attempts"]),
      ...(state === "unassigned" ? ["POST settle_ai_credit"] : []),
    ]);
  });
}
