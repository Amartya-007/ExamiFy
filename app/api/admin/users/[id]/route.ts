import { z } from "zod";
import { endpoint } from "@/lib/http";
import { requireAnyPermission } from "@/lib/rbac";
import {HttpError} from "@/lib/http";
import { getUser,visibleUser } from "@/lib/billing/admin";
import {
  interviewActivityFor,
  ledgerFor,
  paymentsFor,
  subscriptionsFor,
} from "@/lib/billing/records";
import { privilegedDb } from "@/lib/db";

export function GET(req: Request, ctx: RouteContext<"/api/admin/users/[id]">) {
  return endpoint(req, async () => {
    const {account,user:actor}=await requireAnyPermission("users.view","employees.view");
    const can=(p:string)=>account.permissions.includes(p);
    const id = z.uuid().parse((await ctx.params).id);
    const user=await getUser(id);
    if(!can("users.view") && user.accountType!=="staff") throw new HttpError(404,"Not found.");
    const [ledger, payments, subscriptions, interviews, auditRows] = await Promise.all([
      can("billing.view") ? ledgerFor(id) : [],
      can("payments.view") ? paymentsFor(id) : [],
      can("subscriptions.view") ? subscriptionsFor(id) : [],
      can("analytics.view") ? interviewActivityFor(id) : [],
      can("audit.view") ? privilegedDb()
        .from("admin_audit_log")
        .select("id,admin_id,action,reason,previous_state,new_state,result,created_at")
        .eq("affected_user_id", id)
        .order("created_at", { ascending: false })
        .limit(50)
        .then(({ data, error }) => {
          if (error) throw error;
          return data ?? [];
        }) : [],
    ]);
    const actorIds = [...new Set(auditRows.flatMap((row) => row.admin_id ? [row.admin_id] : []))];
    const actorNames = new Map<string, string>();
    if (actorIds.length) {
      const { data: actorProfiles } = await privilegedDb()
        .from("profiles")
        .select("id,name")
        .in("id", actorIds);
      for (const profile of actorProfiles ?? []) {
        const name = profile.name.replace(/\s+/g, " ").trim().slice(0, 80);
        if (name) actorNames.set(profile.id, name);
      }
    }
    const adminActions = auditRows.map(({ admin_id, ...action }) => ({
      ...action,
      admin_name: admin_id ? actorNames.get(admin_id) ?? "Administrator" : "Examify system",
    }));
    const actions=await privilegedDb().rpc("target_actions",{p_actor:actor.id,p_target:id});
    if(actions.error) throw actions.error;
    const allowedActions=actions.data as string[];
    let pendingInvite=false;
    if(user.accountType==="staff" && allowedActions.includes("users.invite")) {const lookup=await privilegedDb().auth.admin.getUserById(id);pendingInvite=!!lookup.data.user?.invited_at && !lookup.data.user?.email_confirmed_at;}
    return { user:visibleUser(user,account.permissions),allowedActions,pendingInvite, ledger, payments, subscriptions, interviews, adminActions };
  });
}
