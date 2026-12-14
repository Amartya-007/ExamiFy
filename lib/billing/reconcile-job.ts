import { randomUUID } from "node:crypto";
import { z } from "zod";
import { privilegedDb } from "../db";
import { reconcile } from "./reconcile";

const JOB = "reconcile";
const offset = z.number().int().nonnegative();
const progressSchema = z
  .object({
    from: offset,
    to: offset,
    payments: offset.nullable(),
    refunds: offset.nullable(),
  })
  .refine(({ from, to }) => from <= to);

/** A single serialized reconciliation runner shared by the cron and admin endpoints. */
export async function runReconciliation(days: number) {
  const db = privilegedDb();
  const token = randomUUID();
  const { data: locked, error: lockError } = await db.rpc("claim_billing_job", {
    p_name: JOB,
    p_token: token,
    p_seconds: 300,
  });
  if (lockError) throw lockError;
  if (!locked) return { skipped: "another run is in progress" };

  let runId: number | string | undefined;
  try {
    const { data: run, error: insertError } = await db
      .from("billing_job_runs")
      .insert({ job: JOB })
      .select("id")
      .single();
    if (insertError) throw insertError;
    runId = run.id;

    const { data: previous, error: progressError } = await db
      .from("billing_job_runs")
      .select("summary")
      .eq("job", JOB)
      .eq("summary->>days", String(days))
      .order("started_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (progressError) throw progressError;
    const previousProgress = progressSchema.safeParse(previous?.summary?.resume);
    const summary = await reconcile(days, undefined, previousProgress.data);
    if (summary.partial) console.error("Billing reconciliation exceeded its time budget.");
    const { error } = await db
      .from("billing_job_runs")
      .update({
        finished_at: new Date().toISOString(),
        ok: !summary.partial && summary.errors.length === 0,
        summary: { ...summary, days },
      })
      .eq("id", runId);
    if (error) throw error;
    return summary;
  } catch (error) {
    if (runId !== undefined) {
      await db
        .from("billing_job_runs")
        .update({
          finished_at: new Date().toISOString(),
          ok: false,
          error: "reconciliation_failed",
        })
        .eq("id", runId);
    }
    throw error;
  } finally {
    const { error } = await db.from("billing_jobs")
      .update({ locked_until: "-infinity", lease_token: null })
      .eq("name", JOB).eq("lease_token", token);
    if (error) console.error("Reconciliation lock release failed. The lease will expire.");
  }
}
