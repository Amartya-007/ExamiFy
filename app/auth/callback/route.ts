import { NextResponse } from "next/server";
import { sessionDb } from "@/lib/db";
import { appUrl } from "@/lib/env";
// Completes the authentication callback flow.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  if (!code)
    return Response.json(
      { error: "Missing or expired confirmation code." },
      { status: 400 },
    );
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
      { status: 400 },
    );
  const recovery = "redirectType" in data && data.redirectType === "recovery";
  return NextResponse.redirect(
    appUrl(recovery ? "/auth/reset" : "/api/profile"),
  );
}
