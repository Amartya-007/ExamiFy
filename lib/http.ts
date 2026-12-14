import { recordRequest } from "./telemetry";
import { operations } from "./operations";
import { redirect } from "next/navigation";
import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { privilegedDb, sessionDb } from "./db";
import { appUrl } from "./env";

// Custom HTTP error with standardized error codes.
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public code = statusCode(status),
    public field?: string,
  ) {
    super(message);
  }
}

// Map HTTP status codes to application error codes.
function statusCode(status: number) {
  switch (status) {
    case 400:
      return "VALIDATION_ERROR";

    case 401:
      return "UNAUTHENTICATED";

    case 403:
      return "FORBIDDEN";

    case 404:
      return "NOT_FOUND";

    case 409:
      return "CONFLICT";

    case 429:
      return "RATE_LIMITED";

    default:
      return status >= 500 ? "INTERNAL_ERROR" : "REQUEST_FAILED";
  }
}

type AccountAccess = "normal" | "receipts" | "cancel-subscription" | "delete-account";
const suspendedAccess: ReadonlySet<AccountAccess> = new Set([
  "receipts",
  "cancel-subscription",
  "delete-account",
]);

// Read current status from the database, including when the Supabase session predates suspension.
export async function accountAuthorization(userId: string) {
  const { data, error } = await privilegedDb()
    .from("account_access")
    .select("role,status,permissions")
    .eq("owner_id", userId)
    .maybeSingle();
  if (error) throw error;
  if (
    !data ||
    (data.status !== "active" && data.status !== "suspended") ||
    (typeof data.role !== "string" || !Array.isArray(data.permissions) || !data.permissions.every((p: unknown) => typeof p === "string"))
  ) {
    throw new HttpError(503, "Account access is temporarily unavailable.");
  }
  return data as { status: "active" | "suspended"; role: string; permissions: string[] };
}

// This lower-assurance session is exclusively for the MFA challenge and setup.
export async function mfaSession(options?: { readOnly?: boolean }) {
  const db = await sessionDb(options);

  const {
    data: { user },
  } = await db.auth.getUser();

  if (!user) return null;
  const account=await accountAuthorization(user.id);
  const mandatory=operations.REQUIRE_ADMIN_MFA && account.status==="active" &&
    account.permissions.includes("admin.access");
  const enrolled=user.factors?.some(f=>f.status==="verified") ?? false;
  let challenge=mandatory;
  if(enrolled) {
    const {data,error}=await db.auth.getClaims();
    challenge=!!error || data?.claims.sub!==user.id || data.claims.aal!=="aal2";
  }
  return { db, user, account, challenge, mandatory, enrolled };
}

export async function verifiedSession(options?: { readOnly?: boolean }) {
  const session = await mfaSession(options);
  if (session?.challenge) {
    if (options?.readOnly) redirect("/auth/mfa");
    throw new HttpError(403, "Verify your authenticator code to continue.", "MFA_REQUIRED");
  }
  return session;
}

export async function authenticated(access: AccountAccess = "normal") {
  const session = await verifiedSession();
  if (!session) throw new HttpError(401, "Sign in to continue.");
  if (session.account.status === "suspended" && !suspendedAccess.has(access)) {
    throw new HttpError(403, "This account is suspended.", "ACCOUNT_SUSPENDED");
  }
  return session;
}

// Execute route handlers and standardize HTTP responses.
export async function endpoint(req: Request, run: () => Promise<unknown>) {
  const started=performance.now();
  const requestId=crypto.randomUUID();
  const response=await handleRequest(req,run);
  recordRequest(new URL(req.url).pathname,response.status,started,requestId);
  // Redirect responses from the Fetch API can have immutable headers.
  const result=new Response(response.body,response);
  result.headers.set("X-Request-Id",requestId);
  result.headers.set("Cache-Control","private, no-store");
  return result;
}

async function handleRequest(req:Request,run:()=>Promise<unknown>){
  try {
    const origin = req.headers.get("origin");

    // Non-browser callbacks do not send cookies. Cookie writes must have an exact Origin.
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method) &&
        ((origin !== null && origin !== new URL(appUrl("/")).origin) ||
         (origin === null && req.headers.has("cookie")) ||
         req.headers.get("sec-fetch-site") === "cross-site")) {
      throw new HttpError(403, "Invalid request origin.");
    }

    const value = await run();

    if (value instanceof Response) {
      return value;
    }

    return NextResponse.json(value, {
      headers: {
        "Cache-Control": "private, no-store",
      },
    });
  } catch (e) {
    const isHttpError = e instanceof HttpError;
    const isValidationError = e instanceof ZodError || e instanceof SyntaxError;

    const status = isHttpError ? e.status : isValidationError ? 400 : 500;

    const firstIssue = e instanceof ZodError ? e.issues[0] : undefined;

    const message = isHttpError
      ? e.message
      : isValidationError
        ? "Invalid request."
        : "Request failed. Try again.";

    const code = isHttpError ? e.code : isValidationError ? "VALIDATION_ERROR" : "INTERNAL_ERROR";

    const field = isHttpError ? e.field : firstIssue?.path[0]?.toString();

    return NextResponse.json(
      {
        error: {
          code,
          message,
          ...(field ? { field } : {}),
        },
      },
      { status, headers: { "Cache-Control": "private, no-store" } },
    );
  }
}
