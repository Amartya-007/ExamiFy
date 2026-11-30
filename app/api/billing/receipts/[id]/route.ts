import { receiptFor } from "@/lib/billing/receipt";
import { renderReceiptPdf } from "@/lib/billing/receipt-pdf";
import { authenticated, endpoint, HttpError } from "@/lib/http";
export function GET(req: Request, ctx: RouteContext<"/api/billing/receipts/[id]">) {
  return endpoint(req, async () => {
    const { id } = await ctx.params;
    const print = new URL(req.url).searchParams.get("print") === "1";
    if (!print && req.headers.get("accept")?.includes("text/html")) {
      return new Response(null, {
        status: 307,
        headers: {
          Location: `/billing/receipts/${encodeURIComponent(id)}`,
          Vary: "Accept",
          "Cache-Control": "private, no-store",
        },
      });
    }
    const { user } = await authenticated("receipts");
    const receipt = await receiptFor(user.id, id);
    if (!receipt) throw new HttpError(404, "Receipt not found.");
    return new Response(await renderReceiptPdf(receipt), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `${print ? "inline" : "attachment"}; filename="${receipt.filename}"`,
        "Cache-Control": "private, no-store",
      },
    });
  });
}
