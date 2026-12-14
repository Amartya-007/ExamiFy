import { readJson } from "@/lib/request-body";
import { z } from "zod";
import { endpoint,HttpError } from "@/lib/http";
import { databaseFailure,requireAnyPermission,requirePermission } from "@/lib/rbac";
import { listUsers,visibleUser } from "@/lib/billing/admin";
import { privilegedDb } from "@/lib/db";
import { appUrl } from "@/lib/env";
import { finishAdminAudit,startAdminAudit } from "@/lib/billing/admin-audit";

const query=z.object({
 q:z.string().max(100).optional(), role:z.string().max(80).optional(), plan:z.enum(["all","free","paid","pro_month","pro_year"]).default("all"),
 status:z.enum(["all","low","active","suspended"]).default("all"),
 subscriptionStatus:z.enum(["all","none","created","authenticated","active","pending","halted","cancelled","completed","expired"]).default("all"),
 sort:z.string().max(40).optional(),page:z.coerce.number().int().min(1).max(21474836).default(1),pageSize:z.coerce.number().int().min(1).max(100).default(12)
});
export function GET(req:Request) {
 return endpoint(req,async()=>{
   const {account}=await requireAnyPermission("users.view","employees.view");
   const opts=query.parse(Object.fromEntries(new URL(req.url).searchParams));
   if(!account.permissions.includes("billing.view") && (opts.plan!=="all" || opts.status==="low" || /^(credits|plan|revenue)/.test(opts.sort??""))) throw new HttpError(403,"Billing access required.");
   if(!account.permissions.includes("subscriptions.view") && (opts.subscriptionStatus!=="all" || opts.sort?.startsWith("subscription"))) throw new HttpError(403,"Subscription access required.");
   if(!account.permissions.includes("analytics.view") && opts.sort?.startsWith("interviews")) throw new HttpError(403,"Analytics access required.");
   const {rows,total}=await listUsers({...opts,staffOnly:!account.permissions.includes("users.view")});
   return {rows:rows.map(row=>visibleUser(row,account.permissions)),total,page:opts.page,pageSize:opts.pageSize};
 });
}
const optionalField=z.string().trim().max(80).optional();
export function POST(req:Request) {
 return endpoint(req,async()=>{
   const {user}=await requirePermission("users.create","users.invite","roles.assign");
   const input=z.strictObject({name:z.string().trim().min(2).max(80),email:z.email().max(254),role:z.string().min(1).max(80),
     status:z.enum(["active","suspended"]), employeeId:optionalField,department:optionalField,reason:z.string().trim().max(500).optional()}).parse(await readJson(req));
   const db=privilegedDb();
   const reason=input.reason||"Staff onboarding";
   const proposed={email:input.email,role:input.role,status:input.status};
   const audit=await startAdminAudit({adminId:user.id,action:"user.invite",reason,newState:proposed});
   try {
     const ticket=await db.rpc("prepare_staff_invitation",{p_actor:user.id,p_email:input.email,p_role:input.role,p_status:input.status,
       p_audit:audit,p_employee:input.employeeId||null,p_department:input.department||null,p_reason:reason});
     if(ticket.error) throw databaseFailure(ticket.error);
     const {data,error}=await db.auth.admin.inviteUserByEmail(input.email,{redirectTo:appUrl("/auth/callback"),data:{name:input.name,staff_invitation:ticket.data}});
     if(error || !data.user) throw new HttpError(400,"Could not send the staff invitation. Check the address and try again.");
     const record=await db.from("admin_audit_log").select("affected_user_id,result").eq("id",audit).single();
     if(record.error) throw record.error;
     if(record.data.result!=="success" || record.data.affected_user_id!==data.user.id) throw new HttpError(409,"The address already has an account.");
     return {id:data.user.id,email:data.user.email};
   } catch(error) {await finishAdminAudit(audit,"failure",undefined,true);throw error;}
 });
}
