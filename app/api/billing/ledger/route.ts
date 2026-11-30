import { authenticated, endpoint } from "@/lib/http";
import { ledgerFor } from "@/lib/billing/records";

export function GET(req: Request) {
  return endpoint(req, async () => ledgerFor((await authenticated()).user.id));
}
