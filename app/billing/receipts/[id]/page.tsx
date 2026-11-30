import { notFound, redirect } from "next/navigation";
import { receiptFor } from "@/lib/billing/receipt";
import { verifiedSession } from "@/lib/http";
import AppLayout from "@/app/(app)/layout";
import { LogoMark } from "@/components/brand/Logo";
import { CopyCell, InvoiceLink, ReceiptShell } from "@/components/billing/ReceiptActions";
import { cn } from "@/lib/utils";

export const metadata = { title: "Payment receipt" };

const STATUS = {
  paid: {
    dot: "bg-success",
    badge: "bg-success-soft text-success border-success/20",
    label: "Paid",
  },
  partially_refunded: {
    dot: "bg-warning",
    badge: "bg-warning-soft text-warning border-warning/20",
    label: "Partially refunded",
  },
  refunded: {
    dot: "bg-muted-foreground",
    badge: "bg-muted text-muted-foreground border-border",
    label: "Refunded",
  },
} as const;

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <p className="mb-3 text-[11px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">
      {children}
    </p>
  );
}

export default async function ReceiptPage({ params }: PageProps<"/billing/receipts/[id]">) {
  const session = await verifiedSession({ readOnly: true });
  if (!session) redirect("/sign-in");
  const restricted = session.account.status === "suspended";
  const { id } = await params;
  const r = await receiptFor(session.user.id, id);
  if (!r) notFound();

  const tone = STATUS[r.status];

  const receipt = (
    <article className="mx-auto w-full max-w-3xl rounded-2xl border bg-card shadow-sm">
      {/* ── Receipt header ─────────────────────────────────────────────── */}
      <header className="flex flex-col gap-5 border-b p-6 sm:flex-row sm:items-start sm:justify-between sm:p-8">
        {/* Brand */}
        <div className="flex items-center gap-3">
          <LogoMark className="size-9 shrink-0" />
          <div>
            <span className="font-wordmark text-magic-flow text-[1.5rem] leading-none">
              ExamiFy
            </span>
            {r.business.websiteUrl && (
              <a
                href={r.business.websiteUrl}
                target="_blank"
                rel="noreferrer"
                className="mt-0.5 block text-xs text-muted-foreground hover:underline"
              >
                {r.business.websiteLabel}
              </a>
            )}
          </div>
        </div>

        {/* Receipt meta */}
        <div className="sm:text-right">
          <p className="text-sm font-semibold text-foreground">Payment Receipt</p>
          <p className="mt-0.5 font-mono text-xs text-muted-foreground">{r.number}</p>
          {r.dateLabel && <p className="mt-0.5 text-xs text-muted-foreground">{r.dateLabel}</p>}
        </div>
      </header>

      <div className="divide-y divide-border">
        {/* ── Payment summary ────────────────────────────────────────────── */}
        <section className="p-6 sm:p-8">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <p className="text-xs font-medium uppercase tracking-widest text-muted-foreground">
                {r.status === "paid" ? "Amount paid" : "Amount charged"}
              </p>
              <p className="mt-1 text-[2.5rem] font-bold leading-none tracking-tight">{r.total}</p>
              <p className="mt-2 text-sm text-muted-foreground">
                {r.currency}
                {r.method && <> · Paid with {r.method}</>}
              </p>
            </div>

            <div className="flex flex-col items-start gap-3 sm:items-end">
              {/* Status badge */}
              <span
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold",
                  tone.badge,
                )}
              >
                <span className={cn("size-1.5 rounded-full", tone.dot)} />
                {tone.label}
              </span>

              {/* Refund breakdown */}
              {r.refunded && r.net && (
                <div className="space-y-1 text-right text-sm">
                  <div className="flex items-baseline justify-end gap-8">
                    <span className="text-muted-foreground">Refunded</span>
                    <span className="tabular-nums">−{r.refunded}</span>
                  </div>
                  <div className="flex items-baseline justify-end gap-8 font-semibold">
                    <span>Net paid</span>
                    <span className="tabular-nums">{r.net}</span>
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* ── Billed to / Receipt details ───────────────────────────────── */}
        {(r.customer || r.dateTimeLabel || r.method) && (
          <section className="p-6 sm:p-8">
            <div className={cn("gap-8", r.customer ? "grid sm:grid-cols-2" : "")}>
              {r.customer && (
                <div>
                  <SectionLabel>Billed to</SectionLabel>
                  {r.customer.name && (
                    <p className="text-[15px] font-semibold">{r.customer.name}</p>
                  )}
                  {r.customer.email && (
                    <p className="mt-0.5 break-all text-sm text-muted-foreground">
                      {r.customer.email}
                    </p>
                  )}
                </div>
              )}

              <div>
                <SectionLabel>Receipt details</SectionLabel>
                <dl className="space-y-2 text-sm">
                  {(
                    [
                      ["Receipt number", r.number],
                      ["Payment date", r.dateTimeLabel],
                      ["Payment method", r.method],
                    ] as [string, string | null][]
                  )
                    .filter(([, v]) => v)
                    .map(([k, v]) => (
                      <div key={k} className="flex items-start justify-between gap-6">
                        <dt className="shrink-0 text-muted-foreground">{k}</dt>
                        <dd className="text-right font-medium">{v}</dd>
                      </div>
                    ))}
                </dl>
              </div>
            </div>
          </section>
        )}

        {/* ── Purchase details ──────────────────────────────────────────── */}
        <section className="p-6 sm:p-8">
          <SectionLabel>Purchase details</SectionLabel>

          {/* Table — scrollable on small screens to avoid overflow */}
          <div className="-mx-1 overflow-x-auto">
            <table className="w-full min-w-[420px] text-sm">
              <thead>
                <tr className="border-b bg-muted/40">
                  <th className="px-3 py-2.5 text-left text-xs font-medium text-muted-foreground">
                    Description
                  </th>
                  <th className="px-3 py-2.5 text-right text-xs font-medium text-muted-foreground">
                    Credits
                  </th>
                  <th className="px-3 py-2.5 text-right text-xs font-medium text-muted-foreground">
                    Qty
                  </th>
                  <th className="px-3 py-2.5 text-right text-xs font-medium text-muted-foreground">
                    Amount
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="px-3 py-4">
                    <p className="font-medium">{r.item.description}</p>
                    {r.item.detail && (
                      <p className="mt-0.5 text-xs text-muted-foreground">{r.item.detail}</p>
                    )}
                  </td>
                  <td className="px-3 py-4 text-right tabular-nums text-muted-foreground">
                    {r.item.credits == null ? "—" : r.item.credits.toLocaleString("en-IN")}
                  </td>
                  <td className="px-3 py-4 text-right tabular-nums text-muted-foreground">
                    {r.item.quantity}
                  </td>
                  <td className="px-3 py-4 text-right font-semibold tabular-nums">
                    {r.item.amount}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* Totals */}
          <div className="mt-4 space-y-1.5 border-t pt-4 text-sm">
            <div className="flex justify-between text-muted-foreground">
              <span>Total paid</span>
              <span className="tabular-nums">{r.total}</span>
            </div>
            {r.refunded && (
              <div className="flex justify-between text-muted-foreground">
                <span>Refunded</span>
                <span className="tabular-nums">−{r.refunded}</span>
              </div>
            )}
            {r.net && (
              <div className="flex justify-between border-t pt-2 font-semibold">
                <span>Net amount paid</span>
                <span className="tabular-nums">{r.net}</span>
              </div>
            )}
          </div>
        </section>

        {/* ── Transaction references ────────────────────────────────────── */}
        {(r.references.length > 0 || r.invoiceUrl) && (
          <section className="p-6 sm:p-8">
            <SectionLabel>Transaction references</SectionLabel>
            <div className="grid grid-cols-1 gap-x-8 gap-y-5 sm:grid-cols-2">
              {r.references.map(({ label, value }) => (
                <CopyCell key={label} label={label} value={value} />
              ))}
            </div>
            {r.invoiceUrl && (
              <div className="mt-5">
                <InvoiceLink href={r.invoiceUrl} />
              </div>
            )}
          </section>
        )}

        {/* ── Footer ────────────────────────────────────────────────────── */}
        <footer className="rounded-b-2xl bg-muted/30 px-6 py-5 sm:px-8">
          <p className="text-sm font-medium">Thank you for choosing {r.business.name}.</p>
          <div className="mt-1 flex flex-wrap gap-x-4 text-xs text-muted-foreground">
            {r.business.supportEmail && (
              <a href={`mailto:${r.business.supportEmail}`} className="hover:underline">
                {r.business.supportEmail}
              </a>
            )}
            {r.business.websiteUrl && (
              <a
                href={r.business.websiteUrl}
                target="_blank"
                rel="noreferrer"
                className="hover:underline"
              >
                {r.business.websiteLabel}
              </a>
            )}
          </div>
          <p className="mt-3 text-[11px] text-muted-foreground/60">
            This is a computer-generated payment receipt and does not require a signature.
          </p>
        </footer>
      </div>
    </article>
  );

  // The ReceiptShell renders the page chrome (back nav, Print, Download) outside the receipt so
  // they never appear in a printed copy. The AppLayout wraps for the sidebar and BillingProvider.
  const shell = (
    <ReceiptShell receipt={r} id={id} restricted={restricted}>
      {receipt}
    </ReceiptShell>
  );

  return restricted ? (
    <main className="mx-auto max-w-[1240px] px-4 pt-6 pb-28 sm:px-6 md:px-8 md:pt-8 lg:px-10">
      {shell}
    </main>
  ) : (
    <AppLayout>{shell}</AppLayout>
  );
}
