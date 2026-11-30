import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { endpoint, HttpError } from "@/lib/http";
import { required } from "@/lib/env";
import { privilegedDb } from "@/lib/db";
import { specSchema, turnSchema } from "@/lib/interviews";
import { grade, saveInterview } from "@/lib/practice";

type Context = {
  params: Promise<{ id: string }>;
};

// Validate supported voice session commands.
const command = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("open"),
  }),
  z.object({
    action: z.literal("setup"),
    spec: specSchema,
  }),
  z.object({
    action: z.enum(["checkpoint", "end"]),
    turns: z.array(turnSchema).max(2048),
  }),
  z.object({
    action: z.literal("grade"),
  }),
]);

// Authenticate the agent and retrieve its voice session.
async function job(req: Request, ctx: Context) {
  const digest = (s: string) => createHash("sha256").update(s).digest();

  // Validate agent credentials using constant-time comparison.
  const authorization = req.headers.get("authorization") ?? "";
  const expectedAuthorization = `Bearer ${required("AGENT_CALLBACK_SECRET")}`;

  if (!timingSafeEqual(digest(authorization), digest(expectedAuthorization))) {
    throw new HttpError(401, "Invalid agent credential.");
  }

  const id = z.uuid().parse((await ctx.params).id);
  const db = privilegedDb();

  // Retrieve the voice session details.
  const { data, error } = await db
    .from("attempts")
    .select("id,mode,owner_id,worker_id,ended_at")
    .eq("id", id)
    .maybeSingle();

  if (error) {
    throw error;
  }

  if (!data) {
    throw new HttpError(404, "Session not found.");
  }

  return {
    db,
    session: data,
  };
}

// Handle internal voice processing requests.
export function POST(req: Request, ctx: Context) {
  return endpoint(req, async () => {
    const { db, session } = await job(req, ctx);
    const cmd = command.parse(await req.json());
    const worker = z.uuid().parse(req.headers.get("x-worker-id"));

    // Assign a worker to an active voice session.
    if (cmd.action === "open") {
      const { data, error } = await db
        .rpc("open_credited_voice_job", {
          p_attempt: session.id,
          p_worker: worker,
        })
        .maybeSingle();

      if (error) {
        throw error;
      }

      if (!data) {
        throw new HttpError(409, "Session finished.");
      }

      return data;
    }

    // Ensure the request comes from the assigned worker.
    if (worker !== session.worker_id) {
      throw new HttpError(409, "Session assigned to another worker.");
    }

    // Generate feedback for a completed practice session.
    if (cmd.action === "grade") {
      return grade(session.id);
    }

    // Prevent further processing of finished sessions.
    if (session.ended_at && cmd.action !== "end") {
      throw new HttpError(409, "Session finished.");
    }

    // Generate and associate an interview during setup.
    if (cmd.action === "setup") {
      if (session.mode !== "setup") {
        throw new HttpError(409, "Setup session required.");
      }

      return saveInterview(session.owner_id, cmd.spec, {
        attemptId: session.id,
        workerId: worker,
      });
    }

    const { data: saved, error } = await db.rpc("checkpoint_credited_voice", {
      p_attempt: session.id,
      p_worker: worker,
      p_turns: cmd.turns,
      p_end: cmd.action === "end",
    });
    if (error) throw error;
    if (!saved) throw new HttpError(409, "Session changed.");

    return { ok: true };
  });
}
