import { test } from "node:test";
import assert from "node:assert/strict";
import { endpoint } from "../lib/http";
import { razorpay, withinRazorpayDeadline } from "../lib/billing/server";

test("server failure emits one structured event with no request data", async (t) => {
  const records: string[] = [];
  t.mock.method(console, "error", (...args: unknown[]) => records.push(args.join(" ")));
  const response = await endpoint(
    new Request("http://localhost/api/admin/users/private-value?secret=hidden", {
      headers: { "x-request-id": "untrusted" },
    }),
    async () => {
      throw Error("sensitive details");
    },
  );
  assert.equal(response.status, 500);
  assert.match(response.headers.get("x-request-id") ?? "", /^[a-f0-9-]{36}$/);
  assert.equal(records.length, 1);
  const event = JSON.parse(records[0]);
  assert.equal(event.requestId, response.headers.get("x-request-id"));
  assert.equal(event.status, 500);
  assert.equal(event.module, "admin");
  assert.equal(event.severity, "error");
  assert.ok(event.durationMs >= 0);
  assert.doesNotMatch(records[0], /private-value|hidden|untrusted|sensitive details/);
});

test("provider Retry-After beyond remaining time never causes an early retry", async (t) => {
  process.env.RAZORPAY_KEY_ID = "synthetic";
  process.env.RAZORPAY_KEY_SECRET = "synthetic";
  const calls = t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(null, { status: 429, headers: { "retry-after": "60" } }),
  );
  t.mock.method(console, "error", () => {});
  await assert.rejects(
    withinRazorpayDeadline(Date.now() + 1500, () => razorpay("/payments")),
    { status: 503 },
  );
  assert.equal(calls.mock.callCount(), 1);
});
test("protected readiness rejects missing or wrong credentials before touching data", async (t) => {
  const { GET } = await import("../app/api/health/ready/route");
  const calls = t.mock.method(globalThis, "fetch", async () => new Response("[]"));
  const request = (key: string) =>
    GET(
      new Request("https://example.test/api/health/ready", {
        headers: { Authorization: "Bearer " + key },
      }),
    );
  delete process.env.READINESS_SECRET;
  assert.equal((await request("undefined")).status, 401);
  process.env.READINESS_SECRET = crypto.randomUUID();
  assert.equal((await request("wrong")).status, 401);
  assert.equal(calls.mock.callCount(), 0);
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://db.example.test";
  process.env.SUPABASE_SECRET_KEY = "synthetic";
  process.env.EXAMIFY_CRYPTO_PROVIDER = "env";
  process.env.EXAMIFY_DATA_ACTIVE_KID = "v1";
  process.env.EXAMIFY_BLIND_INDEX_KEYRING_JSON = "";
  for (const invalid of ["", "not-a-ring"]) {
    process.env.EXAMIFY_DATA_KEYRING_JSON = invalid;
    const unavailable = await request(process.env.READINESS_SECRET);
    assert.equal(unavailable.status, 503);
    assert.doesNotMatch(await unavailable.text(), /not-a-ring|KEYRING|v1/);
  }
  assert.equal(calls.mock.callCount(), 0);
  process.env.EXAMIFY_DATA_KEYRING_JSON = JSON.stringify({
    v1: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64"),
  });
  const response = await request(process.env.READINESS_SECRET);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.status, "ready");
  assert.equal(typeof body.crypto?.provider, "string");
  assert.equal(body.crypto?.configured, true);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.equal(calls.mock.callCount(), 1);
  calls.mock.mockImplementation(async () => new Response("sensitive details", { status: 400 }));
  const failure = await request(process.env.READINESS_SECRET);
  assert.equal(failure.status, 503);
  assert.doesNotMatch(await failure.text(), /sensitive details/);
});

test("release options enforce checkout targeting and reject invalid settings", async () => {
  const { runtimeOptions, allowsCheckout, paymentDelay } = await import("../lib/operations");
  const owner = crypto.randomUUID();
  const pilot = runtimeOptions({ ...process.env, CHECKOUT_PILOT_IDS: owner });
  assert.equal(allowsCheckout(owner, pilot), true);
  assert.equal(allowsCheckout(crypto.randomUUID(), pilot), false);
  assert.equal(allowsCheckout(owner, { ...pilot, CHECKOUT_PAUSED: true }), false);
  assert.throws(() => runtimeOptions({ ...process.env, DB_TIMEOUT_MS: "-10" }), /DB_TIMEOUT_MS/);
  assert.equal(paymentDelay(1, "60"), 60000);
  assert.equal(paymentDelay(1, "Thu, 01 Jan 1970 00:01:00 GMT", 0), 60000);
});

test("database requests never follow redirects with project credentials", async (t) => {
  const { timedFetch } = await import("../lib/db");
  const calls = t.mock.method(
    globalThis,
    "fetch",
    async (_input: RequestInfo | URL, init?: RequestInit) => {
      assert.equal(init?.redirect, "error");
      assert.ok(init?.signal);
      return new Response(null);
    },
  );
  await timedFetch("https://db.example.test/", { redirect: "follow" });
  assert.equal(calls.mock.callCount(), 1);
});
test("admin plan totals use exact counts beyond the Data API page limit", async (t) => {
  const { activeByPlan } = await import("../lib/billing/active-plans");
  const { PLANS } = await import("../lib/billing/config");
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://db.example.test";
  process.env.SUPABASE_SECRET_KEY = "synthetic";
  const calls = t.mock.method(
    globalThis,
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      const search = new URL(req.url).searchParams;
      assert.equal(req.method, "HEAD");
      assert.equal(search.get("plan_status"), "eq.active");
      assert.match(req.headers.get("prefer") ?? "", /count=exact/);
      assert.ok(PLANS.some((p) => search.get("plan") === "eq." + p.id));
      return new Response(null, { headers: { "content-range": "0-999/1500" } });
    },
  );
  const counts = await activeByPlan();
  assert.equal(calls.mock.callCount(), PLANS.length);
  for (const p of PLANS) assert.equal(counts.get(p.id), 1500);
});
test("CSP permits only the configured Supabase origin for browser auth", async () => {
  const { contentSecurityPolicy } = await import("../lib/browser-security");
  const before = process.env.NEXT_PUBLIC_SUPABASE_URL;
  try {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://auth.example.test";
    assert.match(
      contentSecurityPolicy("nonce", false),
      /connect-src [^;]*https:\/\/auth\.example\.test(?:[ ;])/,
    );
    for (const url of [
      "https://bad@auth.example.test",
      "http://auth.example.test",
      "https://auth.example.test/path",
      "https://*.example.test",
    ]) {
      process.env.NEXT_PUBLIC_SUPABASE_URL = url;
      assert.doesNotMatch(contentSecurityPolicy("nonce", false), /example\.test/);
    }
  } finally {
    if (before === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = before;
  }
});
