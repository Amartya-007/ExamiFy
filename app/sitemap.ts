import type {MetadataRoute} from "next";
import {publicOrigin,publicPages,previewSite} from "@/lib/public-pages";

export const dynamic="force-dynamic";
export default function sitemap():MetadataRoute.Sitemap {
  return previewSite()?[]:publicPages.map(path=>({url:new URL(path,publicOrigin()).href}));
}
