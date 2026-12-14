import { readJson } from "@/lib/request-body";
import { z } from "zod";
import { privilegedDb } from "@/lib/db";
import { endpoint, HttpError } from "@/lib/http";
import { requirePermission } from "@/lib/rbac";
import { getUser,visibleUser } from "@/lib/billing/admin";

const input = z.object({
  delta: z
    .number()
    .int()
    .refine((n) => n !== 0 && Math.abs(n) <= 100_000, "Enter a non-zero amount up to 100,000."),
  note: z
    .string()
    .trim()
    .min(3)
    .max(200)
    .regex(/^[^\p{Cc}]+$/u),
  requestId: z.uuid(),
});

// Adds or removes credits. The ledger note records which admin made the change.
export function POST(req: Request, ctx: RouteContext<"/api/admin/users/[id]/credits">) {
  return endpoint(req, async () => {
    const { user: admin,account } = await requirePermission("credits.manage");
    const id = z.uuid().parse((await ctx.params).id);
    const { delta, note, requestId } = input.parse(await readJson(req));
    const { data, error } = await privilegedDb().rpc("adjust_admin_credits", {
      p_owner: id,
      p_admin: admin.id,
      p_request: requestId,
      p_delta: delta,
      p_note: note,
    });
    if (error) throw error;
    switch (data) {
      case "applied":
        break;
      case "insufficient":
        throw new HttpError(
          400,
          "That would take the balance below zero.",
          "VALIDATION_ERROR",
          "delta",
        );
      case "conflict":
        throw new HttpError(409, "This request was already used for another adjustment.");
      case "forbidden":
      case "missing":
        throw new HttpError(404, "Not found.");
      case "invalid":
        throw new HttpError(400, "Invalid adjustment.");
      default:
        throw new Error("Unexpected adjustment result.");
    }
    return visibleUser(await getUser(id),account.permissions);
  });
}
