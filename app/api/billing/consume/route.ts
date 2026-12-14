import { readJson } from "@/lib/request-body";
import { z } from "zod";
import { authenticated, endpoint } from "@/lib/http";
import { interviewCost } from "@/lib/billing/config";
import { balanceOf } from "@/lib/billing/server";

const input = z.object({
  interviewId: z.uuid(),
  questions: z.number().int().min(1).max(50),
});

/**
 * Pre-flight for "Join interview": 402 { needed, balance } when the balance is too low.
 * The charge itself happens when the voice session opens (lib/voice-session.ts reserves the
 * cost from the interview's stored questions) and is released if the interviewer never speaks,
 * so a failed or empty call is refunded automatically and nothing is charged twice.
 */
export function POST(req: Request) {
  return endpoint(req, async () => {
    const { user } = await authenticated();
    const { questions } = input.parse(await readJson(req));
    const needed = interviewCost(questions);
    const balance = await balanceOf(user.id);
    if (balance.credits < needed) {
      return Response.json(
        { message: "Not enough credits.", needed, balance: balance.credits },
        { status: 402 },
      );
    }
    return balance;
  });
}
