import {notFound,redirect} from "next/navigation";
import {verifiedSession} from "./http";
import {adminNavigation} from "./admin-navigation";
export async function adminPage(path:string){
 const session=await verifiedSession({readOnly:true});
 if(!session) redirect("/sign-in");
 if(session.account.status!=="active") redirect("/account-restricted");
 if(!session.account.permissions.includes("admin.access")) notFound();
 const pages=adminNavigation(session.account.permissions);
 if(!pages.some(p=>p.href===path)) {
   if(path==="/admin" && pages[0]) redirect(pages[0].href);
   if(path!=="/admin") notFound();
 }
 return session.account;
}
