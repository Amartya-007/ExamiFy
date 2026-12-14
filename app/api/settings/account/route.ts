import { readJson } from "@/lib/request-body";
import { z } from "zod";
import { deleteOwnAccount } from "@/lib/billing/account-deletion";
import { endpoint } from "@/lib/http";

export function DELETE(req: Request) {
  return endpoint(req, async () => {
    const { confirmEmail } = z.object({ confirmEmail: z.email() }).parse(await readJson(req));
    await deleteOwnAccount({ confirmEmail });
    return new Response(null, { status: 204 });
  });
}
