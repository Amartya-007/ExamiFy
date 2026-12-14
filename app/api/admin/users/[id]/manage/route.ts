import { readJson } from "@/lib/request-body";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { endpoint, HttpError } from "@/lib/http";
import { changeAccount,requireAnyPermission,requirePermission,requireTarget,databaseFailure } from "@/lib/rbac";
import { getUser,visibleUser } from "@/lib/billing/admin";
import { privilegedDb } from "@/lib/db";
import { confirmSubscriptionStopped } from "@/lib/billing/account-deletion";
import { syncSubscription } from "@/lib/billing/settle";
import { finishAdminAudit, startAdminAudit } from "@/lib/billing/admin-audit";

export function PATCH(req: Request, ctx: RouteContext<"/api/admin/users/[id]/manage">) {
  return endpoint(req, async () => {
    const {user,account}=await requireAnyPermission("users.update","employees.manage");
    const id=z.uuid().parse((await ctx.params).id);
    const {name,reason}=z.strictObject({name:z.string().trim().min(2).max(80),reason:z.string().trim().min(3).max(500).optional()}).parse(await readJson(req));
    await changeAccount(user.id,id,"user.update",name,reason??"Administrator updated profile name");
    return visibleUser(await getUser(id),account.permissions);
  });
}

export function DELETE(req: Request, ctx: RouteContext<"/api/admin/users/[id]/manage">) {
  return endpoint(req, async () => {
    const { user: admin } = await requirePermission("users.delete");
    const id = z.uuid().parse((await ctx.params).id);
    const { reason, confirmEmail } = z
      .object({
        reason: z.string().trim().min(3).max(500),
        confirmEmail: z.email(),
      })
      .parse(await readJson(req));
    const db = privilegedDb();
    const claim = { p_owner: id, p_token: randomUUID() };
    const auditId = await startAdminAudit({
      adminId: admin.id,
      affectedUserId: id,
      action: "user.delete",
      reason,
      newState: { deletionStarted: false },
    });
    try {
      if (id === admin.id) throw new HttpError(400, "You cannot delete your own admin account.");
      await requireTarget(admin.id,id,"users.delete");
      const { data: target, error: authError } = await db.auth.admin.getUserById(id);
      if (authError || !target.user) throw new HttpError(404, "User not found.");
      const { data: account, error } = await db
        .from("billing_accounts")
        .select("role,status")
        .eq("owner_id", id)
        .maybeSingle();
      if (error) throw error;
      const { error: stateError } = await db
        .from("admin_audit_log")
        .update({
          previous_state: {
            email: target.user.email,
            role: account?.role,
            status: account?.status,
          },
        })
        .eq("id", auditId);
      if (stateError) throw stateError;
      if (target.user.email?.toLowerCase() !== confirmEmail.toLowerCase())
        throw new HttpError(400, "Confirmation email does not match.");
      const started = await db.rpc("begin_admin_deletion", {...claim,p_actor:admin.id});
      if (started.error) throw databaseFailure(started.error);
      if (started.data?.state !== "ready")
        throw new HttpError(409, "Billing work is in progress. Try again shortly.");
      const ids = [...new Set<string>(started.data.subscription_ids)];
      for (const subscriptionId of ids) {
        const lease = await db.rpc("begin_admin_deletion", {...claim,p_actor:admin.id});
        if (lease.error || lease.data?.state !== "ready")
          throw new HttpError(409, "Billing changed. Retry deletion.");
        await syncSubscription(await confirmSubscriptionStopped(subscriptionId));
      }
      const authorized = await db.rpc("authorize_account_deletion", {
        ...claim,
        p_confirmed_ids: ids,
      });
      if (authorized.error || authorized.data !== true)
        throw new HttpError(409, "Billing changed. Retry deletion.");
      const deleted = await db.auth.admin.deleteUser(id);
      if (deleted.error) throw new HttpError(503, "Could not delete this user. Retry later.");
      await finishAdminAudit(auditId, "success", {
        deleted: true,
        financialRecordsRetained: true,
      });
      return { ok: true };
    } catch (failure) {
      await db.rpc("release_account_deletion", claim);
      await finishAdminAudit(auditId, "failure", { deleted: false });
      throw failure;
    }
  });
}
