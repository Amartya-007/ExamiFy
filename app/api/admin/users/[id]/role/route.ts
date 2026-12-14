import { readJson } from "@/lib/request-body";
import {z} from "zod";
import {endpoint} from "@/lib/http";
import {changeAccount,requirePermission} from "@/lib/rbac";
export function PATCH(req:Request,ctx:RouteContext<"/api/admin/users/[id]/role">) {
 return endpoint(req,async()=>{
   const {user}=await requirePermission("roles.assign");
   const {role,reason}=z.strictObject({role:z.string().min(1).max(80),reason:z.string().trim().min(3).max(500)}).parse(await readJson(req));
   await changeAccount(user.id,z.uuid().parse((await ctx.params).id),"role.assign",role,reason);
   return {ok:true};
 });
}
