import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { MAX_WEBHOOK_BYTES } from "../lib/billing/webhook-body";
import { POST } from "../app/api/billing/webhook/route";
import { GET as reconcile } from "../app/api/billing/reconcile/route";
import { GET as health } from "../app/api/health/route";

const secret = "webhook-test-fixture";
const valid = JSON.stringify({ event: "payment.authorized", payload: {} });
const url = "http://app.test/api/billing/webhook";

process.env.RAZORPAY_WEBHOOK_SECRET = secret;
process.env.NEXT_PUBLIC_SUPABASE_URL = "http://db.test";
process.env.SUPABASE_SECRET_KEY = "service-test-fixture";

function send(
  data: string,
  options: { signature?: string; length?: number; stream?: boolean } = {},
) {
  const signature = createHmac("sha256", secret).update(data).digest("hex");
  const headers = new Headers({ "x-razorpay-signature": options.signature ?? signature });
  if (options.signature === "") headers.delete("x-razorpay-signature");
  if (options.length !== undefined) headers.set("content-length", String(options.length));
  if (!options.stream) return POST(new Request(url, { method: "POST", body: data, headers }));

  const bytes = Buffer.from(data);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes.subarray(0, MAX_WEBHOOK_BYTES));
      controller.enqueue(bytes.subarray(MAX_WEBHOOK_BYTES));
      controller.close();
    },
  });
  const init = { method: "POST", headers, body: stream, duplex: "half" } as const;
  return POST(new Request(url, init));
}

test("webhook verifies the exact bytes of signed UTF-8 JSON and accepts a supported envelope", async () => {
  const raw = ' { "event": "payment.authorized", "payload": { "label": "₹" } }\n';
  assert.equal((await send(raw)).status, 200);
});

test("webhook rejects missing signatures and invalid signatures before processing", async () => {
  assert.equal((await send(valid, { signature: "" })).status, 400);
  assert.equal((await send(valid, { signature: "0".repeat(64) })).status, 400);
});

test("a valid signature does not bypass webhook JSON and event validation", async () => {
  assert.equal((await send("{")).status, 400);
  assert.equal(
    (await send(JSON.stringify({ event: "payment.captured", payload: {} }))).status,
    400,
  );
});

test("webhook accepts an exact-size payload and rejects larger declared or streamed bodies", async () => {
  const atLimit = valid.padEnd(MAX_WEBHOOK_BYTES);
  assert.equal((await send(atLimit)).status, 200);
  assert.equal((await send(atLimit + " ", { length: MAX_WEBHOOK_BYTES + 1 })).status, 413);
  assert.equal((await send(atLimit + " ", { stream: true })).status, 413);
  assert.equal((await send(atLimit + " ", { stream: true, length: 1 })).status, 413);
});

test("reconciliation requires a configured matching credential and health reveals only status", async () => {
  const reconcileUrl = "http://app.test/api/billing/reconcile";
  const previous = process.env.CRON_SECRET;
  try {
    delete process.env.CRON_SECRET;
    assert.equal((await reconcile(new Request(reconcileUrl))).status, 401);
    process.env.CRON_SECRET = "local-cron-test-fixture";
    assert.equal((await reconcile(new Request(reconcileUrl))).status, 401);
    for (const value of ["unknown", "local-cron-test-fixturE"]) {
      const req = new Request(reconcileUrl, { headers: { authorization: "Bearer " + value } });
      assert.equal((await reconcile(req)).status, 401);
    }
    assert.deepEqual(await health().json(), { service: "ExamiFy", status: "ready", api: "/api" });
  } finally {
    if (previous === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = previous;
  }
});
