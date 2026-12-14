import { readJson } from "@/lib/request-body";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { endpoint, HttpError } from "@/lib/http";
import { requirePermission, requireTarget } from "@/lib/rbac";
import { razorpay, type RzpSubscription } from "@/lib/billing/server";
import { privilegedDb } from "@/lib/db";
import { syncSubscription } from "@/lib/billing/settle";
import { confirmSubscriptionStopped } from "@/lib/billing/account-deletion";
import { finishAdminAudit, startAdminAudit } from "@/lib/billing/admin-audit";

const terminal = ["cancelled", "completed", "expired"];

export function POST(
  req: Request,
  ctx: RouteContext<"/api/admin/users/[id]/subscriptions/[subscriptionId]/cancel">,
) {
  return endpoint(req, async () => {
    const { user: admin } = await requirePermission("subscriptions.cancel");
    const { id: userId, subscriptionId } = await ctx.params;
    z.uuid().parse(userId);
    const { mode, reason } = z
      .object({
        mode: z.enum(["now", "cycle_end"]),
        reason: z.string().trim().min(3).max(500),
      })
      .parse(await readJson(req));
    await requireTarget(admin.id,userId,"subscriptions.cancel");
    const db = privilegedDb();
    const { data: row, error } = await db
      .from("subscriptions")
      .select("razorpay_id,status,cancel_scheduled,current_end,admin_cancel_token")
      .eq("owner_id", userId)
      .eq("razorpay_id", subscriptionId)
      .maybeSingle();
    if (error) throw error;
    if (!row) throw new HttpError(404, "Subscription not found for this user.");
    const previous = {
      status: row.status,
      cancelScheduled: row.cancel_scheduled,
      cancelPending: !!row.admin_cancel_token,
      currentEnd: row.current_end,
    };
    const auditId = await startAdminAudit({
      adminId: admin.id,
      affectedUserId: userId,
      action: "subscription.cancel",
      reason,
      previousState: previous,
      newState: { mode, status: "pending", subscriptionId },
    });
    let token: string | null = null;
    let providerAccepted = false;
    try {
      const current = await razorpay<RzpSubscription>(
        `/subscriptions/${encodeURIComponent(subscriptionId)}`,
      );
      if (current.id !== subscriptionId)
        throw new HttpError(503, "Could not verify this subscription.");

      if (terminal.includes(current.status)) {
        providerAccepted = true;
        await syncSubscription(current);
        const { error: reasonError } = await db
          .from("subscriptions")
          .update({
            cancel_reason: reason,
            admin_cancel_token: null,
            admin_cancel_requested_at: null,
          })
          .eq("owner_id", userId)
          .eq("razorpay_id", subscriptionId);
        if (reasonError) throw reasonError;
        const { error: reconcileError } = await db
          .from("admin_audit_log")
          .update({
            result: "success",
            new_state: {
              mode,
              status: current.status,
              alreadyTerminal: true,
              reconciled: true,
              subscriptionId,
            },
          })
          .eq("affected_user_id", userId)
          .eq("action", "subscription.cancel")
          .eq("result", "pending")
          .contains("new_state", { subscriptionId });
        if (reconcileError) throw reconcileError;
        const state = { mode, status: current.status, alreadyTerminal: true };
        await finishAdminAudit(auditId, "success", state);
        return { status: current.status, cancelScheduled: false, currentEnd: row.current_end };
      }

      if (
        row.admin_cancel_token &&
        mode === "cycle_end" &&
        current.has_scheduled_changes === true &&
        current.schedule_change_at === "cycle_end"
      ) {
        providerAccepted = true;
        await syncSubscription(current);
        const scheduled = await db.rpc("schedule_subscription_cancel", {
          p_razorpay_id: subscriptionId,
          p_owner: userId,
          p_immediate: false,
        });
        if (scheduled.error) throw scheduled.error;
        if (scheduled.data !== true && !row.cancel_scheduled)
          throw new HttpError(409, "Provider cancellation is scheduled, but local billing state could not be reconciled.");
        const { error: persistError } = await db
          .from("subscriptions")
          .update({ cancel_reason: reason, admin_cancel_token: null, admin_cancel_requested_at: null })
          .eq("owner_id", userId)
          .eq("razorpay_id", subscriptionId)
          .eq("admin_cancel_token", row.admin_cancel_token);
        if (persistError) throw persistError;
        const state = {
          mode,
          status: current.status,
          cancelScheduled: true,
          reconciled: true,
          subscriptionId,
        };
        const { error: auditError } = await db
          .from("admin_audit_log")
          .update({ result: "success", new_state: state })
          .eq("affected_user_id", userId)
          .eq("action", "subscription.cancel")
          .eq("result", "pending")
          .contains("new_state", { subscriptionId });
        if (auditError) throw auditError;
        await finishAdminAudit(auditId, "success", state);
        return { status: current.status, cancelScheduled: true, currentEnd: row.current_end };
      }

      if (row.cancel_scheduled && mode === "cycle_end") {
        providerAccepted = true;
        const { error: clearError } = await db
          .from("subscriptions")
          .update({ admin_cancel_token: null, admin_cancel_requested_at: null })
          .eq("owner_id", userId)
          .eq("razorpay_id", subscriptionId)
          .eq("admin_cancel_token", row.admin_cancel_token);
        if (clearError) throw clearError;
        const state = {
          mode,
          status: current.status,
          cancelScheduled: true,
          alreadyScheduled: true,
          subscriptionId,
        };
        const { error: auditError } = await db
          .from("admin_audit_log")
          .update({ result: "success", new_state: state })
          .eq("affected_user_id", userId)
          .eq("action", "subscription.cancel")
          .eq("result", "pending")
          .contains("new_state", { subscriptionId });
        if (auditError) throw auditError;
        await finishAdminAudit(auditId, "success", state);
        return { status: current.status, cancelScheduled: true, currentEnd: row.current_end };
      }
      if (mode === "cycle_end" && current.status !== "active")
        throw new HttpError(409, "End-of-cycle cancellation is available only for active subscriptions.");
      if (row.admin_cancel_token) {
        if (mode === "cycle_end" && current.has_scheduled_changes !== false)
          throw new HttpError(
            409,
            "A previous cancellation request is still being verified. Check Razorpay's scheduled changes and try again later.",
          );
        const { error: clearError } = await db
          .from("subscriptions")
          .update({ admin_cancel_token: null, admin_cancel_requested_at: null })
          .eq("owner_id", userId)
          .eq("razorpay_id", subscriptionId)
          .eq("admin_cancel_token", row.admin_cancel_token);
        if (clearError) throw clearError;
      }

      token = randomUUID();
      const claimed = await db.rpc("claim_authorized_cancel", {
        p_actor:admin.id,
        p_owner: userId,
        p_razorpay_id: subscriptionId,
        p_token: token,
        p_allow_scheduled: mode === "now",
      });
      if (claimed.error) throw claimed.error;
      if (claimed.data !== true)
        throw new HttpError(409, "Another cancellation request is already in progress.");

      const result =
        mode === "now"
          ? await confirmSubscriptionStopped(subscriptionId)
          : await razorpay<RzpSubscription>(
              `/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`,
              { method: "POST", body: { cancel_at_cycle_end: true } },
            );
      if (result.id !== subscriptionId)
        throw new HttpError(503, "Could not confirm the provider update.");
      providerAccepted = true;
      await syncSubscription(result);

      if (mode === "cycle_end" && !terminal.includes(result.status)) {
        const scheduled = await db.rpc("schedule_subscription_cancel", {
          p_razorpay_id: subscriptionId,
          p_owner: userId,
          p_immediate: false,
        });
        if (scheduled.error) throw scheduled.error;
        if (scheduled.data !== true)
          throw new HttpError(409, "Razorpay accepted the request, but local billing state changed. Refresh before retrying.");
      }

      const { error: updateError } = await db
        .from("subscriptions")
        .update({ cancel_reason: reason, admin_cancel_token: null, admin_cancel_requested_at: null })
        .eq("owner_id", userId)
        .eq("razorpay_id", subscriptionId);
      if (updateError) throw updateError;
      const state = {
        mode,
        status: result.status,
        cancelScheduled: mode === "cycle_end" && !terminal.includes(result.status),
        currentEnd: row.current_end,
      };
      await finishAdminAudit(auditId, "success", state);
      return {
        status: result.status,
        cancelScheduled: state.cancelScheduled,
        currentEnd: row.current_end,
      };
    } catch (failure) {
      // A provider timeout can mean its write succeeded but the response was lost. Keep the
      // claim for later reconciliation; only release it after a definitive provider rejection.
      const definitiveProviderRejection =
        !providerAccepted && failure instanceof HttpError && failure.status < 500;
      if (token && definitiveProviderRejection) {
        await db
          .from("subscriptions")
          .update({ admin_cancel_token: null, admin_cancel_requested_at: null })
          .eq("owner_id", userId)
          .eq("razorpay_id", subscriptionId)
          .eq("admin_cancel_token", token);
      }
      await finishAdminAudit(
        auditId,
        providerAccepted || (failure instanceof HttpError && failure.status === 503)
          ? "pending"
          : "failure",
        {
          mode,
          outcome: providerAccepted ? "provider_accepted_local_sync_pending" : "request_failed",
        },
      );
      throw failure;
    }
  });
}
