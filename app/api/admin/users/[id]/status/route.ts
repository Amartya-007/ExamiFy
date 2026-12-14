import { readJson } from "@/lib/request-body";
import { z } from "zod";
import { endpoint,HttpError } from "@/lib/http";
import { changeAccount,requirePermission } from "@/lib/rbac";
import { getUser,visibleUser } from "@/lib/billing/admin";
export function POST(req:Request,ctx:RouteContext<"/api/admin/users/[id]/status">) {
 return endpoint(req,async()=>{
   const {user,account}=await requirePermission("users.block");
   const id=z.uuid().parse((await ctx.params).id);
   if(id===user.id) throw new HttpError(400,"You cannot change your own status.");
   const {status,reason}=z.strictObject({status:z.enum(["active","suspended"]),reason:z.string().trim().min(3).max(500)}).parse(await readJson(req));
   await changeAccount(user.id,id,status==="active"?"user.unblock":"user.block",status,reason);
   return visibleUser(await getUser(id),account.permissions);
 });
}
