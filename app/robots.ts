import type {MetadataRoute} from "next";
import {publicOrigin,previewSite} from "@/lib/public-pages";

export const dynamic="force-dynamic";
export default function robots():MetadataRoute.Robots{
 if(previewSite())return {rules:{userAgent:"*",disallow:"/"}};
 // Let crawlers see the noindex response header on private HTML.
 return {rules:{userAgent:"*",allow:"/",disallow:"/api/"},sitemap:publicOrigin()+"/sitemap.xml"};
}
