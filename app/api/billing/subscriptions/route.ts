import { authenticated, endpoint } from "@/lib/http";
import { subscriptionsFor } from "@/lib/billing/records";
import { historyOptions, historyPage } from "@/lib/history";
export function GET(req: Request) {
  return endpoint(req, async () => {
    const { user } = await authenticated();
    const options = historyOptions(new URL(req.url).searchParams, 50);
    const rows = await subscriptionsFor(user.id, options.limit, options.after);
    return options.paged ? historyPage(rows, options) : rows;
  });
}
