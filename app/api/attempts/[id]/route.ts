import { z } from "zod";
import { authenticated, endpoint, HttpError } from "@/lib/http";
import { grade } from "@/lib/practice";
import { recoverAttempt } from "@/lib/recover";
import { privilegedDb } from "@/lib/db";
type Context = { params: Promise<{ id: string }> };
// Loads a single attempt and verifies ownership.
async function attempt(ctx: Context) {
  const { db } = await authenticated();
  const id = z.uuid().parse((await ctx.params).id);
  const { data, error } = await db
    .from("attempts")
    .select(
      "id,mode,owner_id,created_at,last_activity_at,ended_at,interview_id,transcript,scratchpad,feedback(report)",
    )
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new HttpError(404, "Attempt not found.");
  return data;
}

export function PATCH(req: Request, ctx: Context) {
  return endpoint(req, async () => {
    const { user } = await authenticated();
    const id = z.uuid().parse((await ctx.params).id);
    const { scratchpad } = z
      .object({ scratchpad: z.string().max(10000) })
      .strict()
      .parse(await req.json());
    const { data, error } = await privilegedDb()
      .from("attempts")
      .update({ scratchpad })
      .eq("id", id)
      .eq("owner_id", user.id)
      .select("id,scratchpad")
      .maybeSingle();
    if (error) throw error;
    if (!data) throw new HttpError(404, "Attempt not found.");
    return { scratchpad: data.scratchpad };
  });
}
// Retrieves an attempt by id.
export function GET(req: Request, ctx: Context) {
  return endpoint(req, () => attempt(ctx));
}
// Records a response or completion update for an attempt.
export function POST(req: Request, ctx: Context) {
  return endpoint(req, async () => {
    const row = await attempt(ctx);
    if (!row.ended_at && new URL(req.url).searchParams.get("recover") === "1")
      await recoverAttempt(row.id, row.owner_id, row.last_activity_at);
    return row.mode === "practice"
      ? grade(row.id)
      : { interviewId: row.interview_id };
  });
}
