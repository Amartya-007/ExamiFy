export const adminPages=[
 {href:"/admin",label:"Overview",permissions:["analytics.view","billing.view"]},
 {href:"/admin/users",label:"Users",permissions:["users.view"],alternative:"employees.view"},
 {href:"/admin/roles",label:"Roles and permissions",permissions:["roles.view"]},
 {href:"/admin/payments",label:"Payments",permissions:["payments.view"]},
 {href:"/admin/plans",label:"Plans and pricing",permissions:["billing.view"]},
];
export function adminNavigation(permissions:readonly string[]){
 return adminPages.filter(p=>p.permissions.every(x=>permissions.includes(x)) || (p.alternative && permissions.includes(p.alternative)));
}
