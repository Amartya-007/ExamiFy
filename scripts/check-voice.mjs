import { build } from "esbuild";
import { chromium } from "playwright-core";

// Browser fixture for testing the production adapter while the product UI is in design.
const origin = new URL(process.env.APP_URL || "http://localhost:3000");
if (!["localhost", "127.0.0.1"].includes(origin.hostname))
  throw new Error("Run this check against a local web app.");
const result = await build({
  entryPoints: ["lib/voice-client.ts"],
  bundle: true,
  platform: "browser",
  format: "iife",
  globalName: "ExamifyVoice",
  write: false,
});
const headless = process.argv.includes("--load-only");
const browser = await chromium.launch({
  channel: process.env.BROWSER_CHANNEL || "chrome",
  headless,
});
try {
  const page = await browser.newPage();
  await page.goto(origin.href);
  // Serve only this test tab from memory. API calls below reach the running Next.js server.
  const fixture = new URL("/__manual_voice_check", origin);
  await page.route(fixture.href, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>ExamiFy — Voice Integration Check</title>
<style>
  :root {
    color-scheme: dark;
    --bg: #0c101d;
    --surface: #12182b;
    --card: #161d33;
    --border: rgba(165, 180, 252, 0.14);
    --input-border: rgba(165, 180, 252, 0.22);
    --fg: #f1f5ff;
    --muted: #9aa7c7;
    --brand: #6384ff;
    --magic: linear-gradient(135deg, #38bdf8 0%, #6366f1 52%, #8b5cf6 100%);
    --destructive: #e5484d;
    --success: #30d188;
    --ring: rgba(99, 132, 255, 0.45);
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    font-family: "Instrument Sans", ui-sans-serif, system-ui, -apple-system, sans-serif;
    background:
      radial-gradient(900px 420px at 15% -10%, rgba(56, 189, 248, 0.14), transparent 60%),
      radial-gradient(800px 420px at 88% -8%, rgba(139, 92, 246, 0.16), transparent 60%),
      var(--bg);
    color: var(--fg);
    padding: 32px 20px 48px;
  }
  main {
    max-width: 820px;
    margin: 0 auto;
    display: grid;
    gap: 20px;
  }
  .header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
  }
  .brand-row {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .logo {
    width: 36px;
    height: 36px;
    border-radius: 10px;
    background: var(--magic);
    display: grid;
    place-items: center;
    font-weight: 700;
    color: #fff;
    font-size: 16px;
    box-shadow: 0 8px 24px -8px rgba(99, 102, 241, 0.7);
  }
  h1 {
    margin: 0;
    font-size: 22px;
    font-weight: 700;
    letter-spacing: -0.02em;
  }
  .subtitle {
    margin: 2px 0 0;
    font-size: 13px;
    color: var(--muted);
  }
  .card {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 16px;
    padding: 20px;
    box-shadow: 0 18px 40px -24px rgba(0, 0, 0, 0.7);
  }
  .card-title {
    margin: 0 0 14px;
    font-size: 13px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
  }
  form#login {
    display: grid;
    grid-template-columns: 1fr 1fr auto;
    gap: 12px;
    align-items: end;
  }
  @media (max-width: 680px) {
    form#login { grid-template-columns: 1fr; }
  }
  label {
    display: grid;
    gap: 6px;
    font-size: 13px;
    font-weight: 500;
    color: var(--muted);
  }
  input {
    height: 42px;
    width: 100%;
    border-radius: 10px;
    border: 1px solid var(--input-border);
    background: var(--surface);
    color: var(--fg);
    padding: 0 13px;
    font-size: 14px;
    outline: none;
    transition: border-color 0.15s, box-shadow 0.15s;
  }
  input:focus {
    border-color: var(--brand);
    box-shadow: 0 0 0 3px var(--ring);
  }
  button {
    height: 42px;
    padding: 0 16px;
    border-radius: 10px;
    border: 1px solid var(--border);
    background: #232c49;
    color: var(--fg);
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
    transition: transform 0.08s, filter 0.15s, background-color 0.15s, opacity 0.15s;
    white-space: nowrap;
  }
  button:hover:not(:disabled) {
    filter: brightness(1.1);
  }
  button:active:not(:disabled) {
    transform: translateY(1px);
  }
  button:disabled {
    opacity: 0.42;
    cursor: not-allowed;
  }
  button.primary {
    background: var(--magic);
    border-color: transparent;
    color: #fff;
    box-shadow: 0 8px 22px -10px rgba(99, 102, 241, 0.8);
  }
  button.destructive {
    background: var(--destructive);
    border-color: transparent;
    color: #fff;
  }
  button.outline {
    background: transparent;
    border-color: var(--input-border);
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    align-items: end;
  }
  .grow { flex: 1 1 260px; }
  .divider {
    height: 1px;
    background: var(--border);
    margin: 16px 0;
  }
  pre#status {
    margin: 0;
    padding: 16px;
    border-radius: 12px;
    border: 1px solid var(--border);
    background: var(--surface);
    color: #d8e2ff;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 13px;
    line-height: 1.55;
    white-space: pre-wrap;
    word-break: break-word;
    max-height: 360px;
    overflow: auto;
  }
</style>
</head>
<body>
  <main>
    <div class="header">
      <div class="brand-row">
        <div class="logo">E</div>
        <div>
          <h1>Voice integration check</h1>
          <p class="subtitle">ExamiFy LiveKit room, setup, practice, and encrypted transcript verification</p>
        </div>
      </div>
    </div>

    <section class="card">
      <h2 class="card-title">1. Authenticate</h2>
      <form id="login">
        <label>Email <input name="email" type="email" placeholder="candidate@example.com" required /></label>
        <label>Password <input name="password" type="password" placeholder="••••••••" required /></label>
        <button type="submit" class="primary">Sign in</button>
      </form>
    </section>

    <section class="card">
      <h2 class="card-title">2. Prepare Interview</h2>
      <div class="row">
        <button id="create" class="outline" disabled>Create five questions</button>
        <button id="setup" class="outline" disabled>Set up by voice</button>
      </div>
      <div class="divider"></div>
      <div class="row">
        <label class="grow">Interview ID <input id="interview" placeholder="UUID created above or pasted here" /></label>
        <button id="practice" class="primary" disabled>Practice</button>
      </div>
    </section>

    <section class="card">
      <h2 class="card-title">3. Live Call Controls &amp; Scoring</h2>
      <div class="row">
        <button id="mute" class="outline" disabled>Mute</button>
        <button id="end" class="destructive" disabled>End call</button>
        <button id="play" class="outline" disabled>Enable playback</button>
        <button id="report" disabled>Check result / retry scoring</button>
      </div>
    </section>

    <section class="card">
      <h2 class="card-title">Live Status &amp; Transcript / Report Output</h2>
      <pre id="status" role="status">Sign in with a confirmed test account.</pre>
      <div id="audio"></div>
    </section>
  </main>
</body>
</html>`,
    }),
  );
  await page.goto(fixture.href);
  await page.addScriptTag({ content: result.outputFiles[0].text });
  await page.evaluate(() => {
    const el = (id) => document.getElementById(id);
    const status = (text) => {
      el("status").textContent = text;
    };
    async function api(path, body) {
      const response = await fetch(
        path,
        body === undefined
          ? {}
          : {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.error?.message || "Request failed.");
      return data;
    }
    const safe = (fn) => async (e) => {
      e.preventDefault();
      try {
        await fn(e);
      } catch (error) {
        status(error.message);
      }
    };
    let active,
      last,
      muted = false;
    const controls = (ids, enabled) =>
      ids.forEach((id) => {
        el(id).disabled = !enabled;
      });
    el("login").onsubmit = safe(async (e) => {
      await api("/api/auth/signin", Object.fromEntries(new FormData(e.target)));
      e.target.reset();
      controls(["create", "setup", "practice"], true);
      status("Signed in.");
    });
    el("create").onclick = safe(async () => {
      const { id } = await api("/api/interviews", {
        role: "Frontend developer",
        level: "Junior",
        focus: "Mixed",
        techStack: ["TypeScript"],
        questionCount: 5,
        source: "form",
      });
      el("interview").value = id;
      status("Five questions saved.");
    });
    function disconnected() {
      controls(["end", "mute", "play"], false);
      controls(["practice", "create", "setup", "report"], true);
      active = undefined;
      status("Disconnected. Check the result after the worker finishes.");
    }
    async function join(mode) {
      controls(["practice", "setup", "create", "report"], false);
      try {
        active = await window.ExamifyVoice.joinVoice(
          { mode, interviewId: el("interview").value },
          el("audio"),
          {
            caption: (turn) => status(turn.role + " — " + turn.content),
            disconnected,
            audioBlocked: () => status("Click Enable playback to hear the interviewer."),
          },
        );
        last = active.id;
        muted = false;
        el("mute").textContent = "Mute";
        controls(["mute", "end", "play"], true);
        status("Connected. Speak into your microphone.");
      } catch (error) {
        disconnected();
        throw error;
      }
    }
    el("practice").onclick = safe(() => join("practice"));
    el("setup").onclick = safe(() => join("setup"));
    el("end").onclick = safe(() => active.end());
    el("mute").onclick = safe(async () => {
      await active.setMuted(!muted);
      muted = !muted;
      el("mute").textContent = muted ? "Unmute" : "Mute";
    });
    el("play").onclick = safe(() => active.enablePlayback());
    el("report").onclick = safe(async () => {
      const attempt = await api("/api/attempts/" + last);
      if (!attempt.ended_at) await api("/api/attempts/" + last + "?recover=1", {});
      if (attempt.mode === "setup") {
        if (attempt.interview_id) el("interview").value = attempt.interview_id;
        return status(
          attempt.interview_id
            ? "Voice setup saved. Click Practice."
            : "Setup ended before the requirements were saved.",
        );
      }
      const result = await api("/api/attempts/" + last, {});
      status(JSON.stringify(result, null, 2));
    });
  });
  if (headless) {
    if (!(await page.getByRole("button", { name: "Practice", exact: true }).isDisabled()))
      throw Error("Fixture should require sign-in.");
    console.log("Voice fixture loaded and browser adapter bundled. No provider calls made.");
  } else {
    console.log("Complete the test in the browser. Close the tab when finished.");
    await page.waitForEvent("close", { timeout: 0 });
  }
} finally {
  await browser.close();
}
