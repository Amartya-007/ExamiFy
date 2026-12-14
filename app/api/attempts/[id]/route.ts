import { readJson } from "@/lib/request-body";
import { z } from "zod";
import { authenticated, endpoint, HttpError } from "@/lib/http";
import { grade } from "@/lib/practice";
import { recoverAttempt } from "@/lib/recover";
import { privilegedDb } from "@/lib/db";
import {
  decryptAttemptScratchpad,
  decryptAttemptTranscript,
  decryptFeedbackReport,
  encryptAttemptScratchpad,
} from "@/lib/security/encrypted-fields";
type Context = { params: Promise<{ id: string }> };
// Loads a single attempt and verifies ownership.
async function attempt(ctx: Context) {
  const { db, user } = await authenticated();
  const id = z.uuid().parse((await ctx.params).id);
  const { data, error } = await db
    .from("attempts")
    .select(
      "id,mode,owner_id,created_at,last_activity_at,ended_at,interview_id,transcript,transcript_enc,scratchpad,scratchpad_enc,feedback(report,report_enc)",
    )
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new HttpError(404, "Attempt not found.");

  const rawFeedback = Array.isArray(data.feedback) ? data.feedback[0] : data.feedback;
  const decryptedReport = rawFeedback
    ? decryptFeedbackReport(data.id, user.id, rawFeedback.report_enc, rawFeedback.report)
    : null;

  return {
    id: data.id,
    mode: data.mode,
    owner_id: data.owner_id,
    created_at: data.created_at,
    last_activity_at: data.last_activity_at,
    ended_at: data.ended_at,
    interview_id: data.interview_id,
    transcript: decryptAttemptTranscript(data.id, user.id, data.transcript_enc, data.transcript),
    scratchpad: decryptAttemptScratchpad(data.id, user.id, data.scratchpad_enc, data.scratchpad),
    feedback: decryptedReport ? { report: decryptedReport } : null,
  };
}

export function PATCH(req: Request, ctx: Context) {
  return endpoint(req, async () => {
    const { user } = await authenticated();
    const id = z.uuid().parse((await ctx.params).id);
    const { scratchpad } = z
      .object({ scratchpad: z.string().max(10000) })
      .strict()
      .parse(await readJson(req));
    const scratchpadEnc = encryptAttemptScratchpad(id, user.id, scratchpad);
    const { data, error } = await privilegedDb()
      .from("attempts")
      .update({ scratchpad: "", scratchpad_enc: scratchpadEnc })
      .eq("id", id)
      .eq("owner_id", user.id)
      .select("id")
      .maybeSingle();
    if (error) throw error;
    if (!data) throw new HttpError(404, "Attempt not found.");
    return { scratchpad };
  });
}
// Retrieves an attempt by id.
export function GET(req: Request, ctx: Context) {
  return endpoint(req, () => attempt(ctx));
}
// Records a response or completion update for an attempt.
export function POST(req: Request, ctx: Context) {
  return endpoint(req, async () => {
    const row = await attempt(ctx);
    if (!row.ended_at && new URL(req.url).searchParams.get("recover") === "1")
      await recoverAttempt(row.id, row.owner_id, row.last_activity_at);
    return row.mode === "practice" ? grade(row.id,req.signal) : { interviewId: row.interview_id };
  });
}
