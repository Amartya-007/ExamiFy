import type { SupabaseClient } from "@supabase/supabase-js";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { Turn } from "../../lib/interviews";
import { getDataKeyProvider, needsRotation, reencryptEnvelope } from "../../lib/security/crypto";
import {
  encryptAttemptScratchpad,
  encryptAttemptTranscript,
  encryptFeedbackReport,
} from "../../lib/security/encrypted-fields";

const rowSchema = z.object({
  id: z.uuid(),
  owner_id: z.uuid(),
  revision: z.string().regex(/^\d+$/),
  fields: z.record(z.string(), z.unknown()),
});
type Row = z.infer<typeof rowSchema>;
type Scope = "attempts" | "feedback";
type Mode = "backfill" | "reencrypt";

function replacements(scope: Scope, row: Row, mode: Mode) {
  const { fields, id, owner_id: ownerId } = row;
  const patch: Record<string, unknown> = {};
  const provider = getDataKeyProvider();
  const columns = scope === "attempts" ? ["transcript", "scratchpad"] : ["report"];
  for (const field of columns) {
    const target = field + "_enc";
    const current = fields[target];
    const legacy = fields[field];
    const entity = scope === "attempts" ? "attempt" : "feedback";
    const nonempty =
      field === "scratchpad"
        ? typeof legacy === "string" && legacy.length > 0
        : field === "transcript"
          ? Array.isArray(legacy) && legacy.length > 0
          : legacy !== null && typeof legacy === "object" && Object.keys(legacy).length > 0;
    if (current !== null) {
      // A legacy writer and an encrypted writer may disagree. Never erase either copy.
      if (nonempty) throw new Error("Conflicting representations");
      if (mode === "reencrypt" && needsRotation(current, provider)) {
        patch[target] = reencryptEnvelope(current, { entity, id, field, ownerId }, provider);
      }
    } else if (mode === "backfill" && nonempty) {
      patch[target] =
        field === "scratchpad"
          ? encryptAttemptScratchpad(id, ownerId, legacy as string)
          : field === "transcript"
            ? encryptAttemptTranscript(id, ownerId, legacy as Turn[])
            : encryptFeedbackReport(id, ownerId, legacy);
    }
  }
  return patch;
}

export type Checkpoint = { attemptsCursor: string | null; feedbackCursor: string | null };
export async function backfillRows(
  db: SupabaseClient,
  options: {
    mode: Mode;
    apply: boolean;
    batchSize: number;
    delayMs: number;
    checkpoint: Checkpoint;
    save: (checkpoint: Checkpoint) => void;
  },
) {
  const { mode, apply, batchSize, delayMs, checkpoint, save } = options;
  const stats = {
    mode,
    dryRun: !apply,
    activeKid: getDataKeyProvider().activeKid(),
    attemptsScanned: 0,
    attemptsUpdated: 0,
    feedbackScanned: 0,
    feedbackUpdated: 0,
    conflicts: 0,
    errors: 0,
  };
  for (const scope of ["attempts", "feedback"] as const) {
    const cursor = scope === "attempts" ? "attemptsCursor" : "feedbackCursor";
    while (true) {
      const { data, error } = await db.rpc("crypto_backfill_page", {
        p_scope: scope,
        p_after: checkpoint[cursor],
        p_limit: batchSize,
      });
      if (error || !Array.isArray(data)) throw new Error("Backfill page unavailable");
      if (!data.length) break;
      for (const record of data) {
        stats[scope === "attempts" ? "attemptsScanned" : "feedbackScanned"]++;
        try {
          const row = rowSchema.parse(record);
          const patch = replacements(scope, row, mode);
          if (Object.keys(patch).length) {
            if (apply) {
              // PostgREST sends these arguments in the body of a single conditional write.
              const { data: replaced, error: failure } = await db.rpc("crypto_backfill_replace", {
                p_scope: scope,
                p_id: row.id,
                p_owner: row.owner_id,
                p_revision: row.revision,
                p_patch: patch,
              });
              if (failure || typeof replaced !== "boolean")
                throw new Error("Replacement unavailable");
              if (!replaced) {
                stats.conflicts++;
                return stats;
              }
            }
            stats[scope === "attempts" ? "attemptsUpdated" : "feedbackUpdated"]++;
          }
          checkpoint[cursor] = row.id;
        } catch {
          stats.errors++;
          return stats;
        }
      }
      // Persist only complete pages. A conflict or failure must be read afresh on resume.
      if (apply) save({ ...checkpoint });
      if (data.length < batchSize) break;
      if (delayMs > 0) await delay(delayMs);
    }
  }
  return stats;
}
