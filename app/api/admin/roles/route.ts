import { readJson } from "@/lib/request-body";
import {z} from "zod";
import {endpoint} from "@/lib/http";
import {privilegedDb} from "@/lib/db";
import {accessMutation,requirePermission} from "@/lib/rbac";
import {roleCatalog} from "@/lib/admin-roles";
export function GET(req:Request){return endpoint(req,roleCatalog);}
const fields={name:z.string().trim().min(1).max(80),description:z.string().trim().max(500),active:z.boolean(),permissions:z.array(z.string().min(1).max(100)).max(200)};
const reason=z.string().trim().min(3).max(500);
const id=z.string().min(1).max(80);
function mutate(req:Request,action:"role.create"|"role.update"|"role.delete",permission:string){
 return endpoint(req,async()=>{
  const {user}=await requirePermission(permission);
  const body=await readJson(req);
  const target=action==="role.create"?null:id.parse(body?.id);
  const input=action==="role.delete"?z.strictObject({id,reason}).parse(body):
   (action==="role.create"?z.strictObject({...fields,reason}):z.strictObject({...fields,id,reason})).parse(body);
  const values="permissions" in input?input:null;
  const result=await accessMutation(user.id,action,input.reason,null,privilegedDb().rpc("change_role",{
    p_actor:user.id,p_action:action,p_id:target,p_name:values?.name??null,p_description:values?.description??null,p_active:values?.active??null,
    p_permissions:values?.permissions??[],p_reason:input.reason
  }),{role:target,name:values?.name,permissions:values?.permissions});
  return {id:result};
 });
}
export const POST=(req:Request)=>mutate(req,"role.create","roles.create");
export const PATCH=(req:Request)=>mutate(req,"role.update","roles.update");
export const DELETE=(req:Request)=>mutate(req,"role.delete","roles.delete");
