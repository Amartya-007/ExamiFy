import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { sessionDb } from "./db";
import { appUrl } from "./env";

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

// Maps application status values to HTTP status codes.
function statusCode(status: number) {
  if (status === 400) return "VALIDATION_ERROR";
  if (status === 401) return "UNAUTHENTICATED";
  if (status === 403) return "FORBIDDEN";
  if (status === 404) return "NOT_FOUND";
  if (status === 409) return "CONFLICT";
  if (status === 429) return "RATE_LIMITED";
  return status >= 500 ? "INTERNAL_ERROR" : "REQUEST_FAILED";
}
// Resolves the current authenticated database session and user.
export async function authenticated() {
  const db = await sessionDb();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) throw new HttpError(401, "Sign in to continue.");
  return { db, user };
}
// Executes a route handler and standardizes its HTTP response.
export async function endpoint(req: Request, run: () => Promise<unknown>) {
  try {
    const origin = req.headers.get("origin");
    if (
      req.method !== "GET" &&
      origin &&
      origin !== new URL(appUrl("/")).origin
    )
      throw new HttpError(403, "Invalid request origin.");
    const value = await run();
    if (value instanceof Response) return value;
    return NextResponse.json(value, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (e) {
    const bad = e instanceof ZodError || e instanceof SyntaxError;
    const status = e instanceof HttpError ? e.status : bad ? 400 : 500;
    if (status === 500)
      console.error(
        "Request failed",
        req.method,
        new URL(req.url).pathname,
        e instanceof Error ? e.name : "database error",
      );
    const firstIssue = e instanceof ZodError ? e.issues[0] : undefined;
    const message =
      e instanceof HttpError
        ? e.message
        : bad
          ? "Invalid request."
          : "Request failed. Try again.";
    const code =
      e instanceof HttpError
        ? e.code
        : bad
          ? "VALIDATION_ERROR"
          : "INTERNAL_ERROR";
    const field =
      e instanceof HttpError ? e.field : firstIssue?.path[0]?.toString();
    return NextResponse.json(
      { error: { code, message, ...(field ? { field } : {}) } },
      { status },
    );
  }
}
