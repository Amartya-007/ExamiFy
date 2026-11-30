import { randomUUID } from "node:crypto";
import { privilegedDb } from "../db";
import { authenticated, HttpError } from "../http";
import { razorpay, type RzpSubscription } from "./server";

const terminal = new Set(["cancelled", "completed", "expired"]);

export async function confirmSubscriptionStopped(
  id: string,
  options: { unpaidOnly?: boolean } = {},
) {
  const path = `/subscriptions/${encodeURIComponent(id)}`;
  const current = await razorpay<RzpSubscription>(path);
  if (current.id !== id) throw new HttpError(503, "Could not verify the subscription.");
  if (terminal.has(current.status)) return current;
  if (options.unpaidOnly && current.status !== "created")
    throw new HttpError(409, "This subscription has changed. Refresh your billing settings.");
  const cancelled = await razorpay<RzpSubscription>(`${path}/cancel`, {
    method: "POST",
    body: { cancel_at_cycle_end: false },
  });
  if (cancelled.id !== id || !terminal.has(cancelled.status))
    throw new HttpError(503, "Could not confirm that recurring charges have stopped.");
  return cancelled;
}

/** Only the freshly authenticated owner can start or retry deletion. */
export async function deleteOwnAccount(options: { confirmEmail?: string } = {}) {
  const { db, user } = await authenticated("delete-account");
  if (options.confirmEmail && options.confirmEmail.toLowerCase() !== user.email?.toLowerCase())
    throw new HttpError(400, "Confirmation email does not match.");
  const { data, error } = await db.auth.getClaims();
  const now = Date.now() / 1000;
  const recent =
    data?.claims.sub === user.id &&
    data.claims.amr?.some(
      (method) =>
        typeof method === "object" &&
        method.method !== "token_refresh" &&
        method.timestamp <= now &&
        method.timestamp > now - 600,
    );
  if (error || !recent) throw new HttpError(403, "Sign in again before deleting your account.");

  const admin = privilegedDb();
  const claim = { p_owner: user.id, p_token: randomUUID() };
  const started = await admin.rpc("begin_account_deletion", claim);
  if (started.error?.code==="23514") throw new HttpError(409,"Assign another active Super Admin before deleting this account.");
  if (started.error) throw started.error;
  const state = started.data;
  if (state?.state === "busy" || state?.state === "checkout")
    throw new HttpError(409, "Billing work is in progress. Retry account deletion shortly.");
  if (
    state?.state !== "ready" ||
    !Array.isArray(state.subscription_ids) ||
    !state.subscription_ids.every((id: unknown) => typeof id === "string" && id.length > 0)
  )
    throw new HttpError(503, "Could not verify the account's subscriptions.");

  try {
    const ids = [...new Set<string>(state.subscription_ids)];
    for (const id of ids) {
      const lease = await admin.rpc("begin_account_deletion", claim);
      if (lease.error || lease.data?.state !== "ready")
        throw new HttpError(409, "Billing changed during deletion. Retry account deletion.");
      try {
        const stopped = await confirmSubscriptionStopped(id);
        if (stopped.status === "cancelled") {
          const recorded = await admin.rpc("schedule_subscription_cancel", {
            p_razorpay_id: id,
            p_owner: user.id,
            p_immediate: true,
          });
          if (recorded.error) throw recorded.error;
        }
      } catch {
        throw new HttpError(
          503,
          "Could not confirm that recurring charges have stopped. Retry account deletion or contact support.",
        );
      }
    }
    const authorized = await admin.rpc("authorize_account_deletion", {
      ...claim,
      p_confirmed_ids: ids,
    });
    if (authorized.error || authorized.data !== true)
      throw new HttpError(409, "Billing changed during deletion. Retry account deletion.");
    const revoked = await db.auth.signOut({ scope: "global" });
    if (revoked.error)
      throw new HttpError(503, "Could not revoke active sessions. Retry account deletion.");
    const deleted = await admin.auth.admin.deleteUser(user.id);
    if (deleted.error)
      throw new HttpError(503, "Could not finish account deletion. Sign in again to retry.");
  } catch (failure) {
    // Keep deletion intent set. A new request re-reads provider state before any cancellation.
    // If this release fails, the database lease expires and another request can resume.
    await admin.rpc("release_account_deletion", claim);
    throw failure;
  }
}
