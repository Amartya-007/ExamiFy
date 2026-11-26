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
      body: `<!doctype html><html lang="en"><title>ExamiFy voice check</title>
    <main><h1>Voice integration check</h1>
    <form id="login"><label>Email <input name="email" type="email" required></label>
    <label>Password <input name="password" type="password" required></label>
    <button>Sign in</button></form>
    <p><button id="create" disabled>Create five questions</button> <button id="setup" disabled>Set up by voice</button></p>
    <label>Interview ID <input id="interview"></label> <button id="practice" disabled>Practice</button>
    <button id="mute" disabled>Mute</button> <button id="end" disabled>End call</button>
    <button id="play" disabled>Enable playback</button>
    <button id="report" disabled>Check result / retry scoring</button>
    <pre id="status" role="status">Sign in with a confirmed test account.</pre><div id="audio"></div></main></html>`,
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
      if (!response.ok)
        throw new Error(data.error?.message || "Request failed.");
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
            audioBlocked: () =>
              status("Click Enable playback to hear the interviewer."),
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
      if (!attempt.ended_at)
        await api("/api/attempts/" + last + "?recover=1", {});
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
    if (
      !(await page
        .getByRole("button", { name: "Practice", exact: true })
        .isDisabled())
    )
      throw Error("Fixture should require sign-in.");
    console.log(
      "Voice fixture loaded and browser adapter bundled. No provider calls made.",
    );
  } else {
    console.log(
      "Complete the test in the browser. Close the tab when finished.",
    );
    await page.waitForEvent("close", { timeout: 0 });
  }
} finally {
  await browser.close();
}
