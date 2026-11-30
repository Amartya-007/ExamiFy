import { z } from "zod";
import {endpoint,HttpError} from "@/lib/http";
import {requirePermission,requireTarget} from "@/lib/rbac";
import {privilegedDb} from "@/lib/db";
import {appUrl} from "@/lib/env";
import {startAdminAudit,finishAdminAudit} from "@/lib/billing/admin-audit";
export function POST(req:Request,ctx:RouteContext<"/api/admin/users/[id]/invite">) {
 return endpoint(req,async()=>{
   const {user}=await requirePermission("users.invite");
   const id=z.uuid().parse((await ctx.params).id);
   const audit=await startAdminAudit({adminId:user.id,affectedUserId:id,action:"user.reinvite",reason:"Resend pending staff setup invitation"});
   try {
     await requireTarget(user.id,id,"users.invite");
     const db=privilegedDb();
     const account=await db.from("billing_accounts").select("account_type").eq("owner_id",id).single();
     const {data,error}=await db.auth.admin.getUserById(id);
     if(account.error || account.data.account_type!=="staff" || error || !data.user?.email || !data.user.invited_at || data.user.email_confirmed_at)
       throw new HttpError(409,"Only pending staff invitations can be resent.");
     const sent=await db.auth.admin.inviteUserByEmail(data.user.email,{redirectTo:appUrl("/auth/callback")});
     if(sent.error || sent.data.user?.id!==id) throw new HttpError(400,"Could not resend the invitation.");
     await finishAdminAudit(audit,"success",{invitationSent:true});
     return {ok:true};
   }catch(error){await finishAdminAudit(audit,"failure");throw error;}
 });
}
