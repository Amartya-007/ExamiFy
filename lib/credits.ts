import { privilegedDb } from "./db";
import { HttpError } from "./http";

export async function reserveCredit(
  owner: string,
  id: string,
  operation: "questions" | "voice" | "grading",
  cost = 0,
) {
  const db = privilegedDb();
  const { data: allowed, error } = await db.rpc("reserve_ai_credit", {
    p_owner: owner,
    p_id: id,
    p_operation: operation,
    p_cost: cost,
    ...(operation === "voice" ? { p_expires_in: "35 minutes" } : {}),
  });
  if (error) throw error;
  if (!allowed) throw new HttpError(402, "No AI credits available.", "AI_CREDITS_EXHAUSTED");

  try {
    const { data: withinLimit, error } = await db.rpc("reserve_ai_use", {
      p_owner: owner,
      p_operation: operation,
    });
    if (error) throw error;
    if (!withinLimit) throw new HttpError(429, "Hourly usage limit reached. Try again next hour.");
  } catch (error) {
    await releaseCredit(id);
    throw error;
  }
}

export async function releaseCredit(id: string) {
  try {
    const { error } = await privilegedDb().rpc("settle_ai_credit", {
      p_id: id,
      p_consume: false,
    });
    if (!error) return;
  } catch {
    // An unavailable database cannot release the hold immediately.
  }
  console.error("AI credit hold could not be released. It will expire automatically.");
}
