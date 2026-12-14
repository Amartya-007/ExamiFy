import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { readdirSync, statSync } from "node:fs";
import assert from "node:assert/strict";

const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const { port } = probe.address();
await new Promise((resolve) => probe.close(resolve));
const origin = "http://127.0.0.1:" + port;
const started = performance.now();
const server = spawn(
  process.execPath,
  ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)],
  {
    env: {
      ...process.env,
      APP_URL: origin,
      NEXT_PUBLIC_SUPABASE_URL: origin,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "local-only",
      NEXT_TELEMETRY_DISABLED: "1",
    },
    windowsHide: true,
    stdio: "ignore",
  },
);
try {
  let ready = false;
  for (let i = 0; i < 150 && server.exitCode === null; i++) {
    try {
      const response = await fetch(origin + "/api/health", { signal: AbortSignal.timeout(2000) });
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {}
    await delay(100);
  }
  assert(ready, "Local production server did not start");
  const chunks = readdirSync(".next/static/chunks").filter((n) => n.endsWith(".js"));
  console.log({
    startupThroughHealthMs: Math.round(performance.now() - started),
    staticJsBytes: chunks.reduce((n, c) => n + statSync(".next/static/chunks/" + c).size, 0),
  });
  for (const [path, status] of [
    ["/api/health", 200],
    ["/api/profile", 401],
    ["/api/interviews", 401],
    ["/sign-in", 200],
  ]) {
    const times = [];
    let errors = 0;
    const start = performance.now();
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        for (let i = 0; i < 25; i++) {
          const t = performance.now();
          try {
            const response = await fetch(origin + path, {
              redirect: "manual",
              signal: AbortSignal.timeout(5000),
            });
            await response.arrayBuffer();
            if (response.status !== status) errors++;
          } catch {
            errors++;
          }
          times.push(performance.now() - t);
        }
      }),
    );
    times.sort((a, b) => a - b);
    console.log(
      JSON.stringify({
        path,
        requests: times.length,
        concurrency: 4,
        errors,
        rps: Math.round(100000 / (performance.now() - start)),
        p50: times[49].toFixed(1),
        p95: times[94].toFixed(1),
        p99: times[98].toFixed(1),
        driverRssMiB: Math.round(process.memoryUsage.rss() / 1048576),
      }),
    );
    if (errors) process.exitCode = 1;
  }
} finally {
  if (server.exitCode === null) {
    const closed = once(server, "close");
    server.kill();
    await closed;
  }
}
