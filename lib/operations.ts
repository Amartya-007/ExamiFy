import { z } from "zod";
import { version } from "../package.json";

const milliseconds = (fallback: number) =>
  z.coerce.number().int().min(100).max(120000).default(fallback);
const switchValue = z
  .enum(["true", "false"])
  .default("false")
  .transform((value) => value === "true");
const schema = z.object({
  WEBHOOK_ALERT_MINUTES: z.coerce.number().int().min(1).max(1440).default(15),
  RECONCILE_ALERT_HOURS: z.coerce.number().int().min(1).max(168).default(26),
  DB_TIMEOUT_MS: milliseconds(15000),
  PAYMENT_TIMEOUT_MS: milliseconds(20000),
  PAYMENT_RETRY_BASE_MS: milliseconds(300),
  PAYMENT_RETRY_LIMIT: z.coerce.number().int().min(0).max(4).default(2),
  LOG_SUCCESSFUL_REQUESTS: switchValue,
  REQUIRE_ADMIN_MFA: switchValue,
  CHECKOUT_PAUSED: switchValue,
  CHECKOUT_PILOT_IDS: z
    .string()
    .default("")
    .transform((value) =>
      value
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean),
    )
    .pipe(z.array(z.uuid()).max(100)),
});
export function runtimeOptions(env: NodeJS.ProcessEnv = process.env) {
  const result = schema.safeParse(env);
  if (!result.success)
    throw new Error(
      "Invalid configuration for " + result.error.issues.map((i) => i.path.join(".")).join(", "),
    );
  const revision = env.VERCEL_GIT_COMMIT_SHA;
  return {
    ...result.data,
    version,
    revision: revision && /^[a-f0-9]{7,64}$/i.test(revision) ? revision.slice(0, 12) : null,
    environment: env.VERCEL_ENV === "preview" ? "preview" : (env.NODE_ENV ?? "development"),
  };
}
export const operations = runtimeOptions();
export function allowsCheckout(owner: string, options = operations) {
  return (
    !options.CHECKOUT_PAUSED &&
    (!options.CHECKOUT_PILOT_IDS.length || options.CHECKOUT_PILOT_IDS.includes(owner))
  );
}
export function paymentDelay(attempt: number, retryAfter: string | null, now = Date.now()) {
  const floor = operations.PAYMENT_RETRY_BASE_MS * 2 ** (attempt - 1);
  const delay = Math.ceil(floor * (0.5 + Math.random() * 0.5));
  if (!retryAfter) return delay;
  const minimum = /^\d+$/.test(retryAfter)
    ? Number(retryAfter) * 1000
    : Date.parse(retryAfter) - now;
  return Number.isNaN(minimum) ? delay : Math.max(delay, minimum);
}
