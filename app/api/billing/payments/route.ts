import { authenticated, endpoint } from "@/lib/http";
import { paymentsFor } from "@/lib/billing/records";

export function GET(req: Request) {
  return endpoint(req, async () => paymentsFor((await authenticated()).user.id));
}
