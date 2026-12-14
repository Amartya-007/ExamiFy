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
import { cryptoReadiness } from "@/lib/security/crypto";
import {
  decryptAttemptTranscript,
  encryptAttemptTranscript,
} from "@/lib/security/encrypted-fields";

type Context = {
  params: Promise<{ id: string }>;
};

// Keep the callback allowlist aligned with agent/src/main.ts. Never forward
// opaque database fields, ciphertext or server configuration to a worker.
const workerSession = z.object({
  mode: z.enum(["setup", "practice"]),
  owner_id: z.uuid(),
  questions: z.array(z.string().max(2000)).max(10),
  transcript: z.array(turnSchema).max(2048),
  created_at: z.iso.datetime({ offset: true }),
});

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
      let assigned = false;
      try {
        const policy = activeAiPolicy();
        const voice = policy.providers[cmd.provider]?.voice;
        if (!voice || voice.model !== cmd.model || !cryptoReadiness().data.configured)
          throw unavailable();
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
        assigned = true;
        if (!job || job.owner_id !== session.owner_id || job.mode !== session.mode)
          throw unavailable();
        const decryptedTranscript = decryptAttemptTranscript(
          session.id,
          session.owner_id,
          job.transcript_enc,
          job.transcript,
        );
        const details = workerSession.safeParse({
          owner_id: job.owner_id,
          mode: job.mode,
          questions: job.questions,
          transcript: decryptedTranscript,
          created_at: job.created_at,
        });
        if (!details.success) throw unavailable();
        return {
          ...details.data,
          maxOutputTokens: policy.voiceOutputTokens,
          maxInputBytes: policy.maxInputBytes,
        };
      } catch (error) {
        if (assigned) {
          // The admission committed, but the worker never received the job
          // and cannot have contacted a provider. Ambiguous writes stay held.
          await finishProvider(worker, session.id, "failed", undefined, 0).catch(() => {
            console.error("Voice startup reservation could not be finalized.");
          });
        }
        // Distinguish credit-expiry 409s (from admit) from session-state 409s (from route checks).
        const errorCategory =
          error instanceof HttpError && error.status === 503
            ? "ai_unavailable"
            : error instanceof HttpError && error.status === 409 && fromAdmit
              ? "credit_expired"
              : error instanceof HttpError && error.status === 409
                ? "conflict"
                : "unknown";
        console.error(
          JSON.stringify({
            timestamp: new Date().toISOString(),
            severity: "error",
            service: "web",
            module: "internal",
            event: "voice.open.failed",
            attemptId: session.id,
            action: "open",
            errorCategory,
            retryable: false,
          }),
        );
        // Leave reconnects alone. On initial startup close only our own claim
        // or a still-unassigned row, never another worker's reservation.
        if (!session.worker_id) {
          try {
            const close = db
              .from("attempts")
              .update({ ended_at: new Date().toISOString() })
              .eq("id", session.id)
              .eq("owner_id", session.owner_id)
              .is("ended_at", null);
            const { data: closed, error: closeError } = await (
              assigned ? close.eq("worker_id", worker) : close.is("worker_id", null)
            ).select("id");
            if (!closeError && closed?.length === 1 && closed[0].id === session.id)
              await releaseCredit(session.id);
          } catch {
            // An ambiguous close must leave the bounded hold to expire.
          }
        }
        throw assigned ? unavailable() : error;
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

    const hasAssistantTurn = cmd.turns.some(
      (turn) => turn.role === "assistant" && turn.content.trim().length > 0,
    );
    const turnsEnc = encryptAttemptTranscript(session.id, session.owner_id, cmd.turns);

    const { data: saved, error } = await db.rpc("checkpoint_credited_voice", {
      p_attempt: session.id,
      p_worker: worker,
      p_turns: [],
      p_end: cmd.action === "end",
      p_turns_enc: turnsEnc,
      p_has_assistant_turn: hasAssistantTurn,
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
