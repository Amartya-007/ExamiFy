import { privilegedDb } from "@/lib/db";
import { hasRole, hasAllPermissions } from "@/lib/rbac";
import { aiPolicy } from "@/lib/ai-policy";
import AiPause from "./AiPause";

type UsageRow = {
  provider: string;
  model: string;
  purpose: string;
  attempts: number;
  failed: number;
  active: number;
  uncertain: number;
  input: number | null;
  output: number | null;
  cached: number | null;
  monthly: number;
  daily: number;
  cooling: boolean;
};
const usd = (value: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 6,
  }).format(value / 1e6);
function readPolicy() {
  try {
    return aiPolicy();
  } catch {
    return null;
  }
}
export default async function AiUsage({
  account,
}: {
  account: { role: string; status: string; permissions: string[] };
}) {
  if (!hasAllPermissions(account, "admin.access", "analytics.view", "billing.view")) return null;
  const { data, error } = await privilegedDb().rpc("ai_usage_summary");
  if (error || !data) return <p role="status">AI usage is unavailable. Refresh to retry.</p>;
  const rows = data.rows as UsageRow[];
  const policy = readPolicy();
  const sum = (field: "monthly" | "daily") => usd(rows.reduce((n, row) => n + row[field], 0));
  return (
    <section className="my-6 rounded-2xl border bg-card p-5" aria-labelledby="ai-usage">
      <div className="flex flex-wrap justify-between gap-2">
        <div>
          <h2 className="font-semibold" id="ai-usage">
            AI usage and spending
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {!policy
              ? "Configuration unavailable"
              : !policy.enabled
                ? "Disabled by configuration"
                : data.paused
                  ? "New requests paused"
                  : "New requests enabled"}{" "}
            · {policy?.version}
          </p>
        </div>
        {hasRole(account, "super_admin") && <AiPause paused={data.paused} />}
      </div>
      <p className="my-3 text-sm">
        Today {sum("daily")}
        {policy && " of " + usd(policy.day)} · This month {sum("monthly")}
        {policy && " of " + usd(policy.month)}
      </p>
      {rows.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Month to date AI provider estimates</caption>
            <thead>
              <tr>
                {[
                  "Model / use",
                  "Attempts",
                  "Active",
                  "Failed",
                  "Input",
                  "Cached",
                  "Output",
                  "Estimated USD",
                  "Unconfirmed",
                ].map((title) => (
                  <th key={title} scope="col" className="py-2 pr-4">
                    {title}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr className="border-t" key={[row.provider, row.model, row.purpose].join("/")}>
                  <th scope="row" className="py-2 pr-4 font-normal">
                    {row.provider} · {row.model} · {row.purpose}
                    {row.cooling ? " (cooldown)" : ""}
                  </th>
                  <td>{row.attempts}</td>
                  <td>{row.active}</td>
                  <td>{row.failed}</td>
                  <td>{row.input ?? "—"}</td>
                  <td>{row.cached ?? "—"}</td>
                  <td>{row.output ?? "—"}</td>
                  <td>{usd(row.monthly)}</td>
                  <td>{row.uncertain}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-sm">No provider attempts this month.</p>
      )}
      <p className="mt-3 text-xs text-muted-foreground">
        UTC periods. Estimates include the full allowance for unconfirmed requests. Voice estimates
        use elapsed time. Check provider invoices for actual charges.
      </p>
    </section>
  );
}
