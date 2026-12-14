import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { authCookieOptions, timedFetch } from "./lib/db";
import { contentSecurityPolicy } from "./lib/browser-security";
import { required } from "./lib/env";
import { previewSite, publicOrigin, publicPages } from "./lib/public-pages";
export async function proxy(request: NextRequest) {
  const documentRoute =
    !request.nextUrl.pathname.startsWith("/api/") && request.nextUrl.pathname !== "/auth/callback";
  const dev = process.env.NODE_ENV === "development";
  const nonce = documentRoute ? Buffer.from(crypto.randomUUID()).toString("base64") : undefined;
  const policy = nonce ? contentSecurityPolicy(nonce, dev) : undefined;
  const enforced = !dev && process.env.CSP_ENFORCE === "true";

  function forward() {
    const headers = new Headers(request.headers);
    headers.delete("x-nonce");
    headers.delete("content-security-policy");
    if (nonce && policy) {
      headers.set("x-nonce", nonce);
      // Next uses the incoming CSP header to nonce its framework-generated scripts.
      headers.set("Content-Security-Policy", policy);
    }
    const result = NextResponse.next({ request: { headers } });
    if (!publicPages.includes(request.nextUrl.pathname) || previewSite()) {
      result.headers.set("X-Robots-Tag", "noindex, nofollow");
    } else {
      const url = new URL(request.nextUrl.pathname, publicOrigin());
      result.headers.set("Link", `<${url.href}>; rel="canonical"`);
    }
    if (policy) {
      result.headers.set(
        enforced ? "Content-Security-Policy" : "Content-Security-Policy-Report-Only",
        policy,
      );
      result.headers.set("Cache-Control", "private, no-store");
    }
    return result;
  }

  let response = forward();
  if (!request.cookies.getAll().some((c) => c.name.startsWith("sb-"))) return response;
  const db = createServerClient(
    required("NEXT_PUBLIC_SUPABASE_URL"),
    required("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"),
    {
      global: { fetch: timedFetch },
      cookieOptions: authCookieOptions(),
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll(items, headers) {
          for (const { name, value } of items) request.cookies.set(name, value);
          response = forward();
          for (const { name, value, options } of items) response.cookies.set(name, value, options);
          for (const [name, value] of Object.entries(headers ?? {}))
            response.headers.set(name, value);
        },
      },
    },
  );
  await db.auth.getClaims();
  return response;
}
export const config = {
  matcher: ["/((?!_next/|_vercel/|.*\\.[^/]+$).*)"],
};
