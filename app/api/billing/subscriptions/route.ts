import { authenticated, endpoint } from "@/lib/http";
import { subscriptionsFor } from "@/lib/billing/records";
export function GET(req: Request) {
  return endpoint(req, async () => subscriptionsFor((await authenticated()).user.id));
}
