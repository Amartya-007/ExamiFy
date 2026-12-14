import { z } from "zod";
import { privilegedDb } from "@/lib/db";
import { endpoint, HttpError } from "@/lib/http";
import { readJson } from "@/lib/request-body";
import { databaseFailure, hasRole, requirePermission } from "@/lib/rbac";

export function POST(req: Request) {
  return endpoint(req, async () => {
    const { user, account } = await requirePermission("analytics.view", "billing.view");
    if (!hasRole(account, "super_admin")) throw new HttpError(403, "Access denied.");
    if (!req.headers.get("content-type")?.startsWith("application/json"))
      throw new HttpError(415, "JSON is required.");
    const { paused } = z.strictObject({ paused: z.boolean() }).parse(await readJson(req));
    const { data, error } = await privilegedDb().rpc("pause_ai_provider", {
      p_actor: user.id,
      p_paused: paused,
    });
    if (error) throw databaseFailure(error);
    if (data !== paused) throw new HttpError(503, "Could not confirm AI status.");
    return { paused };
  });
}
