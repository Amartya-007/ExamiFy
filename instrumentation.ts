import { recordRequest } from "./lib/telemetry";
import { operations } from "./lib/operations";

export async function register() {
  // Validate server settings once per instance. Local builds can run without hosted providers.
  if (operations.environment === "production" && process.env.VERCEL_ENV === "production") {
    if (process.env.NEXT_RUNTIME === "nodejs") {
      const { cryptoReadiness } = await import("./lib/security/crypto");
      if (!cryptoReadiness().data.configured)
        throw new Error("Invalid server encryption configuration.");
    }
    for (const name of [
      "APP_URL",
      "NEXT_PUBLIC_SUPABASE_URL",
      "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
      "SUPABASE_SECRET_KEY",
    ]) {
      if (!process.env[name]?.trim()) throw new Error("Missing configuration: " + name);
    }
    for (const name of ["APP_URL", "NEXT_PUBLIC_SUPABASE_URL"]) {
      const url = new URL(process.env[name]!);
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.pathname !== "/" ||
        url.search ||
        url.hash
      )
        throw new Error("Invalid production origin: " + name);
    }
  }
}

export function onRequestError(_error: unknown, request: { path: string }) {
  recordRequest(request.path, 500, performance.now(), crypto.randomUUID(), "framework.error");
}
