import { NextResponse } from "next/server";
import { sessionDb } from "@/lib/db";
import { appUrl } from "@/lib/env";
import { accountAuthorization } from "@/lib/http";
import { operations } from "@/lib/operations";

const headers = { "Cache-Control": "private, no-store" };

// This callback can be opened before a session exists. Keep URLs, codes and provider errors
// out of the response, and never send the callback URL as the next page's referrer.
function failure(req: Request, status: 400 | 401 | 503) {
  const message = {
    400: "This link expired or was opened in another browser. Request a new link.",
    401: "Sign in again to continue.",
    503: "Account access is temporarily unavailable. Try again in a few minutes.",
  }[status];
  if (!req.headers.get("accept")?.includes("text/html")) {
    return Response.json({ error: message }, { status, headers });
  }
  return new Response(
    `<!doctype html><html lang="en"><head>
      <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
      <title>Sign-in interrupted · Examify</title>
      <style>main{max-width:32rem;margin:12vh auto;padding:1.5rem;font:1.1rem/1.6 system-ui,sans-serif}a{display:inline-block;padding:.75rem 1rem .75rem 0}</style>
    </head><body><main>
      <h1>Sign-in interrupted</h1><p>${message}</p>
      <a href="/sign-in">Sign in</a><a href="/forgot-password">Reset password</a><a href="/contact">Contact support</a>
    </main></body></html>`,
    {
      status,
      headers: {
        ...headers,
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
        "Referrer-Policy": "no-referrer",
        "X-Robots-Tag": "noindex, nofollow",
      },
    },
  );
}

// Completes the authentication callback flow.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  if (!code) return NextResponse.redirect(appUrl("/auth/accept-invite"), { headers });
  const db = await sessionDb();
  const flowId = url.searchParams.get("sb_flow_id");
  const { data, error } = await db.auth.exchangeCodeForSession(
    code,
    flowId ? { flowId } : undefined,
  );
  if (error) return failure(req, error.status && error.status >= 500 ? 503 : 400);
  const recovery = "redirectType" in data && data.redirectType === "recovery";
  if (!data.user) return failure(req, 401);
  try {
    const account = await accountAuthorization(data.user.id);
    const path =
      account.status === "suspended"
        ? "/account-restricted"
        : recovery
          ? data.user.factors?.some((f) => f.status === "verified") ||
            (operations.REQUIRE_ADMIN_MFA && account.permissions.includes("admin.access"))
            ? "/auth/mfa?continue=reset"
            : "/auth/reset"
          : "/dashboard";
    return NextResponse.redirect(appUrl(path), { headers });
  } catch {
    return failure(req, 503);
  }
}
