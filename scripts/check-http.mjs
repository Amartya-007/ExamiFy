import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

// Exercise the built app with isolated placeholders. No provider credentials are required.
const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const port = probe.address().port;
await new Promise((resolve) => probe.close(resolve));
const origin = "http://127.0.0.1:" + port;
const server = spawn(
  process.execPath,
  ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)],
  {
    env: {
      ...process.env,
      APP_URL: origin,
      NEXT_PUBLIC_SUPABASE_URL: origin,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "local-test-key",
      AGENT_CALLBACK_SECRET: "local-only-fixture-secret",
    },
    stdio: "inherit",
    windowsHide: true,
  },
);
try {
  let ready = false;
  for (let i = 0; i < 80; i++) {
    if (server.exitCode !== null) throw new Error("Server exited during startup");
    try {
      if ((await fetch(origin)).ok) {
        ready = true;
        break;
      }
    } catch {}
    await delay(250);
  }
  assert.ok(ready);
  const probeResponse = await fetch(origin + "/api/health/ready");
  assert.equal(probeResponse.status, 401);
  assert.match(probeResponse.headers.get("cache-control") ?? "", /no-store/);
  const live = await fetch(origin + "/api/health");
  assert.equal(live.status, 200);
  assert.equal((await live.json()).status, "ready");
  for (const path of ["/api/profile", "/api/attempts", "/api/interviews"]) {
    assert.equal((await fetch(origin + path)).status, 401, path);
  }
  assert.equal(
    (
      await fetch(origin + "/api/voice", {
        method: "POST",
        headers: { Origin: "https://example.invalid" },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await fetch(origin + "/api/internal/voice/" + crypto.randomUUID(), {
        method: "POST",
      })
    ).status,
    401,
  );
  // Supabase invitations can carry credentials in a fragment, invisible to the server.
  const callback = await fetch(origin + "/auth/callback", { redirect: "manual" });
  assert.equal(callback.status, 307);
  assert.equal(callback.headers.get("location"), origin + "/auth/accept-invite");
  assert.match(callback.headers.get("cache-control") ?? "", /no-store/);
  assert.equal((await fetch(origin + "/auth/accept-invite")).status, 200);
  const preflight = await fetch(origin + "/api/profile", {
    method: "OPTIONS",
    headers: { Origin: "https://example.invalid", "Access-Control-Request-Method": "PATCH" },
  });
  assert.equal(preflight.headers.has("access-control-allow-origin"), false);
  assert.equal((await fetch(origin + "/auth/reset")).status, 200);
  for (const path of ["/sign-in", "/sign-up", "/forgot-password"]) {
    assert.equal((await fetch(origin + path)).status, 200, path);
  }
  const dashboard = await fetch(origin + "/dashboard", { redirect: "manual" });
  assert.equal(dashboard.status, 307);
  assert.equal(dashboard.headers.get("location"), "/sign-in");
  console.log(
    "HTTP smoke passed: root, private reads, cross-origin write, agent credential, callback and reset page.",
  );
  if (process.argv.includes("--browser")) {
    const { checkPublic } = await import("./check-public.mjs");
    await checkPublic(origin);
    const fixture = spawn(process.execPath, ["scripts/check-voice.mjs", "--load-only"], {
      env: { ...process.env, APP_URL: origin },
      stdio: "inherit",
      windowsHide: true,
    });
    const [code] = await once(fixture, "close");
    assert.equal(code, 0);
  }
} finally {
  if (server.exitCode === null) {
    const closed = once(server, "close");
    server.kill();
    await closed;
  }
}
