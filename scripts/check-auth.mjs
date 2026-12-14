import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { fixturePolicy, startAiFixture } from "./ai-fixture.mjs";
import { createClient } from "@supabase/supabase-js";

const stackArgs = process.env.EXAMIFY_AUTH_TEST_WORKDIR
  ? ["--workdir", process.env.EXAMIFY_AUTH_TEST_WORKDIR]
  : [];
const stack = JSON.parse(
  execFileSync(
    process.execPath,
    ["node_modules/supabase/dist/supabase.js", "status", "--output", "json", ...stackArgs],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    },
  ),
);
const verifyConfirmation = process.argv.includes("--confirm-email");
const requireCurrentPassword = process.argv.includes("--require-current-password");
const authOrigin = new URL(stack.API_URL).origin;
const mailOrigin = new URL(stack.MAILPIT_URL).origin;
for (const origin of [authOrigin, mailOrigin]) {
  assert.ok(["127.0.0.1", "localhost"].includes(new URL(origin).hostname), "Use the local stack");
}

const listener = createServer().listen(0, "127.0.0.1");
await once(listener, "listening");
const { port } = listener.address();
await new Promise((resolve) => listener.close(resolve));
const origin = "http://127.0.0.1:" + port;
const browserMode = process.argv.includes("--browser");
assert.ok(
  !browserMode || !verifyConfirmation,
  "Run confirmation separately from the browser smoke test",
);
const liveSetup = process.argv.includes("--voice-setup-live");
const voiceMode = liveSetup || process.argv.includes("--voice");
const microphoneFixture = process.env.EXAMIFY_TEST_MICROPHONE_WAV;
assert.ok(!voiceMode || browserMode, "Voice verification requires --browser");
assert.ok(!liveSetup || microphoneFixture, "Live setup requires a spoken WAV fixture");
const agentName = voiceMode
  ? "examify-smoke-" + randomUUID().slice(0, 8)
  : process.env.LIVEKIT_AGENT_NAME;
const setupFixture = process.argv.includes("--voice-setup-fixture");
assert.ok(!setupFixture || !voiceMode, "Run the setup fixture separately");
const callbackFixtureSecret = setupFixture ? randomUUID() : undefined;
const fixture =
  setupFixture || process.argv.includes("--ai-fixture") ? await startAiFixture() : null;
const server = spawn(
  process.execPath,
  ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)],
  {
    env: {
      ...process.env,
      APP_URL: browserMode ? origin : "http://localhost:3000",
      NEXT_PUBLIC_SUPABASE_URL: authOrigin,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: stack.PUBLISHABLE_KEY,
      SUPABASE_SECRET_KEY: stack.SECRET_KEY,
      ...(callbackFixtureSecret && {
        AGENT_CALLBACK_SECRET: callbackFixtureSecret,
      }),
      ...(agentName && { LIVEKIT_AGENT_NAME: agentName }),
      ...(process.argv.includes("--expect-ai-unavailable") && {
        AI_POLICY_JSON: fixturePolicy,
        OPENAI_API_KEY: "",
        GEMINI_API_KEY: "",
      }),
      ...(fixture && {
        OPENAI_BASE_URL: fixture.url,
        AI_POLICY_JSON: fixturePolicy,
        GEMINI_API_KEY: "",
        OPENAI_API_KEY: "examify-local-response-fixture",
      }),
    },
    stdio: "inherit",
    windowsHide: true,
  },
);

const admin = createClient(authOrigin, stack.SECRET_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const cookies = new Map();
const email = "examify-check-" + randomUUID() + "@example.test";
const firstPassword = randomUUID() + "!1a";
const nextPassword = randomUUID() + "!2b";
let userId;
let agent;

async function request(path, method = "GET", body) {
  const headers = new Headers();
  if (cookies.size)
    headers.set("Cookie", [...cookies].map(([key, value]) => key + "=" + value).join("; "));
  if (body) headers.set("Content-Type", "application/json");
  const response = await fetch(origin + path, {
    method,
    headers,
    redirect: "manual",
    body: body && JSON.stringify(body),
  });
  for (const value of response.headers.getSetCookie()) {
    const assignment = value.split(";")[0];
    const separator = assignment.indexOf("=");
    const key = assignment.slice(0, separator);
    if (/;\s*Max-Age=0(?:;|$)/i.test(value)) cookies.delete(key);
    else cookies.set(key, assignment.slice(separator + 1));
  }
  return response;
}

async function followEmail(subject) {
  let messageId;
  for (let retries = 0; retries < 25; retries++) {
    const mail = await fetch(
      mailOrigin + "/api/v1/search?query=" + encodeURIComponent("to:" + email),
    );
    assert.equal(mail.status, 200);
    const result = await mail.json();
    messageId = result.messages.find((message) => subject.test(message.Subject))?.ID;
    if (messageId) break;
    await delay(200);
  }
  assert.ok(messageId, "Expected email arrived");
  const message = await (await fetch(mailOrigin + "/api/v1/message/" + messageId)).json();
  const match = message.HTML?.match(/href="([^"]+\/verify\?[^"]+)"/i);
  assert.ok(match, "Email contains a verification link");
  const action = new URL(match[1].replaceAll("&amp;", "&"));
  assert.ok(["127.0.0.1", "localhost"].includes(action.hostname));
  const verify = await fetch(action, { redirect: "manual" });
  assert.equal(verify.status, 303);
  const callback = new URL(verify.headers.get("location"));
  assert.equal(callback.pathname, "/auth/callback");
  return request(callback.pathname + callback.search);
}

try {
  let ready = false;
  for (let retries = 0; retries < 60; retries++) {
    if (server.exitCode !== null) throw Error("Next.js exited during startup");
    try {
      ready = (await request("/")).ok;
      if (ready) break;
    } catch {}
    await delay(250);
  }
  assert.ok(ready);
  assert.equal((await request("/dashboard")).status, 307);
  const unavailableGoogle = await request("/api/auth/google", "POST", {});
  assert.equal(unavailableGoogle.status, 503);
  assert.equal((await unavailableGoogle.json()).error.code, "GOOGLE_UNAVAILABLE");

  const signup = await request("/api/auth/signup", "POST", {
    name: "Test Candidate",
    email,
    password: firstPassword,
  });
  assert.equal(signup.status, 200);
  assert.equal((await signup.json()).signedIn, !verifyConfirmation);
  if (verifyConfirmation) {
    assert.equal((await request("/api/auth/me")).status, 401);
    const preconfirmation = await request("/api/auth/signin", "POST", {
      email,
      password: firstPassword,
    });
    assert.equal(preconfirmation.status, 403);
    assert.equal((await preconfirmation.json()).error.code, "EMAIL_NOT_CONFIRMED");
    const confirmed = await followEmail(/confirm/i);
    assert.equal(confirmed.status, 307);
    assert.equal(new URL(confirmed.headers.get("location")).pathname, "/dashboard");
    assert.ok(confirmed.headers.getSetCookie().some((value) => /;\s*HttpOnly/i.test(value)));
    console.log(
      "Confirm-email flow passed: unconfirmed sign-in denied, Mailpit confirmation, and PKCE session established.",
    );
  }
  const identity = await request("/api/auth/me");
  assert.equal(identity.status, 200, "Signup or confirmation established a session");
  const { user } = await identity.json();
  userId = user.id;
  assert.equal(user.name, "Test Candidate");
  assert.ok(signup.headers.getSetCookie().some((value) => /;\s*HttpOnly/i.test(value)));
  const initialDashboard = await request("/dashboard");
  assert.equal(initialDashboard.status, 307);
  assert.equal(initialDashboard.headers.get("location"), "/onboarding");
  if (!browserMode) {
    const profile = await admin.from("profiles").update({ onboarded: true }).eq("id", userId);
    assert.equal(profile.error, null, "Prepare an onboarded local API fixture");
  }
  assert.ok((await request("/api/auth/signout", "POST")).ok);
  assert.equal((await request("/api/auth/me")).status, 401);

  if (browserMode) {
    if (voiceMode) {
      const config = parseEnv(readFileSync(".env", "utf8"));
      agent = spawn(process.execPath, ["agent/dist/main.js", "start"], {
        env: {
          ...process.env,
          ...config,
          APP_URL: origin,
          VOICE_AI_PROVIDER: "gemini",
          LIVEKIT_AGENT_NAME: agentName,
        },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(Error("Voice worker registration timed out")),
          20000,
        );
        agent.on("exit", (code) => {
          clearTimeout(timeout);
          reject(Error("Voice worker exited " + code));
        });
        for (const output of [agent.stdout, agent.stderr])
          output.on("data", (chunk) => {
            if (/registered worker/i.test(chunk.toString())) {
              clearTimeout(timeout);
              resolve();
            }
          });
      });
    }
    const { chromium } = await import("playwright-core");
    const browser = await chromium.launch({
      channel: process.env.BROWSER_CHANNEL || "chrome",
      headless: true,
      ...(voiceMode && {
        args: [
          "--use-fake-device-for-media-stream",
          "--use-fake-ui-for-media-stream",
          ...(microphoneFixture ? ["--use-file-for-fake-audio-capture=" + microphoneFixture] : []),
        ],
      }),
    });
    try {
      const page = await browser.newPage({
        viewport: { width: 390, height: 844 },
      });
      page.setDefaultTimeout(10000);
      await page.goto(origin);
      await page
        .getByRole("heading", {
          name: /Rehearse out loud/,
        })
        .waitFor();
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      );
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.getByRole("link", { name: "Sign in", exact: true }).click();
      await page.getByLabel("Email").fill(email);
      await page.getByLabel("Password", { exact: true }).fill(firstPassword);
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await page.getByRole("button", { name: "Skip setup" }).click();
      await page.waitForURL("**/dashboard");
      await page.goto(origin + "/settings");
      await page.getByRole("heading", { name: "Settings" }).waitFor();
      const credit = await page.request.get(origin + "/api/credits");
      assert.equal(credit.status(), 200);
      assert.equal((await credit.json()).available, 20);
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(origin + "/interview");
      await page.getByRole("heading", { name: "New interview" }).waitFor();
      if (liveSetup) {
        await page.context().grantPermissions(["microphone"]);
        await page.goto(origin + "/interview/voice");
        await page.getByRole("button", { name: "Start setup call" }).click();
        let setup;
        for (let i = 0; i < 80; i++) {
          const { data, error } = await admin
            .from("attempts")
            .select("interview_id,transcript")
            .eq("owner_id", userId)
            .eq("mode", "setup")
            .maybeSingle();
          assert.equal(error, null);
          if (data?.interview_id) {
            setup = data;
            break;
          }
          await delay(1000);
        }
        assert.ok(setup, "Expected the Gemini Live setup tool to save an interview");
        assert.ok(setup.transcript.some((turn) => turn.role === "user"));
        await page.getByRole("button", { name: "End interview", exact: true }).click();
        await page.getByRole("alertdialog").getByRole("button", { name: "End interview" }).click();
        await page.waitForURL("**/dashboard", { timeout: 20_000 });
        const interview = await page.request.get(origin + "/api/interviews/" + setup.interview_id);
        assert.equal(interview.status(), 200);
        const details = await interview.json();
        assert.match(details.role, /back[ -]?end developer/i);
        assert.equal(details.level, "Junior");
        assert.equal(details.focus, "Mixed");
        assert.equal(details.questionCount, 5);
        const ledger = await page.request.get(origin + "/api/credits");
        assert.equal((await ledger.json()).available, 20);
        console.log(
          "Live voice setup passed with a linked five-question interview and no setup charge.",
        );
      } else if (voiceMode) {
        const id = randomUUID();
        const interview = await admin.from("interviews").insert({
          id,
          owner_id: userId,
          role: "Backend developer",
          type: "Mixed",
          level: "Junior",
          questions: ["Explain an index.", "What makes it useful?", "What does it cost?"],
          techstack: [],
        });
        assert.equal(interview.error, null);
        await page.context().grantPermissions(["microphone"]);
        await page.goto(origin + "/interview/" + id);
        await page.getByRole("button", { name: "Join interview" }).click();
        let captured;
        for (let i = 0; i < (microphoneFixture ? 45 : 25); i++) {
          const attempt = await admin
            .from("attempts")
            .select("id,transcript")
            .eq("interview_id", id)
            .maybeSingle();
          if (
            attempt.data?.transcript.some((turn) => turn.role === "assistant") &&
            (!microphoneFixture || attempt.data.transcript.some((turn) => turn.role === "user"))
          ) {
            const billed = await admin
              .from("ai_credit_usage")
              .select("state")
              .eq("id", attempt.data.id)
              .single();
            assert.equal(billed.data?.state, "consumed");
            captured = attempt.data.id;
            break;
          }
          await delay(1000);
        }
        assert.ok(
          captured,
          "Expected Gemini Live transcript turns persisted by the LiveKit worker",
        );
        if (microphoneFixture) {
          await page.getByRole("button", { name: "End interview", exact: true }).click();
          await page
            .getByRole("alertdialog")
            .getByRole("button", { name: "End interview" })
            .click();
          await page.waitForURL("**/interview/" + id + "/feedback", {
            timeout: 75_000,
          });
          const feedback = await page.request.get(origin + "/api/interviews/" + id + "/feedback");
          assert.equal(feedback.status(), 200);
          assert.equal((await feedback.json()).skills.length, 5);
          const ledger = await page.request.get(origin + "/api/credits");
          assert.equal((await ledger.json()).available, 14);
          console.log(
            "Live practice passed with a transcript, feedback and six credits for three questions.",
          );
        }
        await page.goto(origin + "/interview");
        console.log(
          "Gemini Live and LiveKit browser check passed with a settled practice reservation.",
        );
      }
      const account = page.getByRole("button", { name: /Test Candidate/ });
      await account.click();
      await page.getByRole("menuitem", { name: "Sign out" }).click();
      await page.waitForURL(origin + "/");
      await page.goto(origin + "/settings");
      await page.waitForURL("**/sign-in");
      console.log(
        "Chromium desktop/mobile check passed: landing, login, credits, builder, logout and protected settings.",
      );
    } finally {
      await browser.close();
    }
    assert.equal(
      (
        await request("/api/auth/signin", "POST", {
          email,
          password: firstPassword,
        })
      ).status,
      200,
    );
  } else {
    assert.equal((await request("/api/auth/forgot", "POST", { email })).status, 200);
    const confirmed = await followEmail(/reset/i);
    assert.equal(confirmed.status, 307);
    assert.equal(new URL(confirmed.headers.get("location")).pathname, "/auth/reset");
    assert.ok((await request("/api/auth/password", "POST", { password: nextPassword })).ok);
    assert.ok((await request("/api/auth/signout", "POST")).ok);
    assert.equal(
      (
        await request("/api/auth/signin", "POST", {
          email,
          password: firstPassword,
        })
      ).status,
      401,
    );
    assert.equal(
      (
        await request("/api/auth/signin", "POST", {
          email,
          password: nextPassword,
        })
      ).status,
      200,
    );
    assert.equal((await request("/dashboard")).status, 200);
  }
  if (requireCurrentPassword) {
    const password = randomUUID() + "!3c";
    assert.equal((await request("/api/auth/password", "POST", { password })).status, 400);
    assert.equal(
      (
        await request("/api/settings/password", "PATCH", {
          currentPassword: "incorrect",
          newPassword: password,
        })
      ).status,
      400,
    );
    const currentPassword = browserMode ? firstPassword : nextPassword;
    assert.equal(
      (
        await request("/api/settings/password", "PATCH", {
          currentPassword,
          newPassword: password,
        })
      ).status,
      200,
    );
    console.log(
      "Current-password checks passed: missing and incorrect values denied and the correct password accepted.",
    );
  }
  const settings = await request("/api/settings/preferences", "PATCH", {
    liveCaptions: false,
    theme: "dark",
  });
  assert.equal(settings.status, 200);
  assert.equal((await settings.json()).preferences.theme, "dark");
  const currentSession = await request("/api/settings/sessions");
  assert.equal(currentSession.status, 200);
  assert.equal(
    (await currentSession.json()).sessions.filter((session) => session.current).length,
    1,
  );
  const balance = async () => {
    const response = await request("/api/credits");
    assert.equal(response.status, 200);
    return response.json();
  };
  const expectedBalance = voiceMode && !liveSetup ? 14 : 20;
  assert.equal((await balance()).available, expectedBalance);
  if (setupFixture) {
    const start = await request("/api/voice", "POST", { mode: "setup" });
    assert.equal(start.status, 200);
    const { id } = await start.json();
    const worker = randomUUID();
    const replacement = randomUUID();
    const workerCall = (workerId, payload) =>
      fetch(origin + "/api/internal/voice/" + id, {
        method: "POST",
        headers: {
          Authorization: "Bearer " + callbackFixtureSecret,
          "Content-Type": "application/json",
          "x-worker-id": workerId,
        },
        body: JSON.stringify(payload),
      });
    assert.equal(
      (await workerCall(worker, { action: "open", provider: "openai", model: "gpt-realtime" }))
        .status,
      200,
    );
    const turns = [{ role: "assistant", content: "What role are you preparing for?" }];
    assert.equal((await workerCall(worker, { action: "checkpoint", turns })).status, 200);
    assert.equal(
      (await workerCall(replacement, { action: "open", provider: "openai", model: "gpt-realtime" }))
        .status,
      200,
    );
    const setup = {
      action: "setup",
      spec: {
        role: "Backend developer",
        level: "Junior",
        type: "Mixed",
        techstack: ["PostgreSQL"],
        amount: 5,
      },
    };
    assert.equal((await workerCall(worker, setup)).status, 409);
    const saved = await workerCall(replacement, setup);
    assert.equal(saved.status, 200);
    assert.equal((await saved.json()).id, id);
    const retry = await workerCall(replacement, setup);
    assert.equal(retry.status, 200);
    assert.equal((await retry.json()).id, id);
    assert.equal((await workerCall(replacement, { action: "end", turns })).status, 200);
    const attempt = await (await request("/api/attempts/" + id)).json();
    assert.equal(attempt.interview_id, id);
    assert.ok(attempt.ended_at);
    assert.equal((await balance()).available, 20);
    assert.deepEqual(fixture.calls, { questions: 1, feedback: 0 });
    console.log(
      "Voice setup worker API passed with stale lease rejection, one generation across retries and no setup charge.",
    );
  }
  const unavailable = process.argv.includes("--expect-ai-unavailable");
  if (!setupFixture && (fixture || unavailable || process.argv.includes("--ai"))) {
    const created = await request("/api/interviews", "POST", {
      role: "Backend developer",
      level: "Junior",
      focus: "Mixed",
      questionCount: 5,
      techStack: ["PostgreSQL"],
      source: "form",
    });
    if (unavailable) {
      assert.equal(created.status, 503);
      assert.equal((await created.json()).error.code, "AI_UNAVAILABLE");
      const result = await balance();
      assert.equal(result.available, 20);
      assert.equal(result.history[0].state, "released");
      console.log("Provider outage check passed: HTTP 503 and full credit returned.");
    } else {
      assert.equal(created.status, 201, "OpenAI questions and transactional credit settlement");
      const { id } = await created.json();
      assert.equal((await balance()).available, expectedBalance);
      const { questions } = await (await request("/api/interviews/" + id)).json();
      assert.equal(new Set(questions).size, 5);
      const attemptId = randomUUID();
      const attemptFixture = await admin.from("attempts").insert({
        id: attemptId,
        owner_id: userId,
        interview_id: id,
        mode: "practice",
        ended_at: new Date().toISOString(),
        questions,
        transcript: [
          { role: "assistant", content: questions[0] },
          {
            role: "user",
            content:
              "I would reproduce the issue with a focused test and compare the expected behavior with the actual result. I would inspect the query plan before choosing an index.",
          },
        ],
      });
      assert.equal(attemptFixture.error, null, "Could not prepare a local transcript fixture");
      const assessments = await Promise.all(
        Array.from({ length: 3 }, () =>
          request("/api/interviews/" + id + "/complete", "POST", { attemptId }),
        ),
      );
      for (const response of assessments) assert.equal(response.status, 200);
      const report = await request("/api/interviews/" + id + "/feedback");
      assert.equal(report.status, 200);
      assert.equal((await report.json()).skills.length, 5);
      const pdf = await request("/api/interviews/" + id + "/feedback/export");
      assert.equal(pdf.status, 200);
      assert.equal(pdf.headers.get("content-type"), "application/pdf");
      assert.equal((await balance()).available, expectedBalance);
      if (fixture) assert.deepEqual(fixture.calls, { questions: 1, feedback: 1 });
      console.log(
        "AI path passed (" +
          (fixture ? "loopback provider fixture" : "configured providers") +
          ") generated five questions, one evaluation across three concurrent calls and a PDF without an additional charge.",
      );
    }
  }
  console.log(
    browserMode
      ? "Local settings, active session and credit API checks passed."
      : "Local browser-session API check passed: signup, HttpOnly cookies, dashboard, logout, recovery email, PKCE callback and password reset.",
  );
} finally {
  if (agent && agent.exitCode === null) {
    const closed = once(agent, "close");
    agent.kill();
    await closed;
  }
  if (fixture) await new Promise((resolve) => fixture.server.close(resolve));
  if (server.exitCode === null) {
    const closed = once(server, "close");
    server.kill();
    await closed;
  }
  if (!userId) {
    const { data, error } = await admin.auth.admin.listUsers();
    if (error) throw Error("Could not check local fixture cleanup");
    userId = data.users.find((user) => user.email === email)?.id;
  }
  if (userId) {
    const { error } = await admin.auth.admin.deleteUser(userId);
    if (error) throw Error("Could not delete local auth fixture");
  }
}
