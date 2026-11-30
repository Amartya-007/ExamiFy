import { NextResponse } from "next/server";
import { sessionDb } from "@/lib/db";
import { appUrl } from "@/lib/env";
import { accountAuthorization } from "@/lib/http";

const headers = { "Cache-Control": "private, no-store" };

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
  if (error)
    return Response.json(
      {
        error: "Link expired or opened in another browser. Request a new link.",
      },
      { status: 400, headers },
    );
  const recovery = "redirectType" in data && data.redirectType === "recovery";
  if (!data.user) return Response.json({ error: "Sign in again." }, { status: 401, headers });
  try {
    const account = await accountAuthorization(data.user.id);
    const path =
      account.status === "suspended"
        ? "/account-restricted"
        : recovery
          ? "/auth/reset"
          : "/dashboard";
    return NextResponse.redirect(appUrl(path), { headers });
  } catch {
    return Response.json(
      { error: "Account access is temporarily unavailable." },
      { status: 503, headers },
    );
  }
}
