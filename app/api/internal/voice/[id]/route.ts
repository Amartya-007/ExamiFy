import { releaseCredit } from "@/lib/credits";
import { readJson } from "@/lib/request-body";
import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { endpoint, HttpError } from "@/lib/http";
import { required } from "@/lib/env";
import { privilegedDb } from "@/lib/db";
import { specSchema, turnSchema } from "@/lib/interviews";
import { grade, saveInterview } from "@/lib/practice";
import { activeAiPolicy, modelName } from "@/lib/ai-policy";
import { admit, finishProvider, unavailable, usageSchema } from "@/lib/ai-spend";

type Context = {
  params: Promise<{ id: string }>;
};

// Validate supported voice session commands.
const command = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("open"),
    provider: z.enum(["openai", "gemini"]),
    model: modelName,
  }),
  z.object({
    action: z.literal("setup"),
    spec: specSchema,
  }),
  z.object({
    action: z.enum(["checkpoint", "end"]),
    turns: z.array(turnSchema).max(2048),
    usage: usageSchema.optional(),
    outcome: z.enum(["success", "failed", "cancelled", "timeout"]).optional(),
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
    const cmd = command.parse(await readJson(req, { kind: "voice" }));
    const worker = z.uuid().parse(req.headers.get("x-worker-id"));

    // Assign a worker to an active voice session.
    if (cmd.action === "open") {
      if (session.ended_at) throw new HttpError(409, "Session finished.");
      let fromAdmit = false;
      try {
        const policy = activeAiPolicy();
        const voice = policy.providers[cmd.provider]?.voice;
        if (!voice || voice.model !== cmd.model) throw unavailable();
        fromAdmit = true;
        const job = await admit(
          policy,
          { owner: session.owner_id, credit: session.id },
          worker,
          "voice",
          cmd.provider,
          cmd.model,
          voice.minute * 30,
        );
        fromAdmit = false;
        if (!job) throw unavailable();
        return {
          ...job,
          maxOutputTokens: policy.voiceOutputTokens,
          maxInputBytes: policy.maxInputBytes,
        };
      } catch (error) {
        // Distinguish credit-expiry 409s (from admit) from session-state 409s (from route checks).
        const errorCategory = (error instanceof HttpError && error.status === 503)
          ? "ai_unavailable"
          : (error instanceof HttpError && error.status === 409 && fromAdmit)
            ? "credit_expired"
            : (error instanceof HttpError && error.status === 409)
              ? "conflict"
              : "unknown";
        console.error(JSON.stringify({
          timestamp: new Date().toISOString(),
          severity: "error",
          service: "web",
          module: "internal",
          event: "voice.open.failed",
          attemptId: session.id,
          action: "open",
          errorCategory,
          retryable: false,
        }));
        // open_voice_job requires ended_at IS NULL. Only the winner of this
        // conditional update can release a never-assigned worker's reservation.
        if (!session.worker_id) {
          try {
            const { data: closed, error: closeError } = await db
              .from("attempts")
              .update({ ended_at: new Date().toISOString() })
              .eq("id", session.id)
              .eq("owner_id", session.owner_id)
              .is("worker_id", null)
              .is("ended_at", null)
              .select("id");
            if (!closeError && closed?.length === 1 && closed[0].id === session.id)
              await releaseCredit(session.id);
          } catch {
            // An ambiguous close must leave the bounded hold to expire.
          }
        }
        throw error;
      }
    }

    // Ensure the request comes from the assigned worker.
    if (worker !== session.worker_id) {
      throw new HttpError(409, "Session assigned to another worker.");
    }

    // Generate feedback for a completed practice session.
    if (cmd.action === "grade") {
      return grade(session.id, req.signal);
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

      return saveInterview(
        session.owner_id,
        cmd.spec,
        {
          attemptId: session.id,
          workerId: worker,
        },
        "voice",
        req.signal,
      );
    }

    const { data: saved, error } = await db.rpc("checkpoint_credited_voice", {
      p_attempt: session.id,
      p_worker: worker,
      p_turns: cmd.turns,
      p_end: cmd.action === "end",
    });
    if (error) throw error;
    if (!saved) throw new HttpError(409, "Session changed.");
    if (cmd.action === "end") {
      await finishProvider(
        worker,
        session.id,
        cmd.outcome ?? "success",
        cmd.usage,
        undefined,
        cmd.outcome === "failed" ? 30 : 0,
      );
    }

    return { ok: true };
  });
}
