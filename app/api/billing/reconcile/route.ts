import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { endpoint, HttpError } from "@/lib/http";
import { runReconciliation } from "@/lib/billing/reconcile-job";
export const maxDuration = 60;
// Daily job (vercel.json). Vercel sends `Authorization: Bearer $CRON_SECRET`. Only one run at a time;
// ?days=N (1-90, default 3) widens the window for a manual backfill.
export function GET(req: Request) {
  return endpoint(req, async () => {
    const secret = process.env.CRON_SECRET;
    const given = Buffer.from(req.headers.get("authorization") ?? "");
    const wanted = Buffer.from(`Bearer ${secret}`);
    if (!secret || given.length !== wanted.length || !timingSafeEqual(given, wanted))
      throw new HttpError(401, "Unauthorized.");
    const days = z.coerce
      .number()
      .int()
      .min(1)
      .max(90)
      .default(3)
      .parse(new URL(req.url).searchParams.get("days") ?? undefined);
    const result = await runReconciliation(days);
    if ("partial" in result && result.partial) {
      throw new HttpError(503, "Reconciliation did not finish within its time budget.");
    }
    return result;
  });
}
