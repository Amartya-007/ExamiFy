import {privilegedDb} from "./db";
import {requireAnyPermission,requirePermission} from "./rbac";

export type RoleRecord={id:string;name:string;description:string;system_role:boolean;active:boolean;permissions:string[];assigned:number};
export type RoleOption={id:string;name:string;assignable:boolean};
export async function roleOptions():Promise<RoleOption[]> {
 const {account}=await requireAnyPermission("users.view","employees.view","roles.assign");
 const {data,error}=await privilegedDb().from("role_directory").select("*").order("name");
 if(error) throw error;
 return (data as RoleRecord[]).map(r=>({id:r.id,name:r.name,assignable:r.active && account.permissions.includes("roles.assign") &&
    (r.id!=="super_admin" || account.role==="super_admin") && (r.id!=="admin" || ["admin","super_admin"].includes(account.role)) &&
    r.permissions.every(p=>account.permissions.includes(p))}));
}
export async function roleCatalog(){
 const {account}=await requirePermission("roles.view");
 const db=privilegedDb();
 const [roles,permissions]=await Promise.all([db.from("role_directory").select("*").order("name"),db.from("permissions").select("id,module").order("id")]);
 if(roles.error) throw roles.error;
 if(permissions.error) throw permissions.error;
 return {roles:roles.data as RoleRecord[],permissions:permissions.data as {id:string;module:string}[],account};
}
