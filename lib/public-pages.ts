export const publicPages = ["/", "/pricing", "/privacy", "/terms", "/refunds", "/contact"];

export function publicOrigin(){
 const configured=process.env.NEXT_PUBLIC_SITE_URL || process.env.APP_URL || "https://examify.site";
 const url=new URL(configured);
 if(!["https:","http:"].includes(url.protocol) || url.username || url.password) throw new Error("Invalid public site URL");
 return url.origin;
}

export function previewSite(){
 return process.env.VERCEL_ENV==="preview" || process.env.NODE_ENV==="development";
}

export function publicVital(event:{type:"vital";url:string},current:string,allowed:boolean){
 if(!allowed)return null;
 const page=URL.parse(current);
 const source=URL.parse(event.url);
 if(!page || !source || page.pathname!=="/" || source.pathname!=="/" || page.origin!==source.origin)return null;
 return {type:event.type,url:source.origin+"/"};
}
