import { HttpError } from "@/lib/http";

// A supported Razorpay event contains payment, subscription or refund metadata.
export const MAX_WEBHOOK_BYTES = 256 * 1024;

export async function readWebhookBody(req: Request): Promise<Buffer> {
  const length = req.headers.get("content-length");
  if (length !== null && /^\d+$/.test(length) && Number(length) > MAX_WEBHOOK_BYTES)
    throw new HttpError(413, "Webhook payload is too large.");
  if (!req.body) return Buffer.alloc(0);

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_WEBHOOK_BYTES) {
        void reader.cancel().catch(() => {});
        throw new HttpError(413, "Webhook payload is too large.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}
