import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import nextHeaders from "next/headers";

const owner = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const email = "owner@example.test";
const authCookie = "sb-db-auth-token";
const user = { id: owner, email, aud: "authenticated", app_metadata: {}, user_metadata: {} };
const request = (method: string, path: string, body?: unknown) =>
  new Request(`http://app.test${path}`, {
    method,
    ...(body === undefined
      ? {}
      : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });

function authFixture(t: TestContext) {
  process.env.APP_URL = "http://app.test";
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://db.test";
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "test-publishable";
  process.env.SUPABASE_SECRET_KEY = "test-service-role";
  process.env.RAZORPAY_KEY_ID = "test-razorpay-key";
  process.env.RAZORPAY_KEY_SECRET = "test-razorpay-secret";

  const now = Math.floor(Date.now() / 1000);
  const token = [
    Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url"),
    Buffer.from(
      JSON.stringify({
        sub: owner,
        amr: [{ method: "password", timestamp: now }],
        exp: now + 3600,
      }),
    ).toString("base64url"),
    "local-fixture-signature",
  ].join(".");
  const session = {
    access_token: token,
    refresh_token: "fixture-refresh",
    expires_at: now + 3600,
    expires_in: 3600,
    token_type: "bearer",
    user,
  };
  const cookieValue = (value: unknown) =>
    `base64-${Buffer.from(JSON.stringify(value)).toString("base64url")}`;
  const jar = new Map<string, string>([[authCookie, cookieValue(session)]]);
  t.mock.method(nextHeaders, "cookies", async () => ({
    getAll: () => [...jar.entries()].map(([name, value]) => ({ name, value })),
    set(name: string, value: string) {
      if (value) jar.set(name, value);
      else jar.delete(name);
    },
  }));

  const calls: { url: URL; method: string; body: unknown }[] = [];
  const fixture = {
    status: "active" as "active" | "suspended" | "missing",
    role: "user" as "user" | "admin",
    targetStatus: "active",
    calls,
    jar,
    cookieValue,
    expireSession: () => jar.set(authCookie, cookieValue({ ...session, expires_at: now - 1 })),
  };
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body });
    assert.equal(url.hostname === "db.test" || url.hostname === "api.razorpay.com", true);
    if (url.pathname === "/auth/v1/user") return Response.json(user);
    if (url.pathname === "/auth/v1/token" && method === "POST") return Response.json(session);
    if (url.pathname === "/auth/v1/logout" && method === "POST")
      return new Response(null, { status: 204 });
    if (url.pathname === `/auth/v1/admin/users/${owner}` && method === "GET")
      return Response.json(user);
    if (url.pathname === `/auth/v1/admin/users/${owner}` && method === "DELETE")
      return Response.json({});
    if (url.pathname === "/rest/v1/account_access" && method === "GET") {
      assert.equal(url.searchParams.get("owner_id"), `eq.${owner}`);
      return Response.json(
        fixture.status === "missing"
          ? []
          : [
              {
                role: fixture.role,
                status: fixture.status,
                permissions: fixture.role === "admin" ? ["admin.access", "users.block"] : [],
              },
            ],
      );
    }
    if (url.pathname === "/rest/v1/rpc/change_account_access" && method === "POST") {
      assert.equal(body.p_target, other);
      fixture.targetStatus = body.p_value;
      return Response.json([{ owner_id: other }]);
    }
    if (url.pathname === "/rest/v1/rpc/admin_users" && method === "POST") {
      assert.equal(body.p_id, other);
      return Response.json([
        {
          id: other,
          status: fixture.targetStatus,
          role: "user",
          subscription_status: "none",
          total: 1,
        },
      ]);
    }
    if (url.pathname === "/rest/v1/admin_audit_log" && method === "POST")
      return Response.json({ id: 1 });
    if (url.pathname === "/rest/v1/admin_audit_log" && method === "PATCH")
      return new Response(null, { status: 204 });
    if (url.pathname === "/rest/v1/interviews" && method === "GET") return Response.json([]);
    if (url.pathname === "/rest/v1/subscriptions" && method === "GET") {
      assert.equal(url.searchParams.get("owner_id"), `eq.${owner}`);
      return Response.json(
        url.searchParams.get("id") === `eq.${owner}`
          ? [{ razorpay_id: "sub_owned", status: "active", cancel_scheduled: false }]
          : [],
      );
    }
    if (url.pathname === "/v1/subscriptions/sub_owned/cancel" && method === "POST") {
      assert.deepEqual(body, { cancel_at_cycle_end: true });
      return Response.json({ id: "sub_owned", status: "active" });
    }
    if (url.pathname === "/rest/v1/rpc/schedule_subscription_cancel" && method === "POST") {
      assert.equal(body.p_owner, owner);
      return Response.json(true);
    }
    if (url.pathname === "/rest/v1/payments" && method === "GET") {
      assert.equal(url.searchParams.get("owner_id"), `eq.${owner}`);
      assert.equal(url.searchParams.get("status"), "in.(captured,refunded)");
      return Response.json(
        url.searchParams.get("id") === "eq.pay_owned"
          ? [
              {
                id: "pay_owned",
                product_id: "starter",
                kind: "pack",
                amount: 100,
                currency: "INR",
                credits: 5,
                status: "captured",
                receipt_no: 12,
                refunded_amount: 0,
                created_at: "2026-11-27T12:00:00Z",
              },
            ]
          : [],
      );
    }
    if (url.pathname === "/rest/v1/rpc/begin_account_deletion" && method === "POST") {
      assert.equal(body.p_owner, owner);
      return Response.json({ state: "ready", subscription_ids: [] });
    }
    if (url.pathname === "/rest/v1/rpc/authorize_account_deletion" && method === "POST") {
      assert.equal(body.p_owner, owner);
      return Response.json(true);
    }
    throw new Error(`An unexpected fixture request was made to ${method} ${url.pathname}`);
  });
  return fixture;
}

test("one authenticated session follows live suspension and reactivation on normal APIs", async (t) => {
  const fixture = authFixture(t);
  const { GET } = await import("../app/api/interviews/route");
  const req = () => request("GET", "/api/interviews");
  assert.equal((await GET(req())).status, 200);
  fixture.status = "suspended";
  const response = await GET(req());
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error.code, "ACCOUNT_SUSPENDED");
  fixture.status = "active";
  assert.equal((await GET(req())).status, 200);
  fixture.status = "missing";
  assert.equal((await GET(req())).status, 503);
  assert.equal(fixture.calls.filter(({ url }) => url.pathname === "/rest/v1/interviews").length, 2);
});

test("refreshing an existing Supabase session preserves account suspension", async (t) => {
  const fixture = authFixture(t);
  fixture.status = "suspended";
  fixture.expireSession();
  const { GET } = await import("../app/api/interviews/route");
  const response = await GET(request("GET", "/api/interviews"));
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error.code, "ACCOUNT_SUSPENDED");
  assert(
    fixture.calls.some(
      ({ url }) =>
        url.pathname === "/auth/v1/token" && url.searchParams.get("grant_type") === "refresh_token",
    ),
  );
});

test("suspended accounts cannot use normal creation, profile, voice or purchase handlers", async (t) => {
  const fixture = authFixture(t);
  fixture.status = "suspended";
  const interviews = await import("../app/api/interviews/route");
  const retake = await import("../app/api/interviews/[id]/retake/route");
  const voice = await import("../app/api/voice/route");
  const voiceSetup = await import("../app/api/voice-setup/sessions/route");
  const checkout = await import("../app/api/billing/checkout/route");
  const profile = await import("../app/api/settings/profile/route");
  const actions = await import("../lib/actions/general.action");
  const authActions = await import("../lib/actions/auth.action");
  const interview = {
    role: "Engineer",
    level: "Junior",
    focus: "mixed",
    techStack: ["TypeScript"],
    questionCount: 5,
  };
  const targets = [
    () => interviews.POST(request("POST", "/api/interviews", interview)),
    () =>
      retake.POST(request("POST", `/api/interviews/${other}/retake`), {
        params: Promise.resolve({ id: other }),
      }),
    () => voice.POST(request("POST", "/api/voice", { mode: "setup" })),
    () => voiceSetup.POST(request("POST", "/api/voice-setup/sessions")),
    () =>
      checkout.POST(
        request("POST", "/api/billing/checkout", {
          kind: "pack",
          productId: "starter",
          currency: "INR",
        }),
      ),
    () =>
      checkout.POST(
        request("POST", "/api/billing/checkout", {
          kind: "plan",
          productId: "pro_month",
          currency: "INR",
        }),
      ),
    () => profile.PATCH(request("PATCH", "/api/settings/profile", { name: "Candidate" })),
  ];
  for (const target of targets) {
    const result = await target();
    assert.equal(result.status, 403);
    assert.equal((await result.json()).error.code, "ACCOUNT_SUSPENDED");
  }
  assert.equal(
    (
      await actions.createInterview({
        userId: owner,
        role: "Engineer",
        level: "Junior",
        type: "mixed",
        techstack: ["TypeScript"],
        amount: 5,
      })
    ).success,
    false,
  );
  assert.equal((await authActions.updateUserProfile({ name: "Candidate" })).success, false);
  assert(fixturesOnlyCheckedAccount(fixture.calls));
});

function fixturesOnlyCheckedAccount(calls: ReturnType<typeof authFixture>["calls"]) {
  return calls.every(({ url }) =>
    ["/auth/v1/user", "/rest/v1/account_access"].includes(url.pathname),
  );
}

test("signup distinguishes the confirmation email limit from other rate limits", async (t) => {
  const fixture = authFixture(t);
  fixture.jar.clear();
  const { POST } = await import("../app/api/auth/[action]/route");
  let errorCode = "over_email_send_rate_limit";
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    assert.equal(new URL(input instanceof Request ? input.url : input).pathname, "/auth/v1/signup");
    return Response.json({ error_code: errorCode, msg: "Rate limited" }, { status: 429 });
  });
  const signup = () =>
    POST(
      request("POST", "/api/auth/signup", { name: "Candidate", email, password: "fixture123" }),
      {
        params: Promise.resolve({ action: "signup" }),
      },
    );
  const quota = await signup();
  assert.equal(quota.status, 429);
  assert.match((await quota.json()).error.message, /email sending limit/);
  errorCode = "over_request_rate_limit";
  const attempts = await signup();
  assert.equal(attempts.status, 429);
  assert.match((await attempts.json()).error.message, /Too many registration attempts/);
});

test("public email registration ignores supplied role and permission fields", async (t) => {
  const fixture = authFixture(t);
  fixture.jar.clear();
  let submitted: unknown;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    assert.equal(url.pathname, "/auth/v1/signup");
    submitted =
      typeof init?.body === "string"
        ? JSON.parse(init.body)
        : input instanceof Request
          ? await input.clone().json()
          : undefined;
    return Response.json({ user: { id: other, email }, session: null });
  });
  const { POST } = await import("../app/api/auth/[action]/route");
  const response = await POST(
    request("POST", "/api/auth/signup", {
      name: "Candidate",
      email,
      password: "fixture123",
      role: "super_admin",
      permissions: ["admin.access", "users.delete"],
    }),
    { params: Promise.resolve({ action: "signup" }) },
  );
  assert.equal(response.status, 200);
  assert.deepEqual((submitted as { data: unknown }).data, { name: "Candidate" });
});

test("password and OAuth sign-in direct suspended accounts to restricted access", async (t) => {
  const fixture = authFixture(t);
  const auth = await import("../app/api/auth/[action]/route");
  const callback = await import("../app/auth/callback/route");
  const signin = () =>
    auth.POST(request("POST", "/api/auth/signin", { email, password: "fixture-password" }), {
      params: Promise.resolve({ action: "signin" }),
    });
  const checkCallback = async (path: string) => {
    fixture.jar.set(`${authCookie}-code-verifier`, fixture.cookieValue("local-fixture-verifier"));
    const response = await callback.GET(request("GET", "/auth/callback?code=fixture-code"));
    assert.equal(response.status, 307);
    assert.equal(response.headers.get("location"), `http://app.test${path}`);
  };
  assert.deepEqual(await (await signin()).json(), { ok: true });
  await checkCallback("/dashboard");
  const inviteRedirect = await callback.GET(request("GET", "/auth/callback"));
  assert.equal(inviteRedirect.status, 307);
  assert.equal(inviteRedirect.headers.get("location"), "http://app.test/auth/accept-invite");
  fixture.status = "suspended";
  assert.deepEqual(await (await signin()).json(), { ok: true, restricted: true });
  await checkCallback("/account-restricted");
});

test("suspended accounts may download only their own historical receipts", async (t) => {
  const fixture = authFixture(t);
  fixture.status = "suspended";
  const receipt = await import("../app/api/billing/receipts/[id]/route");
  const download = (id: string) =>
    receipt.GET(request("GET", `/api/billing/receipts/${id}`), { params: Promise.resolve({ id }) });
  assert.equal((await download("pay_other")).status, 404);
  const own = await download("pay_owned");
  assert.equal(own.status, 200);
  assert.equal(own.headers.get("content-type"), "application/pdf");
});

test("suspended accounts may cancel their own subscription and sign out", async (t) => {
  const fixture = authFixture(t);
  fixture.status = "suspended";
  const cancel = await import("../app/api/billing/subscription/cancel/route");
  const auth = await import("../app/api/auth/[action]/route");
  const submit = (id: string) =>
    cancel.POST(request("POST", "/api/billing/subscription/cancel", { id }));
  assert.equal((await submit(other)).status, 404);
  assert.deepEqual(await (await submit(owner)).json(), { ok: true });
  assert.equal(fixture.calls.filter(({ url }) => url.hostname === "api.razorpay.com").length, 1);
  const signout = await auth.POST(request("POST", "/api/auth/signout"), {
    params: Promise.resolve({ action: "signout" }),
  });
  assert.equal(signout.status, 200);
  assert.equal(fixture.jar.has(authCookie), false);
});

test("suspended owners may delete their account after recent sign-in", async (t) => {
  const fixture = authFixture(t);
  fixture.status = "suspended";
  const account = await import("../app/api/settings/account/route");
  const deleteAccount = (confirmEmail: string) =>
    account.DELETE(request("DELETE", "/api/settings/account", { confirmEmail }));
  assert.equal((await deleteAccount("someone@example.test")).status, 400);
  const result = await deleteAccount(email);
  assert.equal(result.status, 204, await result.text());
  assert.equal(
    fixture.calls.filter(
      ({ url, method }) => method === "DELETE" && url.pathname === `/auth/v1/admin/users/${owner}`,
    ).length,
    1,
  );
});

test("normal users cannot change another account's suspension status", async (t) => {
  const fixture = authFixture(t);
  const status = await import("../app/api/admin/users/[id]/status/route");
  const response = await status.POST(
    request("POST", `/api/admin/users/${other}/status`, { status: "suspended" }),
    { params: Promise.resolve({ id: other }) },
  );
  assert.equal(response.status, 404);
  assert(fixturesOnlyCheckedAccount(fixture.calls));
});

test("active administrators can suspend and reactivate another account", async (t) => {
  const fixture = authFixture(t);
  fixture.role = "admin";
  const { POST } = await import("../app/api/admin/users/[id]/status/route");
  const change = (id: string, status: string) =>
    POST(request("POST", `/api/admin/users/${id}/status`, { status, reason: "Support request" }), {
      params: Promise.resolve({ id }),
    });
  assert.equal((await change(owner, "suspended")).status, 400);
  for (const state of ["suspended", "active"]) {
    const response = await change(other, state);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).status, state);
  }
  fixture.status = "suspended";
  assert.equal((await change(other, "suspended")).status, 403);
  assert.equal(fixture.targetStatus, "active");
});

test("revoking the actor's role takes effect with the original session cookie", async (t) => {
  const fixture = authFixture(t);
  const { POST } = await import("../app/api/admin/users/[id]/status/route");
  const change = () =>
    POST(
      request("POST", `/api/admin/users/${other}/status`, {
        status: "active",
        reason: "Staff request",
      }),
      { params: Promise.resolve({ id: other }) },
    );
  fixture.role = "admin";
  assert.equal((await change()).status, 200);
  fixture.role = "user";
  assert.equal((await change()).status, 404);
  assert.equal(
    fixture.calls.filter((c) => c.url.pathname.endsWith("/change_account_access")).length,
    1,
  );
});
