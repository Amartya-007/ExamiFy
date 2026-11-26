import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { endpoint, HttpError } from "@/lib/http";
import { required } from "@/lib/env";
import { privilegedDb } from "@/lib/db";
import { specSchema, turnSchema } from "@/lib/interviews";
import { grade, saveInterview } from "@/lib/practice";

type Context = { params: Promise<{ id: string }> };
const command = z.discriminatedUnion("action", [
  z.object({ action: z.literal("open") }),
  z.object({ action: z.literal("setup"), spec: specSchema }),
  z.object({
    action: z.enum(["checkpoint", "end"]),
    turns: z.array(turnSchema).max(2048),
  }),
  z.object({ action: z.literal("grade") }),
]);
// Processes a voice session command for a specific interview.
async function job(req: Request, ctx: Context) {
  const digest = (s: string) => createHash("sha256").update(s).digest();
  if (
    !timingSafeEqual(
      digest(req.headers.get("authorization") ?? ""),
      digest("Bearer " + required("AGENT_CALLBACK_SECRET")),
    )
  )
    throw new HttpError(401, "Invalid agent credential.");
  const id = z.uuid().parse((await ctx.params).id);
  const db = privilegedDb();
  const { data, error } = await db
    .from("attempts")
    .select("id,mode,owner_id,worker_id,ended_at")
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new HttpError(404, "Session not found.");
  return { db, session: data };
}
// Handles an internal voice processing request.
export function POST(req: Request, ctx: Context) {
  return endpoint(req, async () => {
    const { db, session } = await job(req, ctx);
    const cmd = command.parse(await req.json());
    const worker = z.uuid().parse(req.headers.get("x-worker-id"));
    if (cmd.action === "open") {
      const { data, error } = await db
        .rpc("open_voice_job", { p_attempt: session.id, p_worker: worker })
        .maybeSingle();
      if (error) throw error;
      if (!data) throw new HttpError(409, "Session finished.");
      return data;
    }
    if (worker !== session.worker_id)
      throw new HttpError(409, "Session assigned to another worker.");
    if (cmd.action === "grade") return grade(session.id);
    if (session.ended_at && cmd.action !== "end")
      throw new HttpError(409, "Session finished.");
    if (cmd.action === "setup") {
      if (session.mode !== "setup")
        throw new HttpError(409, "Setup session required.");
      const result = await saveInterview(
        session.owner_id,
        cmd.spec,
        session.id,
        "voice",
      );
      const { error } = await db
        .from("attempts")
        .update({ interview_id: result.id })
        .eq("id", session.id)
        .eq("worker_id", worker);
      if (error) throw error;
      return result;
    }
    const { error } = await db
      .from("attempts")
      .update({
        transcript: cmd.turns,
        last_activity_at: new Date().toISOString(),
        ...(cmd.action === "end" ? { ended_at: new Date().toISOString() } : {}),
      })
      .eq("id", session.id)
      .eq("worker_id", worker)
      .is("ended_at", null);
    if (error) throw error;
    return { ok: true };
  });
}
