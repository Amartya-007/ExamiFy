import { privilegedDb } from "@/lib/db";
import { authenticated, endpoint, HttpError } from "@/lib/http";
import {
  decryptAttemptScratchpad,
  decryptAttemptTranscript,
  decryptFeedbackReport,
} from "@/lib/security/encrypted-fields";

// Only these columns can leave the server. Billing tables have no browser grants.
const collections = [
  {
    table: "profiles",
    owner: "id",
    fields: "id,name,photo_url,target_role,level,techstack,onboarded",
  },
  { table: "user_preferences", owner: "user_id", fields: "user_id,live_captions,theme" },
  {
    table: "interviews",
    owner: "owner_id",
    fields: "id,owner_id,role,level,type,techstack,questions,finalized,source,created_at",
  },
  {
    table: "attempts",
    owner: "owner_id",
    fields: "id,owner_id,mode,interview_id,questions,transcript,scratchpad,created_at,ended_at",
    selectFields:
      "id,owner_id,mode,interview_id,questions,transcript,transcript_enc,scratchpad,scratchpad_enc,created_at,ended_at",
    extra: ",feedback(report,report_enc,created_at)",
  },
  {
    table: "payments",
    owner: "owner_id",
    fields:
      "id,owner_id,kind,product_id,amount,currency,credits,status,refunded_amount,receipt_no,created_at",
    extra: ",refunds:payment_refunds(id,amount,status,created_at)",
  },
  {
    table: "subscriptions",
    owner: "owner_id",
    fields: "id,owner_id,product_id,currency,status,cancel_scheduled,current_end,created_at",
  },
] as const;

function project(row: Record<string, unknown>, fields: string) {
  return Object.fromEntries(fields.split(",").map((key) => [key, row[key]]));
}

export function GET(req: Request) {
  return endpoint(req, async () => {
    const site = req.headers.get("sec-fetch-site");
    if (site !== null && site !== "same-origin" && site !== "none")
      throw new HttpError(403, "Open your export in Settings.");
    const { db, user } = await authenticated();
    const billing = privilegedDb();
    async function* generate() {
      yield (
        '{"account":' +
        JSON.stringify({ id: user.id, email: user.email, created_at: user.created_at })
      );
      for (const item of collections) {
        const { table, owner, fields } = item;
        const client = table === "payments" || table === "subscriptions" ? billing : db;
        const key = table === "user_preferences" ? "user_id" : "id";
        yield ',"' + table + '":[';
        let after: string | undefined;
        let first = true;
        do {
          const selectCols = "selectFields" in item ? item.selectFields : fields;
          const query = client
            .from(table)
            .select(selectCols + ("extra" in item ? item.extra : ""))
            .eq(owner, user.id)
            .order(key, { ascending: true })
            .limit(20);
          if (after) query.gt(key, after);
          const { data, error } = await query;
          if (error || !data) throw new Error("Export unavailable.");
          for (const row of data as unknown as Record<string, unknown>[]) {
            const id = row[key];
            if (row[owner] !== user.id || typeof id !== "string" || id === after)
              throw new Error("Invalid export record.");
            const record = project(row, fields);
            if (table === "attempts") {
              record.transcript = decryptAttemptTranscript(
                id,
                user.id,
                row.transcript_enc,
                row.transcript,
              );
              record.scratchpad = decryptAttemptScratchpad(
                id,
                user.id,
                row.scratchpad_enc,
                row.scratchpad,
              );
              const feedback = Array.isArray(row.feedback) ? row.feedback[0] : row.feedback;
              if (feedback) {
                const decryptedReport = decryptFeedbackReport(
                  id,
                  user.id,
                  feedback.report_enc,
                  feedback.report,
                );
                record.feedback = decryptedReport
                  ? { report: decryptedReport, created_at: feedback.created_at }
                  : null;
              } else {
                record.feedback = null;
              }
            }
            if (table === "payments") {
              record.refunds = Array.isArray(row.refunds)
                ? row.refunds.map((refund) => project(refund, "id,amount,status,created_at"))
                : [];
            }
            yield (first ? "" : ",") + JSON.stringify(record);
            first = false;
            after = id;
          }
          if (data.length < 20) break;
        } while (!req.signal.aborted);
        yield "]";
      }
      yield "}";
    }
    const rows = generate();
    const encoder = new TextEncoder();
    return new Response(
      new ReadableStream({
        async pull(controller) {
          const item = await rows.next();
          if (item.done) controller.close();
          else controller.enqueue(encoder.encode(item.value));
        },
        async cancel() {
          await rows.return(undefined);
        },
      }),
      {
        headers: {
          "Cache-Control": "private, no-store",
          "Content-Type": "application/json; charset=utf-8",
          "Content-Disposition": 'attachment; filename="examify-data.json"',
          "X-Content-Type-Options": "nosniff",
          "Cross-Origin-Resource-Policy": "same-origin",
        },
      },
    );
  });
}
