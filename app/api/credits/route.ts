import { privilegedDb } from "@/lib/db";
import { authenticated, endpoint } from "@/lib/http";

export function GET(req: Request) {
  return endpoint(req, async () => {
    const { db, user } = await authenticated();
    const [balance, history] = await Promise.all([
      privilegedDb().rpc("ai_credit_balance", { p_owner: user.id }),
      db
        .from("ai_credit_usage")
        .select("id,operation,state,created_at,settled_at,expires_at")
        .eq("owner_id", user.id)
        .order("created_at", { ascending: false })
        .limit(50),
    ]);
    if (balance.error) throw balance.error;
    if (history.error) throw history.error;
    return {
      available: balance.data,
      history: history.data.map(({ expires_at, state, ...entry }) => ({
        ...entry,
        state: state === "reserved" && Date.parse(expires_at) <= Date.now() ? "expired" : state,
      })),
    };
  });
}
