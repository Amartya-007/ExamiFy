import { privilegedDb } from "../db";

export type AdminAction =
  | "user.create"
  | "user.invite"
  | "user.update"
  | "role.assign"
  | "role.create"
  | "role.update"
  | "role.delete"
  | "user.reinvite"
  | "billing.reconcile"
  | "user.block"
  | "user.unblock"
  | "credit.adjust"
  | "user.delete"
  | "subscription.cancel";

export async function startAdminAudit(input: {
  adminId: string;
  affectedUserId?: string | null;
  action: AdminAction;
  reason?: string | null;
  previousState?: Record<string, unknown> | null;
  newState?: Record<string, unknown> | null;
}) {
  const { data, error } = await privilegedDb()
    .from("admin_audit_log")
    .insert({
      admin_id: input.adminId,
      affected_user_id: input.affectedUserId ?? null,
      action: input.action,
      reason: input.reason ?? null,
      previous_state: input.previousState ?? null,
      new_state: input.newState ?? null,
      result: "pending",
    })
    .select("id")
    .single();
  if (error) throw error;
  return data.id as number;
}

export async function finishAdminAudit(
  id: number,
  result: "pending" | "success" | "failure",
  newState?: Record<string, unknown> | null,
  onlyPending = false,
) {
  const query = privilegedDb()
    .from("admin_audit_log")
    .update({ result, ...(newState ? { new_state: newState } : {}) })
    .eq("id", id);
  const { error } = await (onlyPending ? query.eq("result", "pending") : query);
  if (error) throw error;
}
