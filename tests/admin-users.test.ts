import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import nextHeaders from "next/headers";

const adminId = "11111111-1111-4111-8111-111111111111";
const targetId = "22222222-2222-4222-8222-222222222222";
const subscriptionId = "sub_admin_test";
const email = "admin@example.test";
const targetEmail = "candidate@example.test";
const cookieName = "sb-db-auth-token";
const request = (method: string, path: string, body?: unknown) =>
  new Request(`http://app.test${path}`, {
    method,
    ...(body === undefined
      ? {}
      : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });

function fixture(
  t: TestContext,
  options: { role?: "admin" | "user"; scheduled?: boolean; providerFailure?: boolean } = {},
) {
  process.env.APP_URL = "http://app.test";
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://db.test";
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "test-publishable";
  process.env.SUPABASE_SECRET_KEY = "test-service-role";
  process.env.RAZORPAY_KEY_ID = "test-razorpay-key";
  process.env.RAZORPAY_KEY_SECRET = "test-razorpay-secret";
  const now = Math.floor(Date.now() / 1000);
  const token = [
    Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url"),
    Buffer.from(JSON.stringify({ sub: adminId, exp: now + 3600 })).toString("base64url"),
    "fixture-signature",
  ].join(".");
  const session = {
    access_token: token,
    refresh_token: "fixture-refresh",
    expires_at: now + 3600,
    expires_in: 3600,
    token_type: "bearer",
    user: { id: adminId, email, aud: "authenticated", app_metadata: {}, user_metadata: {} },
  };
  const cookie = `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`;
  t.mock.method(nextHeaders, "cookies", async () => ({
    getAll: () => [{ name: cookieName, value: cookie }],
    set() {},
  }));

  const calls: { url: URL; method: string; body: {email?: string; data?:{name?:string};action?:string;result?:string;cancel_at_cycle_end?:boolean} }[] = [];
  let auditId = 1;
  let providerStatus = "active";
  let providerHasScheduledChanges = false;
  let adminCancelToken: string | null = null;
  const role = options.role ?? "admin";
  let scheduled = options.scheduled ?? false;
  const providerFailure = options.providerFailure ?? false;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body });
    if (url.pathname === "/auth/v1/user")
      return Response.json({
        id: adminId,
        email,
        aud: "authenticated",
        app_metadata: {},
        user_metadata: {},
      });
    if (url.pathname === "/auth/v1/invite" && method === "POST")
      return Response.json({
        id: targetId,
        email: targetEmail,
        user_metadata: { name: "Candidate" },
      });
    if (url.pathname === "/auth/v1/admin/users" && method === "POST")
      return Response.json({
        user: { id: targetId, email: targetEmail, user_metadata: body.user_metadata },
      });
    if (url.pathname === `/auth/v1/admin/users/${targetId}` && method === "GET")
      return Response.json({ user: { id: targetId, email: targetEmail, user_metadata: {} } });
    if (url.pathname === `/auth/v1/admin/users/${targetId}` && method === "PUT")
      return Response.json({ id: targetId, email: targetEmail, user_metadata: body.user_metadata });
    if (url.pathname === `/auth/v1/admin/users/${targetId}` && method === "DELETE")
      return Response.json({ user: { id: targetId } });
    if(url.pathname==="/rest/v1/account_access") return Response.json([{role,status:"active",permissions:role==="admin"?["admin.access","users.view","users.invite","users.create","users.update","users.delete","roles.assign","subscriptions.cancel","subscriptions.view","payments.view","analytics.view","audit.view","billing.view"]:[]}]);
    if(url.pathname==="/rest/v1/rpc/prepare_staff_invitation") return Response.json(crypto.randomUUID());
    if(url.pathname==="/rest/v1/rpc/change_account_access") return new Response(null,{status:204});
    if(url.pathname==="/rest/v1/rpc/rbac_target") return Response.json(true);
    if(url.pathname==="/rest/v1/rpc/target_actions")return Response.json([]);
    if(url.pathname==="/rest/v1/admin_audit_log" && method==="GET" && url.searchParams.has("id")) return Response.json({affected_user_id:targetId,result:"success"});
    if (url.pathname === "/rest/v1/billing_accounts" && method === "GET") {
      if(url.searchParams.get("select")==="account_type")return Response.json({account_type:"staff"});
      const owner = url.searchParams.get("owner_id");
      return Response.json(
        owner === `eq.${targetId}`
          ? [{ role: "user", status: "active" }]
          : [{ role, status: "active" }],
      );
    }
    if (url.pathname === "/rest/v1/rpc/admin_users" && method === "POST") {
      const status = calls.some(
        (call) => call.url.pathname === "/rest/v1/billing_accounts" && call.method === "PATCH",
      )
        ? "suspended"
        : "active";
      return Response.json([
        {
          id: targetId,
          name: "Candidate",
          email: targetEmail,
          photo_url: null,
          role: "user",
          status,
          plan: "pro_month",
          plan_status: "active",
          subscription_status: scheduled ? "cancelled" : "active",
          plan_renews_at: "2026-12-29T00:00:00Z",
          credits: 100,
          credits_purchased: 200,
          credits_used: 100,
          interviews: 2,
          revenue_inr: 449,
          created_at: "2026-11-01T00:00:00Z",
          last_active_at: "2026-11-29T00:00:00Z",
          total: 1,
        },
      ]);
    }
    if (url.pathname === "/rest/v1/rpc/credit_ledger" && method === "POST")
      return Response.json([]);
    if (url.pathname === "/rest/v1/interviews" && method === "GET")
      return Response.json([
        {
          id: "33333333-3333-4333-8333-333333333333",
          role: "Frontend Engineer",
          level: "Mid-level",
          type: "technical",
          source: "form",
          created_at: "2026-11-28T12:00:00Z",
        },
      ]);
    if (url.pathname === "/rest/v1/payments" && method === "GET") return Response.json([]);
    if (url.pathname === "/rest/v1/admin_audit_log" && method === "GET") return Response.json([]);
    if (url.pathname === "/rest/v1/profiles" && method === "PATCH") return Response.json([]);
    if (url.pathname === "/rest/v1/admin_audit_log" && method === "POST")
      return Response.json({ id: auditId++ });
    if (url.pathname === "/rest/v1/admin_audit_log" && method === "PATCH")
      return new Response(null, { status: 204 });
    if (url.pathname === "/rest/v1/billing_accounts" && method === "PATCH")
      return Response.json([{ owner_id: targetId }]);
    if (url.pathname === "/rest/v1/subscriptions" && method === "GET") {
      if (url.searchParams.get("razorpay_id") === `eq.${subscriptionId}`)
        return Response.json({
          owner_id: targetId,
          razorpay_id: subscriptionId,
          product_id: "pro_month",
          currency: "INR",
          status: providerStatus,
          cancel_scheduled: scheduled,
          current_end: "2026-12-29T00:00:00Z",
          admin_cancel_token: adminCancelToken,
        });
      return Response.json([]);
    }
    if (url.pathname === "/rest/v1/subscriptions" && method === "PATCH") {
      if (body.admin_cancel_token === null) adminCancelToken = null;
      return Response.json([]);
    }
    if (url.pathname === "/rest/v1/rpc/claim_authorized_cancel" && method === "POST") {
      adminCancelToken = body.p_token;
      return Response.json(true);
    }
    if (url.pathname === "/rest/v1/rpc/sync_subscription" && method === "POST")
      return Response.json(true);
    if (url.pathname === "/rest/v1/rpc/schedule_subscription_cancel" && method === "POST") {
      scheduled = true;
      return Response.json(true);
    }
    if (url.pathname === "/rest/v1/rpc/begin_admin_deletion" && method === "POST")
      return Response.json({ state: "ready", subscription_ids: [] });
    if (url.pathname === "/rest/v1/rpc/authorize_account_deletion" && method === "POST")
      return Response.json(true);
    if (url.pathname === "/rest/v1/rpc/release_account_deletion" && method === "POST")
      return Response.json(true);
    if (url.pathname === `/v1/subscriptions/${subscriptionId}` && method === "GET")
      return Response.json({
        id: subscriptionId,
        status: providerStatus,
        current_end: 1798502400,
        has_scheduled_changes: providerHasScheduledChanges,
        schedule_change_at: providerHasScheduledChanges ? "cycle_end" : null,
      });
    if (url.pathname === `/v1/subscriptions/${subscriptionId}/cancel` && method === "POST") {
      if (providerFailure) {
        providerHasScheduledChanges = true;
        return Response.json({ error: { description: "temporary outage" } }, { status: 503 });
      }
      assert.equal(body.cancel_at_cycle_end, true);
      providerStatus = "active";
      providerHasScheduledChanges = true;
      return Response.json({
        id: subscriptionId,
        status: providerStatus,
        current_end: 1798502400,
        has_scheduled_changes: true,
        schedule_change_at: "cycle_end",
      });
    }
    throw new Error(`Unexpected fixture request ${method} ${url}`);
  });
  return { calls, setScheduled: (value: boolean) => (scheduled = value) };
}

test("admin invitation sends a password setup link and records the user action", async (t) => {
  const { calls } = fixture(t);
  const users = await import("../app/api/admin/users/route");
  const response = await users.POST(
    request("POST", "/api/admin/users", {
      name: "Candidate",
      email: targetEmail,
      role:"employee",status:"active",reason: "Support onboarding",
    }),
  );
  assert.equal(response.status, 200, await response.clone().text());
  assert.deepEqual(await response.json(), { id: targetId, email: targetEmail });
  const invite = calls.find((call) => call.url.pathname === "/auth/v1/invite");
  assert.equal(invite?.body.email, targetEmail);
  assert.equal(invite?.body.data?.name, "Candidate");
  assert.equal(invite?.url.searchParams.get("redirect_to"), "http://app.test/auth/callback");
  assert(
    calls.some(
      (call) => call.url.pathname === "/rest/v1/admin_audit_log" && call.method === "POST",
    ),
  );
});

test("staff creation rejects an administrator-supplied password", async (t) => {
  const { calls } = fixture(t);
  const users = await import("../app/api/admin/users/route");
  const initialPassword = "TempPass123!";
  const response = await users.POST(
    request("POST", "/api/admin/users", {
      name: "Candidate",
      email: targetEmail,
      password: initialPassword,
      reason: "Known candidate",role:"employee",status:"active",
    }),
  );

  assert.equal(response.status,400);
  assert.equal(calls.some(call=>call.url.pathname==="/auth/v1/admin/users" || call.url.pathname==="/auth/v1/invite"),false);

});

test("admin routes reject non-admins and invalid requests before performing mutations", async (t) => {
  const { calls } = fixture(t, { role: "user" });
  const users = await import("../app/api/admin/users/route");
  const denied = await users.POST(
    request("POST", "/api/admin/users", { name: "Candidate", email: targetEmail }),
  );
  assert.equal(denied.status, 404);
  const manage = await import("../app/api/admin/users/[id]/manage/route");
  const passwordDenied = await manage.PATCH(
    request("PATCH", `/api/admin/users/${targetId}/manage`, {
      password: "TempPass123!",
      reason: "Support request",
    }),
    { params: Promise.resolve({ id: targetId }) },
  );
  assert.equal(passwordDenied.status, 404);
  assert.equal(
    calls.some(
      (call) => call.url.pathname === `/auth/v1/admin/users/${targetId}` && call.method === "PUT",
    ),
    false,
  );
  assert.equal(
    calls.some((call) => call.url.pathname === "/auth/v1/invite"),
    false,
  );
});

test("admin invitation validates input and user details include account activity and billing records", async (t) => {
  const { calls } = fixture(t);
  const users = await import("../app/api/admin/users/route");
  const invalid = await users.POST(
    request("POST", "/api/admin/users", { name: "", email: "nope" }),
  );
  assert.equal(invalid.status, 400);
  const weakPassword = await users.POST(
    request("POST", "/api/admin/users", {
      name: "Candidate",
      email: targetEmail,
      password: "lettersOnly",
    }),
  );
  assert.equal(weakPassword.status, 400);
  assert.equal(
    calls.some((call) => call.url.pathname === "/auth/v1/admin/users" && call.method === "POST"),
    false,
  );
  assert.equal(
    calls.some((call) => call.url.pathname === "/auth/v1/invite"),
    false,
  );

  const detail = await import("../app/api/admin/users/[id]/route");
  const response = await detail.GET(request("GET", `/api/admin/users/${targetId}`), {
    params: Promise.resolve({ id: targetId }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  const result = await response.json();
  assert.equal(result.user.credits, 100);
  assert.equal(result.subscriptions.length, 0);
  assert.equal(result.interviews[0].role, "Frontend Engineer");
  assert.deepEqual(result.payments, []);
});

test("admin edits profile details and deletes only after an explicit email and reason confirmation", async (t) => {
  const { calls } = fixture(t);
  const manage = await import("../app/api/admin/users/[id]/manage/route");
  const ctx = { params: Promise.resolve({ id: targetId }) };
  const edited = await manage.PATCH(
    request("PATCH", `/api/admin/users/${targetId}/manage`, { name: "Updated Candidate" }),
    ctx,
  );
  assert.equal(
    edited.status,
    200,
    `${await edited.clone().text()} ${calls.map((call) => `${call.method} ${call.url.pathname}`).join(", ")}`,
  );
  assert(
    calls.some((call) => call.url.pathname === "/rest/v1/rpc/change_account_access" && call.method === "POST"),
  );

  const rejected = await manage.DELETE(
    request("DELETE", `/api/admin/users/${targetId}/manage`, {
      confirmEmail: "wrong@example.test",
      reason: "User request",
    }),
    ctx,
  );
  assert.equal(rejected.status, 400);
  assert.equal(
    calls.some(
      (call) =>
        call.url.pathname === `/auth/v1/admin/users/${targetId}` && call.method === "DELETE",
    ),
    false,
  );

  const deleted = await manage.DELETE(
    request("DELETE", `/api/admin/users/${targetId}/manage`, {
      confirmEmail: targetEmail,
      reason: "User requested deletion",
    }),
    ctx,
  );
  assert.equal(deleted.status, 200, await deleted.clone().text());
  assert.equal(
    calls.filter(
      (call) =>
        call.url.pathname === `/auth/v1/admin/users/${targetId}` && call.method === "DELETE",
    ).length,
    1,
  );
});

test("staff administrators cannot overwrite an existing customer password", async (t) => {
  const { calls } = fixture(t);
  const manage = await import("../app/api/admin/users/[id]/manage/route");
  const initialPassword = "TempPass456!";
  const response = await manage.PATCH(
    request("PATCH", `/api/admin/users/${targetId}/manage`, {
      password: initialPassword,
      reason: "Support setup request",
    }),
    { params: Promise.resolve({ id: targetId }) },
  );

  assert.equal(response.status,400);
  assert.equal(calls.some(call=>call.method==="PUT"),false);
  assert.equal(JSON.stringify(calls).includes(initialPassword),false);
});

test("admin password actions cannot target the administrator's own account", async (t) => {
  const { calls } = fixture(t);
  const manage = await import("../app/api/admin/users/[id]/manage/route");
  const response = await manage.PATCH(
    request("PATCH", `/api/admin/users/${adminId}/manage`, {
      password: "TempPass456!",
      reason: "Self password change",
    }),
    { params: Promise.resolve({ id: adminId }) },
  );
  assert.equal(response.status, 400);
  assert.equal(
    calls.some(
      (call) => call.url.pathname === `/auth/v1/admin/users/${adminId}` && call.method === "PUT",
    ),
    false,
  );
});

test("admin cancellation schedules through Razorpay and local billing sync, with duplicates idempotent", async (t) => {
  const { calls, setScheduled } = fixture(t);
  const route =
    await import("../app/api/admin/users/[id]/subscriptions/[subscriptionId]/cancel/route");
  const ctx = { params: Promise.resolve({ id: targetId, subscriptionId }) };
  const cancel = () =>
    route.POST(
      request("POST", `/api/admin/users/${targetId}/subscriptions/${subscriptionId}/cancel`, {
        mode: "cycle_end",
        reason: "Customer support request",
      }),
      ctx,
    );
  const result = await cancel();
  assert.equal(result.status, 200, await result.clone().text());
  assert.deepEqual(await result.json(), {
    status: "active",
    cancelScheduled: true,
    currentEnd: "2026-12-29T00:00:00Z",
  });
  assert(
    calls.some(
      (call) =>
        call.url.pathname === `/v1/subscriptions/${subscriptionId}/cancel` &&
        call.body.cancel_at_cycle_end === true,
    ),
  );
  assert(calls.some((call) => call.url.pathname === "/rest/v1/rpc/schedule_subscription_cancel"));
  assert(calls.some((call) => call.url.pathname === "/rest/v1/rpc/sync_subscription"));
  assert.equal(
    calls.some((call) => call.url.pathname.includes("refund")),
    false,
  );

  setScheduled(true);
  const duplicate = await cancel();
  assert.equal(duplicate.status, 200, await duplicate.clone().text());
  assert.equal(
    calls.filter(
      (call) => call.url.pathname.endsWith("/cancel") && call.url.host === "api.razorpay.com",
    ).length,
    1,
  );
});

test("provider cancellation failures stay pending for reconciliation and do not issue duplicate writes", async (t) => {
  const { calls } = fixture(t, { providerFailure: true });
  const route =
    await import("../app/api/admin/users/[id]/subscriptions/[subscriptionId]/cancel/route");
  const response = await route.POST(
    request("POST", `/api/admin/users/${targetId}/subscriptions/${subscriptionId}/cancel`, {
      mode: "cycle_end",
      reason: "Customer support request",
    }),
    { params: Promise.resolve({ id: targetId, subscriptionId }) },
  );
  assert.equal(response.status, 503);
  assert.equal(
    calls.filter(
      (call) => call.url.pathname.endsWith("/cancel") && call.url.host === "api.razorpay.com",
    ).length,
    1,
  );
  const auditUpdates = calls.filter(
    (call) => call.url.pathname === "/rest/v1/admin_audit_log" && call.method === "PATCH",
  );
  assert.equal(auditUpdates.at(-1)?.body.result, "pending");
  const retry = await route.POST(
    request("POST", `/api/admin/users/${targetId}/subscriptions/${subscriptionId}/cancel`, {
      mode: "cycle_end",
      reason: "Customer support request",
    }),
    { params: Promise.resolve({ id: targetId, subscriptionId }) },
  );
  assert.equal(retry.status, 200, await retry.clone().text());
  assert.equal(
    calls.filter(
      (call) => call.url.pathname.endsWith("/cancel") && call.url.host === "api.razorpay.com",
    ).length,
    1,
  );
  assert.equal(
    calls.filter((call) => call.url.pathname === "/rest/v1/rpc/schedule_subscription_cancel")
      .length,
    1,
  );
});
