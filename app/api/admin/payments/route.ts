import { z } from "zod";
import { privilegedDb } from "@/lib/db";
import { endpoint } from "@/lib/http";
import { requirePermission } from "@/lib/rbac";
import { toPayment, type PaymentRow } from "@/lib/billing/records";

const query = z
  .object({
    status: z.enum(["all", "captured", "failed", "refunded", "pending"]).default("all"),
    currency: z.enum(["INR", "USD"]).optional(),
    from: z.string().refine(isCalendarDate, "Use a valid date.").optional(),
    to: z.string().refine(isCalendarDate, "Use a valid date.").optional(),
    q: z.string().max(100).optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(15),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, {
    path: ["to"],
    message: "Invalid date range.",
  });

const asDate = (value?: string) => (value ? new Date(`${value}T00:00:00.000Z`) : null);
function isCalendarDate(value: string) {
  const date = asDate(value);
  return Boolean(
    date && !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value,
  );
}

export function GET(req: Request) {
  return endpoint(req, async () => {
    await requirePermission("payments.view");
    const { status, q, page, pageSize, currency, from, to } = query.parse(
      Object.fromEntries(new URL(req.url).searchParams),
    );
    const fromAt = asDate(from)?.toISOString() ?? null;
    const toDate = asDate(to);
    if (toDate) toDate.setUTCDate(toDate.getUTCDate() + 1);
    const { data, error } = await privilegedDb().rpc("admin_payments", {
      p_status: status,
      p_q: q || null,
      p_currency: currency ?? null,
      p_from: fromAt,
      p_to: toDate?.toISOString() ?? null,
      p_limit: pageSize,
      p_offset: (page - 1) * pageSize,
    });
    if (error) throw error;
    const rows = data as (PaymentRow & { total: number | string })[];
    return { rows: rows.map(toPayment), total: Number(rows[0]?.total ?? 0), page, pageSize };
  });
}
