import { operations } from "./operations";

const modules = new Set([
  "admin",
  "billing",
  "settings",
  "auth",
  "attempts",
  "interviews",
  "dashboard",
  "credits",
  "internal",
  "profile",
  "voice",
  "voice-setup",
  "search",
  "health",
]);
export function recordRequest(
  path: string,
  status: number,
  start: number,
  requestId: string,
  event = "http.request",
) {
  if (status < 400 && !operations.LOG_SUCCESSFUL_REQUESTS) return;
  const segment = path.split("/")[2];
  const severity = status >= 500 ? "error" : status >= 400 ? "warn" : "info";
  // Only bounded fields generated here may enter the log. Paths, query strings and exception messages can contain private data.
  const record = {
    timestamp: new Date().toISOString(),
    severity,
    environment: operations.environment,
    service: "web",
    module: modules.has(segment) ? segment : "application",
    event,
    requestId,
    correlationId: requestId,
    durationMs: Math.round(performance.now() - start),
    status,
    version: operations.version,
    revision: operations.revision,
  };
  console[severity](JSON.stringify(record));
}
