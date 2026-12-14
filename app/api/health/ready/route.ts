import { timingSafeEqual } from "node:crypto";
import { privilegedDb } from "@/lib/db";
import { endpoint, HttpError } from "@/lib/http";
import { cryptoReadiness } from "@/lib/security/crypto";

export function GET(req: Request) {
  return endpoint(req, async () => {
    const secret = process.env.READINESS_SECRET;
    const actual = Buffer.from(req.headers.get("authorization") ?? "");
    const expected = Buffer.from("Bearer " + secret);
    if (!secret?.trim() || actual.length !== expected.length || !timingSafeEqual(actual, expected))
      throw new HttpError(401, "Unauthorized.");
    const crypto = cryptoReadiness();
    if (!crypto.data.configured) throw new HttpError(503, "Service unavailable.");
    try {
      const { error } = await privilegedDb()
        .from("account_access")
        .select("owner_id")
        .limit(0)
        .abortSignal(AbortSignal.timeout(3000));
      if (!error) {
        return {
          status: "ready",
          crypto: {
            provider: crypto.data.provider,
            configured: crypto.data.configured,
            activeKid: crypto.data.activeKid,
            keyCount: crypto.data.keyCount,
          },
        };
      }
    } catch {
      /* The caller receives the same result for all dependency failures. */
    }
    throw new HttpError(503, "Service unavailable.");
  });
}
