import { privilegedDb } from "@/lib/db";
import { operations } from "@/lib/operations";

async function healthSummary() {
  const db = privilegedDb();
  const cutoff = new Date(Date.now() - operations.WEBHOOK_ALERT_MINUTES * 60000).toISOString();
  const [latest, delayed, failed] = await Promise.all([
    db
      .from("billing_job_runs")
      .select("started_at,finished_at,ok")
      .eq("job", "reconcile")
      .order("started_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    db
      .from("webhook_events")
      .select("id", { head: true, count: "exact" })
      .is("processed_at", null)
      .lt("received_at", cutoff),
    db
      .from("webhook_events")
      .select("id", { head: true, count: "exact" })
      .not("error", "is", null)
      .gte("received_at", new Date(Date.now() - 86400000).toISOString()),
  ]);
  const run = latest.data;
  const late =
    run && Date.now() - Date.parse(run.started_at) > operations.RECONCILE_ALERT_HOURS * 3600000;
  const state = latest.error
    ? "Unavailable"
    : !run
      ? "No runs recorded"
      : late
        ? "Overdue"
        : !run.finished_at
          ? "Started · completion pending"
          : run.ok
            ? "Completed"
            : "Needs review";
  return [
    ["Latest reconciliation", state, run?.started_at ? new Date(run.started_at).toUTCString() : ""],
    [
      "Pending webhooks",
      delayed.error ? "Unavailable" : String(delayed.count ?? "Unknown"),
      "Older than " + operations.WEBHOOK_ALERT_MINUTES + " minutes",
    ],
    [
      "Webhook errors",
      failed.error ? "Unavailable" : String(failed.count ?? "Unknown"),
      "Received in the last 24 hours",
    ],
    [
      "New checkouts",
      operations.CHECKOUT_PAUSED
        ? "Paused"
        : operations.CHECKOUT_PILOT_IDS.length
          ? "Pilot only"
          : "Enabled",
      "Existing payments still settle",
    ],
  ];
}

export default async function Operations() {
  // Rendered only after adminPage verifies an active account and both overview permissions.
  const summary = await healthSummary().catch(() => null);
  return (
    <section aria-labelledby="operations" className="my-6 rounded-2xl border bg-card p-5">
      <div className="flex flex-wrap justify-between gap-2">
        <h2 className="font-semibold" id="operations">
          Operations
        </h2>
        <span className="text-sm text-muted-foreground">
          Web v{operations.version} {operations.revision}
        </span>
      </div>
      {summary ? (
        <dl className="mt-4 grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
          {summary.map(([label, value, detail]) => (
            <div key={label}>
              <dt className="text-sm text-muted-foreground">{label}</dt>
              <dd className="mt-1 font-semibold">{value}</dd>
              <dd className="text-xs text-muted-foreground">{detail}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p>Operational data is unavailable. Refresh to retry.</p>
      )}
    </section>
  );
}
