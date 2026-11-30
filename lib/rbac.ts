import { privilegedDb } from "./db";
import { authenticated, HttpError } from "./http";
import { startAdminAudit, finishAdminAudit, type AdminAction } from "./billing/admin-audit";

type Access = { permissions: readonly string[]; role: string; status: string };
export const hasRole = (a: Access, role: string) => a.status === "active" && a.role === role;
export const hasPermission = (a: Access, permission: string) =>
  a.status === "active" && a.permissions.includes(permission);
export const hasAnyPermission = (a: Access, ...permissions: string[]) => permissions.some(p => hasPermission(a,p));
export const hasAllPermissions = (a: Access, ...permissions: string[]) => permissions.every(p => hasPermission(a,p));

export async function requirePermission(...permissions: string[]) {
  const session = await authenticated();
  if (!hasAllPermissions(session.account, "admin.access", ...permissions)) throw new HttpError(404,"Not found.");
  return session;
}
export async function requireAnyPermission(...permissions: string[]) {
  const session = await requirePermission();
  if (!hasAnyPermission(session.account,...permissions)) throw new HttpError(404,"Not found.");
  return session;
}
export async function requireRole(role: string) {
  const session = await authenticated();
  if (!hasRole(session.account,role)) throw new HttpError(403,"Access denied.");
  return session;
}

export function databaseFailure(error: {code?: string}) {
  if(error.code === "42501") return new HttpError(403,"Access denied.");
  if(error.code === "P0002") return new HttpError(404,"Record not found.");
  if(["23503","23505","23514"].includes(error.code ?? "")) return new HttpError(409,"This change conflicts with an existing account or protected role.");
  return error;
}
export async function requireTarget(actor: string,target: string,permission: string) {
  const {data,error}=await privilegedDb().rpc("rbac_target",{p_actor:actor,p_target:target,p_permission:permission});
  if(error) throw databaseFailure(error);
  if(data!==true) throw new HttpError(403,"Access denied.");
}
export async function accessMutation(actor: string, action: AdminAction, reason: string, target: string|null,
  operation: PromiseLike<{data:unknown;error:{code?:string}|null}>, proposed: Record<string,unknown>) {
  const {data,error}=await operation;
  if(error) {
    const audit=await startAdminAudit({adminId:actor,affectedUserId:target,action,reason,newState:proposed});
    await finishAdminAudit(audit,"failure");
    throw databaseFailure(error);
  }
  return data;
}
export async function changeAccount(actor:string,target:string,action:AdminAction,value:string,reason:string) {
  await accessMutation(actor,action,reason,target,privilegedDb().rpc("change_account_access",{
    p_actor:actor,p_target:target,p_action:action,p_value:value,p_reason:reason
  }),{value});
}
