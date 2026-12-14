import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { createClient } from "@supabase/supabase-js";
import { fixturePolicy, startAiFixture } from "./ai-fixture.mjs";

let voiceFixture;
if (process.argv.includes("--voice")) {
  voiceFixture = process.env.VOICE_TEST_WAV
    ? resolve(process.env.VOICE_TEST_WAV)
    : fileURLToPath(new URL("../docs/assemblyai-peter.wav", import.meta.url));
  try {
    accessSync(voiceFixture, constants.R_OK);
  } catch {
    throw new Error("Set VOICE_TEST_WAV to a readable WAV file for the hosted voice check.");
  }
}

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
assert.equal(
  new URL(url).hostname,
  "mndgxoalemnwlrwjqpjf.supabase.co",
  "Intended hosted project only",
);
const admin = createClient(url, process.env.SUPABASE_SECRET_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const browser = createClient(url, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const origin = "http://localhost:3217";
const voiceAgentName = "examify-audit-" + randomUUID();
let voiceWorker;
const workerDiagnostics = [];
const fixture = process.argv.includes("--fixture") ? await startAiFixture() : null;
const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", "3217"], {
  env: {
    ...process.env,
    APP_URL: origin,
    ...(process.argv.includes("--voice") && {
      LIVEKIT_AGENT_NAME: voiceAgentName,
    }),
    ...(process.argv.includes("--expect-ai-unavailable") && {
      AI_POLICY_JSON: fixturePolicy,
      OPENAI_API_KEY: "",
      GEMINI_API_KEY: "",
    }),
    ...(fixture && {
      OPENAI_BASE_URL: fixture.url,
      AI_POLICY_JSON: fixturePolicy,
      GEMINI_API_KEY: "",
      OPENAI_API_KEY: "isolated-test-fixture",
    }),
  },
  stdio: "inherit",
  windowsHide: true,
});
const cookies = new Map();
const createdUsers = [];
let password = randomUUID() + "!a1";
const email = "examify-audit-" + randomUUID() + "@example.com";
async function request(path, method = "GET", body) {
  const response = await fetch(origin + path, {
    method,
    redirect: "manual",
    headers: {
      Origin: origin,
      Cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; "),
      ...(body && { "Content-Type": "application/json" }),
    },
    body: body && JSON.stringify(body),
  });
  for (const value of response.headers.getSetCookie()) {
    const [assignment] = value.split(";");
    const index = assignment.indexOf("=");
    cookies.set(assignment.slice(0, index), assignment.slice(index + 1));
  }
  return response;
}
async function json(path, method, body) {
  const r = await request(path, method, body);
  const result = await r.json();
  assert.ok(r.ok, `${path}: ${r.status} ${JSON.stringify(result)}`);
  return result;
}
async function rows(table, user, field = "owner_id") {
  const r = await admin.from(table).select("*").eq(field, user);
  assert.equal(r.error, null);
  return r.data;
}
try {
  for (let i = 0; i < 60; i++) {
    try {
      if ((await request("/api/health")).ok) break;
    } catch {}
    await delay(250);
  }
  const before = await admin.from("attempts").select("mode,ended_at,transcript");
  assert.equal(before.error, null);
  console.log(
    "Existing attempt summary",
    JSON.stringify(
      before.data.map((a) => ({
        mode: a.mode,
        ended: !!a.ended_at,
        userTurns: a.transcript.filter((t) => t.role === "user").length,
      })),
    ),
  );
  const google = await request("/api/auth/google", "POST", {});
  assert.equal(google.status, 503, "Google provider is not configured on this project");
  assert.equal((await google.json()).error.code, "GOOGLE_UNAVAILABLE");
  const signup = await request("/api/auth/signup", "POST", {
    name: "Hosted Audit Candidate",
    email,
    password,
  });
  console.log("Registration HTTP", signup.status);
  const users = await admin.auth.admin.listUsers();
  assert.equal(users.error, null);
  let user = users.data.users.find((u) => u.email === email);
  if (!user) {
    const created = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { name: "Hosted Audit Candidate" },
    });
    assert.equal(created.error, null);
    user = created.data.user;
    console.log(
      "Application registration BLOCKED externally; using isolated admin-created account for remaining checks.",
    );
  }
  if (user) createdUsers.push(user.id);
  assert.ok(user, "Isolated auth.users record exists");
  assert.equal((await rows("profiles", user.id, "id")).length, 1);
  if (process.argv.includes("--voice")) {
    assert.equal(
      (await admin.from("profiles").update({ onboarded: true }).eq("id", user.id)).error,
      null,
    );
    voiceWorker = spawn(
      process.execPath,
      ["--env-file-if-exists=agent/.env.local", "agent/dist/main.js", "start"],
      {
        env: {
          ...process.env,
          APP_URL: origin,
          VOICE_AI_PROVIDER: "gemini",
          LIVEKIT_AGENT_NAME: voiceAgentName,
        },
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    for (const output of [voiceWorker.stdout, voiceWorker.stderr])
      output.on("data", (chunk) => {
        const text = chunk.toString();
        for (const message of text.matchAll(/"msg"\s*:\s*"([^"\r\n]*)"/g))
          workerDiagnostics.push(message[1]);
        for (const phase of text.match(/Voice startup:[^\r\n]*/g) ?? []) console.log(phase);
        if (/error|failed|exception|unsupported|not.found|Voice startup/i.test(text))
          workerDiagnostics.push(
            text.replace(/(key|token|secret)[=:]\s*[^\s,]+/gi, "$1=[redacted]"),
          );
      });
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(Error("Isolated voice worker registration timed out")),
        30000,
      );
      voiceWorker.on("exit", () => {
        clearTimeout(timeout);
        reject(Error("Isolated voice worker exited"));
      });
      for (const output of [voiceWorker.stdout, voiceWorker.stderr])
        output.on("data", (chunk) => {
          if (/registered worker/i.test(chunk.toString())) {
            clearTimeout(timeout);
            resolve();
          }
        });
    });
    console.log("Isolated Gemini Live worker registered.");
  }
  assert.equal((await rows("user_preferences", user.id, "user_id")).length, 1);
  // Confirm only this isolated test account; real email delivery is tested separately.
  assert.equal(
    (await admin.auth.admin.updateUserById(user.id, { email_confirm: true })).error,
    null,
  );
  await json("/api/auth/signin", "POST", { email, password });
  assert.equal((await json("/api/credits")).available, 20);
  await json("/api/settings", "PATCH", { liveCaptions: false, theme: "dark" });
  const prefs = (await json("/api/settings")).preferences;
  assert.deepEqual(prefs, { liveCaptions: false, theme: "dark" });
  if (process.argv.includes("--expect-ai-unavailable")) {
    const failed = await request("/api/interviews", "POST", {
      role: "Backend Developer",
      level: "Junior",
      focus: "Mixed",
      questionCount: 3,
      techStack: [],
      source: "form",
    });
    assert.equal(failed.status, 503);
    const balance = await json("/api/credits");
    assert.equal(balance.available, 20);
    assert.ok(balance.history.some((entry) => entry.state === "released"));
    assert.equal((await rows("interviews", user.id)).length, 0);
    console.log(
      "HOSTED OUTAGE PASS: HTTP 503, no false-success interview record, full 20-credit balance and released ledger hold.",
    );
    throw "verified-provider-outage";
  }
  const interview = await json("/api/interviews", "POST", {
    role: "Backend Developer",
    level: "Junior",
    focus: "Mixed",
    questionCount: 3,
    techStack: ["PostgreSQL"],
    source: "form",
  });
  assert.equal((await rows("interviews", user.id)).length, 1);
  const details = await json(`/api/interviews/${interview.id}`);
  assert.equal(details.questions.length, 3);
  const attemptId = randomUUID();
  const worker = randomUUID();
  // Isolated worker fixture: exercises the real checkpoint, completion and grading APIs.
  assert.equal(
    (
      await admin.rpc("reserve_ai_credit", {
        p_owner: user.id,
        p_id: attemptId,
        p_operation: "voice",
        p_cost: 6,
      })
    ).data,
    true,
  );
  assert.equal(
    (
      await admin.from("attempts").insert({
        id: attemptId,
        owner_id: user.id,
        interview_id: interview.id,
        mode: "practice",
        questions: details.questions,
      })
    ).error,
    null,
  );
  async function workerCall(body) {
    const r = await fetch(`${origin}/api/internal/voice/${attemptId}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.AGENT_CALLBACK_SECRET}`,
        "x-worker-id": worker,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    assert.ok(r.ok, `Worker ${body.action}: ${r.status} ${await r.text()}`);
  }
  await workerCall({ action: "open", provider: "openai", model: "gpt-realtime" });
  await json(`/api/attempts/${attemptId}`, "PATCH", {
    scratchpad: "Hosted scratchpad persistence test",
  });
  assert.equal(
    (await json(`/api/attempts/${attemptId}`)).scratchpad,
    "Hosted scratchpad persistence test",
  );
  await workerCall({
    action: "end",
    turns: [
      { role: "assistant", content: details.questions[0] },
      {
        role: "user",
        content:
          "I use EXPLAIN ANALYZE to inspect sequential scans and cardinality estimates. I reproduce the slow query with realistic data, add a selective index, compare timing and write overhead, and retain a regression test. I verify authorization and transaction boundaries before deploying.",
      },
    ],
  });
  const results = await Promise.all(
    Array.from({ length: 3 }, () =>
      json(`/api/interviews/${interview.id}/complete`, "POST", { attemptId }),
    ),
  );
  assert.ok(results.some((r) => r.status === "completed"));
  assert.equal((await rows("feedback", attemptId, "attempt_id")).length, 1);
  assert.equal((await json(`/api/interviews/${interview.id}/feedback`)).skills.length, 5);
  assert.equal((await json("/api/credits")).available, 14);
  const pdf = await request(`/api/interviews/${interview.id}/feedback/export`);
  assert.equal(pdf.status, 200, "PDF export");
  assert.equal(pdf.headers.get("content-type"), "application/pdf");
  assert.equal(
    Buffer.from(await pdf.arrayBuffer())
      .subarray(0, 5)
      .toString(),
    "%PDF-",
  );
  const billing = await json("/api/billing/balance");
  assert.deepEqual([billing.credits, billing.plan], [14, "free"]);
  const nextPassword = randomUUID() + "!a2";
  assert.equal(
    (
      await request("/api/settings/password", "PATCH", {
        currentPassword: "incorrect",
        newPassword: nextPassword,
      })
    ).status,
    400,
  );
  await json("/api/settings/password", "PATCH", {
    currentPassword: password,
    newPassword: nextPassword,
  });
  await json("/api/auth/signout", "POST");
  cookies.clear();
  assert.equal((await request("/api/auth/signin", "POST", { email, password })).status, 401);
  password = nextPassword;
  await json("/api/auth/signin", "POST", { email, password });
  assert.equal(
    (await json(`/api/attempts/${attemptId}`)).scratchpad,
    "Hosted scratchpad persistence test",
  );
  assert.equal((await json("/api/settings")).preferences.theme, "dark");
  assert.equal((await rows("profiles", user.id, "id")).length, 1);
  if (process.argv.includes("--voice")) {
    const { chromium } = await import("playwright-core");
    const chrome = await chromium.launch({
      channel: "chrome",
      headless: true,
      args: [
        "--use-fake-device-for-media-stream",
        "--use-fake-ui-for-media-stream",
        `--use-file-for-fake-audio-capture=${voiceFixture}`,
      ],
    });
    try {
      const page = await chrome.newPage();
      await page.context().grantPermissions(["microphone"]);
      await page.goto(origin + "/sign-in");
      await page.getByLabel("Email").fill(email);
      await page.getByLabel("Password", { exact: true }).fill(password);
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await page.waitForURL("**/dashboard");
      await page.goto(`${origin}/interview/${interview.id}`);
      await page.getByRole("button", { name: "Join interview", exact: true }).click();
      let liveAttempt;
      for (let i = 0; i < 35; i++) {
        // Chrome loops fake microphone WAVs; provide a real end-of-speech boundary.
        if (i === 10)
          await page.getByRole("button", { name: "Mute microphone", exact: true }).click();
        const attempts = await rows("attempts", user.id);
        liveAttempt = attempts.find((a) => a.id !== attemptId && a.mode === "practice");
        if (
          liveAttempt?.transcript.some((t) => t.role === "user") &&
          liveAttempt.transcript.some((t) => t.role === "assistant")
        )
          break;
        await delay(1000);
      }
      if (!liveAttempt?.transcript.some((t) => t.role === "user"))
        console.log(
          "VOICE DIAGNOSTICS",
          JSON.stringify({
            attemptCreated: !!liveAttempt,
            workerAssigned: !!liveAttempt?.worker_id,
            ended: !!liveAttempt?.ended_at,
            roles: liveAttempt?.transcript.map((t) => t.role),
            errors: workerDiagnostics.slice(-20),
          }),
        );
      assert.ok(
        liveAttempt?.transcript.some((t) => t.role === "user"),
        "Synthetic microphone reached Gemini Live and persisted a candidate turn",
      );
      assert.ok(liveAttempt.transcript.some((t) => t.role === "assistant"));
      await page.getByRole("tab", { name: "Scratchpad", exact: true }).click();
      await page
        .getByRole("textbox", { name: "Scratchpad", exact: true })
        .fill("Live browser notes persisted");
      await page.getByRole("button", { name: "Save notes", exact: true }).click();
      await page.getByText("Saved to your account.", { exact: true }).waitFor();
      await page.getByRole("button", { name: "End interview", exact: true }).click();
      await page
        .getByRole("alertdialog")
        .getByRole("button", { name: "End interview", exact: true })
        .click();
      await page.waitForURL(`**/interview/${interview.id}/feedback`, {
        timeout: 95000,
      });
      assert.equal((await rows("feedback", liveAttempt.id, "attempt_id")).length, 1);
      assert.equal(
        (await json(`/api/attempts/${liveAttempt.id}`)).scratchpad,
        "Live browser notes persisted",
      );
      assert.equal((await json("/api/credits")).available, 8);
      console.log(
        "LIVE VOICE PASS with a LiveKit room, isolated Gemini Live worker, synthetic microphone, saved scratchpad, grading, feedback and six additional credits consumed.",
      );
    } finally {
      await chrome.close();
    }
  }
  const otherEmail = "examify-audit-" + randomUUID() + "@example.com";
  const other = await admin.auth.admin.createUser({
    email: otherEmail,
    password,
    email_confirm: true,
  });
  assert.equal(other.error, null);
  createdUsers.push(other.data.user.id);
  assert.equal(
    (await browser.auth.signInWithPassword({ email: otherEmail, password })).error,
    null,
  );
  assert.deepEqual((await browser.from("attempts").select("id").eq("id", attemptId)).data, []);
  assert.deepEqual((await browser.from("profiles").select("id").eq("id", user.id)).data, []);
  assert.ok(
    (
      await browser.rpc("settle_ai_credit", {
        p_id: attemptId,
        p_consume: false,
      })
    ).error,
  );
  const reserve = await Promise.all(
    Array.from({ length: 21 }, () =>
      admin.rpc("reserve_ai_credit", {
        p_owner: other.data.user.id,
        p_id: randomUUID(),
        p_operation: "voice",
        p_cost: 1,
      }),
    ),
  );
  assert.equal(reserve.filter((r) => r.data === true).length, 20);
  for (const r of reserve) assert.equal(r.error, null);
  await json("/api/auth/signin", "POST", { email: otherEmail, password });
  // Question generation is free. Test exhaustion on a paid operation before provider dispatch.
  const exhausted = await admin.rpc("reserve_ai_credit", {
    p_owner: other.data.user.id,
    p_id: randomUUID(),
    p_operation: "voice",
    p_cost: 6,
  });
  assert.equal(exhausted.error, null);
  assert.equal(exhausted.data, false);
  assert.equal((await json("/api/credits")).available, 0);
  assert.equal((await rows("interviews", other.data.user.id)).length, 0);
  // Another signed-in user cannot read the first user's attempt, report or PDF through the app.
  for (const path of [
    `/api/attempts/${attemptId}`,
    `/api/interviews/${interview.id}/feedback`,
    `/api/interviews/${interview.id}/feedback/export`,
  ]) {
    const status = (await request(path)).status;
    assert.ok([403, 404].includes(status), `${path} is private: ${status}`);
  }
  // Razorpay: test mode only. Creates an order (no charge) and checks forged proofs are refused.
  const rzpKey = process.env.RAZORPAY_KEY_ID ?? "";
  assert.ok(!rzpKey.startsWith("rzp_live_"), "Refusing to run billing checks with live keys");
  if (rzpKey.startsWith("rzp_test_")) {
    const order = await json("/api/billing/checkout", "POST", {
      kind: "pack",
      productId: "try",
      currency: "INR",
    });
    assert.match(order.orderId, /^order_/);
    const forged = await request("/api/billing/verify", "POST", {
      razorpay_payment_id: "pay_forged",
      razorpay_order_id: order.orderId,
      razorpay_signature: "0".repeat(64),
    });
    assert.equal(forged.status, 400, "a forged payment signature is refused");
    const hook = await fetch(origin + "/api/billing/webhook", {
      method: "POST",
      headers: { "x-razorpay-signature": "forged" },
      body: JSON.stringify({ event: "payment.captured", payload: {} }),
    });
    assert.equal(hook.status, 400, "an unsigned webhook is refused");
    assert.equal((await json("/api/credits")).available, 0, "no credits without a payment");
    console.log("RAZORPAY TEST-MODE PASS: order created, forged verify and webhook refused.");
  } else {
    console.log("RAZORPAY BLOCKED: RAZORPAY_KEY_ID (rzp_test_...) is not configured.");
  }
  // Self-service account deletion for the second test account, through the app.
  assert.equal(
    (await request("/api/settings/account", "DELETE", { confirmEmail: otherEmail })).status,
    204,
  );
  assert.equal((await rows("profiles", other.data.user.id, "id")).length, 0);
  createdUsers.splice(createdUsers.indexOf(other.data.user.id), 1);
  cookies.clear();
  assert.equal((await request("/api/billing/balance")).status, 401);
  if (process.argv.includes("--browser")) {
    assert.equal(
      (await admin.from("profiles").update({ onboarded: true }).eq("id", user.id)).error,
      null,
    );
    const { chromium } = await import("playwright-core");
    const chrome = await chromium.launch({ channel: "chrome", headless: true });
    try {
      const page = await chrome.newPage();
      await page.goto(origin + "/sign-in");
      await page.getByLabel("Email").fill(email);
      await page.getByLabel("Password", { exact: true }).fill(password);
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await page.waitForURL("**/dashboard");
      await page.goto(`${origin}/interview/${interview.id}/feedback`);
      await page
        .getByText("A clear answer with room for more detail.", { exact: true })
        .first()
        .waitFor();
      await page.reload();
      await page
        .getByText("A clear answer with room for more detail.", { exact: true })
        .first()
        .waitFor();
      await page.goto(origin + "/settings?tab=preferences");
      await page.getByRole("tab", { name: "Preferences", exact: true }).click();
      await page.getByRole("heading", { name: "During interviews" }).waitFor();
      await page
        .getByRole("switch", { name: /Live captions/ })
        .and(page.locator('[aria-checked="false"]'))
        .waitFor();
      assert.equal(
        await page.getByRole("switch", { name: /Live captions/ }).getAttribute("aria-checked"),
        "false",
      );
      const themeSaved = page.waitForResponse(
        (response) =>
          response.url() === origin + "/api/settings" && response.request().method() === "PATCH",
      );
      void themeSaved.catch(() => {});
      await page
        .getByRole("heading", { name: "Appearance", exact: true })
        .locator("..")
        .getByRole("radio", { name: "Light", exact: true })
        .click();
      assert.ok((await themeSaved).ok());
      const captionsSaved = page.waitForResponse(
        (response) =>
          response.url() === origin + "/api/settings" && response.request().method() === "PATCH",
      );
      void captionsSaved.catch(() => {});
      await page.getByRole("switch", { name: /Live captions/ }).click();
      assert.ok((await captionsSaved).ok());
      await page.reload();
      await page
        .getByRole("heading", { name: "Appearance", exact: true })
        .locator("..")
        .getByRole("radio", { name: "Light", exact: true })
        .and(page.locator('[aria-checked="true"]'))
        .waitFor();
      await page
        .getByRole("switch", { name: /Live captions/ })
        .and(page.locator('[aria-checked="true"]'))
        .waitFor();
      const stored = await rows("user_preferences", user.id, "user_id");
      assert.equal(stored[0].theme, "light");
      assert.equal(stored[0].live_captions, true);
      await page.getByRole("tab", { name: "Security", exact: true }).click();
      await page.getByRole("button", { name: "Sign out", exact: true }).click();
      await page.waitForURL(origin + "/");
      await page.goto(origin + "/settings");
      await page.waitForURL("**/sign-in");
      console.log(
        "CHROMIUM PASS: independent browser login, saved report after refresh, persisted captions, logout and protected settings.",
      );
    } finally {
      await chrome.close();
    }
  }
  console.log(
    "HOSTED PASS: profile trigger, 20 credits, questions and grading (" +
      (fixture ? "loopback AI fixture" : "configured real providers") +
      "), worker checkpoint/end, one feedback across concurrent completion, scratchpad/preferences after relogin, RLS, service-only RPC, 20/21 concurrent reservations. Application registration HTTP: " +
      signup.status,
  );
} catch (error) {
  if (error !== "verified-provider-outage") throw error;
} finally {
  if (voiceWorker && voiceWorker.exitCode === null) {
    try {
      execFileSync("taskkill", ["/PID", String(voiceWorker.pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
    } catch {}
  }
  for (const id of createdUsers) {
    const result = await admin.auth.admin.deleteUser(id);
    assert.equal(result.error, null, "Temporary account cleanup");
    assert.equal((await rows("profiles", id, "id")).length, 0);
  }
  server.kill();
  if (fixture) fixture.server.close();
  console.log("Removed only isolated hosted test accounts and their cascading records.");
}
