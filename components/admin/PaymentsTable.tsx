"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import dayjs from "dayjs";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Loader2,
  RefreshCw,
  Search,
  SearchX,
} from "lucide-react";

import { adminPayments, adminReconcile } from "@/lib/billing/client";
import { allPaymentPages } from "@/lib/billing/admin-export";
import { PACKS, PLANS, formatMinor } from "@/lib/billing/config";
import { cn } from "@/lib/utils";
import { downloadCsv } from "@/components/admin/csv";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";

const STATUSES = [
  ["all", "All"],
  ["captured", "Paid"],
  ["failed", "Failed"],
  ["refunded", "Refunded"],
  ["pending", "Pending"],
] as const;
const productName = (p: PaymentRecord) =>
  p.kind === "pack"
    ? `${PACKS.find((x) => x.id === p.productId)?.name || p.productId} pack`
    : `${PLANS.find((x) => x.id === p.productId)?.name || p.productId}`;

export default function PaymentsTable({permissions}:{permissions:string[]}) {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const status = sp.get("status") || "all";
  const q = sp.get("q") || "";
  const currency = (sp.get("currency") || "") as "INR" | "USD" | "";
  const from = sp.get("from") || "";
  const to = sp.get("to") || "";
  const page = Number(sp.get("page") || 1);
  const [data, setData] = useState<{
    rows: PaymentRecord[];
    total: number;
    page: number;
    pageSize: number;
  } | null>(null);
  const [reconciling, setReconciling] = useState(false);
  const [reconcileResult, setReconcileResult] = useState<string | null>(null);
  const [search, setSearch] = useState(q);
  const debounce = useRef<ReturnType<typeof setTimeout>>(undefined);

  const setParams = useCallback(
    (patch: Record<string, string | null>) => {
      const next = new URLSearchParams(sp.toString());
      Object.entries(patch).forEach(([k, v]) =>
        v === null || v === "" || v === "all" ? next.delete(k) : next.set(k, v),
      );
      if (!("page" in patch)) next.delete("page");
      router.replace(`${pathname}?${next}`, { scroll: false });
    },
    [pathname, router, sp],
  );

  // A new query shows the loading state at once; a slower earlier response is ignored.
  const queryKey = [status, q, currency, from, to, page].join("|");
  const [shownKey, setShownKey] = useState(queryKey);
  if (shownKey !== queryKey) {
    setShownKey(queryKey);
    setData(null);
  }
  useEffect(() => {
    let active = true;
    adminPayments({ status, q, currency: currency || undefined, from, to, page })
      .then((d) => active && setData(d))
      .catch(() => active && setData({ rows: [], total: 0, page, pageSize: 15 }));
    return () => {
      active = false;
    };
  }, [status, q, currency, from, to, page]);

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  const exportCsv = async () => {
    const rows = await allPaymentPages(adminPayments, {
      status,
      q,
      currency: currency || undefined,
      from,
      to,
    });
    downloadCsv(
      `examify-payments-${dayjs().format("YYYY-MM-DD")}.csv`,
      [
        "date",
        "user_id",
        "user_name",
        "user_email",
        "product",
        "kind",
        "credits",
        "amount",
        "net_amount",
        "currency",
        "status",
        "refunded_amount",
        "receipt_number",
        "razorpay_invoice_id",
        "razorpay_invoice_url",
        "razorpay_refunds",
        "method",
        "razorpay_payment_id",
        "razorpay_order_id",
        "razorpay_subscription_id",
      ],
      rows.map((p) => [
        p.createdAt,
        p.userId,
        p.userName,
        p.userEmail,
        p.productId,
        p.kind,
        p.credits,
        (p.amount / 100).toFixed(2),
        ((p.amount - (p.refundedAmount ?? 0)) / 100).toFixed(2),
        p.currency,
        p.status,
        ((p.refundedAmount ?? 0) / 100).toFixed(2),
        p.receiptNumber,
        p.razorpayInvoiceId,
        p.razorpayInvoiceUrl,
        p.razorpayRefunds?.map((r) => `${r.id}:${r.status}:${r.amount}:${r.createdAt}`).join("; "),
        p.method,
        p.razorpayPaymentId,
        p.razorpayOrderId,
        p.razorpaySubscriptionId,
      ]),
    );
  };
  const runReconciliation = async () => {
    setReconciling(true);
    setReconcileResult(null);
    try {
      const result = await adminReconcile(90);
      setReconcileResult(
        result.skipped ??
          `Checked ${result.paymentsSeen ?? 0} captured payments; settled ${result.paymentsSettled ?? 0}, repaired ${result.creditsRepaired ?? 0} credit grants, found ${result.paymentsUnmatched ?? 0} unmatched records${result.errors?.length ? `, ${result.errors.length} errors` : ""}.`,
      );
    } catch (error) {
      setReconcileResult(error instanceof Error ? error.message : "Reconciliation failed.");
    } finally {
      setReconciling(false);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="type-page">Payments</h1>
          <p className="mt-1.5 text-[15px] text-muted-foreground">
            {data
              ? `${data.total.toLocaleString()} transactions match these filters.`
              : "Razorpay transactions, newest first."}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {permissions.includes("billing.reconcile") && <Button variant="outline" onClick={runReconciliation} disabled={reconciling}>
            {reconciling ? <Loader2 className="animate-spin" /> : <RefreshCw />}
            Reconcile Razorpay
          </Button>}
          <Button variant="outline" onClick={exportCsv} disabled={!data?.total}>
            <Download /> Export CSV
          </Button>
        </div>
      </div>
      {reconcileResult && (
        <p
          role="status"
          className="rounded-xl border bg-card px-4 py-3 text-sm text-muted-foreground"
        >
          {reconcileResult}
        </p>
      )}

      <div className="flex flex-wrap items-end gap-3">
        <div
          role="tablist"
          aria-label="Status"
          className="flex w-full flex-wrap gap-1 border-b pb-2"
        >
          {STATUSES.map(([v, l]) => (
            <button
              key={v}
              role="tab"
              aria-selected={status === v}
              onClick={() => setParams({ status: v })}
              className={cn(
                "h-9 shrink-0 cursor-pointer rounded-lg px-3 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground",
                status === v && "bg-accent text-foreground",
              )}
            >
              {l}
            </button>
          ))}
        </div>
        <select
          aria-label="Currency"
          value={currency}
          onChange={(e) => setParams({ currency: e.target.value || null })}
          className="h-10 w-full rounded-lg border bg-background px-3 text-sm sm:w-auto"
        >
          <option value="">All currencies</option>
          <option value="INR">INR</option>
          <option value="USD">USD</option>
        </select>
        <label className="grid min-w-0 flex-1 gap-1 text-xs text-muted-foreground sm:flex-none">
          From{" "}
          <Input
            aria-label="From date"
            type="date"
            value={from}
            onChange={(e) => setParams({ from: e.target.value || null })}
            className="h-10 w-full min-w-0 sm:w-auto"
          />
        </label>
        <label className="grid min-w-0 flex-1 gap-1 text-xs text-muted-foreground sm:flex-none">
          To{" "}
          <Input
            aria-label="To date"
            type="date"
            value={to}
            onChange={(e) => setParams({ to: e.target.value || null })}
            className="h-10 w-full min-w-0 sm:w-auto"
          />
        </label>
        <div className="relative w-full sm:ml-auto sm:w-64">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              clearTimeout(debounce.current);
              debounce.current = setTimeout(() => setParams({ q: e.target.value }), 250);
            }}
            placeholder="Search user or Razorpay ID"
            aria-label="Search payments"
            className="h-10 pl-9 text-sm"
          />
        </div>
      </div>

      <div className="overflow-x-auto rounded-xl border bg-card">
        <table className="w-full min-w-[36rem] text-sm">
          <thead className="border-b bg-surface/60 text-left text-muted-foreground">
            <tr>
              <th scope="col" className="px-4 py-3 font-medium">
                Date
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                User
              </th>
              <th scope="col" className="hidden px-4 py-3 font-medium md:table-cell">
                Product
              </th>
              <th scope="col" className="hidden px-4 py-3 text-right font-medium sm:table-cell">
                Credits
              </th>
              <th scope="col" className="px-4 py-3 text-right font-medium">
                Amount
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Status
              </th>
              <th scope="col" className="hidden px-4 py-3 font-medium xl:table-cell">
                Razorpay ID
              </th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {!data
              ? Array.from({ length: 8 }).map((_, i) => (
                  <tr key={i}>
                    <td colSpan={7} className="px-4 py-3">
                      <Skeleton className="h-8" />
                    </td>
                  </tr>
                ))
              : data.rows.map((p) => (
                  <tr key={p.id} className="transition-colors hover:bg-accent/50">
                    <td className="px-4 py-3 whitespace-nowrap text-muted-foreground">
                      {dayjs(p.createdAt).format("D MMM, h:mm A")}
                    </td>
                    <td className="px-4 py-3">
                      <Link
                        href={permissions.includes("users.view") && p.userId ? `/admin/users?user=${p.userId}` : "/admin/payments"}
                        className="inline-flex min-h-6 items-center font-medium hover:underline"
                      >
                        {p.userName || p.userId}
                      </Link>
                      <span className="block max-w-[200px] truncate text-xs text-muted-foreground">
                        {p.userEmail}
                      </span>
                    </td>
                    <td className="hidden px-4 py-3 md:table-cell">
                      {productName(p)}
                      <span className="block text-xs text-muted-foreground">
                        {p.method?.toUpperCase()}
                      </span>
                    </td>
                    <td className="num hidden px-4 py-3 text-right sm:table-cell">
                      {p.credits.toLocaleString()}
                    </td>
                    <td className="num px-4 py-3 text-right font-semibold">
                      {formatMinor(p.amount, p.currency)}
                      {p.receiptNumber && (
                        <span className="block text-xs font-normal text-muted-foreground">
                          {p.receiptNumber}
                        </span>
                      )}
                      {p.razorpayInvoiceUrl && (
                        <a
                          className="block text-xs font-normal text-brand-strong underline"
                          href={p.razorpayInvoiceUrl}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Razorpay invoice
                        </a>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={cn(
                          "rounded-full px-2 py-0.5 text-xs font-medium",
                          p.status === "captured"
                            ? "bg-success-soft text-success"
                            : p.status === "failed"
                              ? "bg-destructive-soft text-destructive"
                              : "bg-warning-soft text-warning",
                        )}
                      >
                        {p.status === "captured" && (p.refundedAmount ?? 0) > 0
                          ? "Partially refunded"
                          : STATUSES.find(([v]) => v === p.status)?.[1]}
                      </span>
                      {(p.refundedAmount ?? 0) > 0 && (
                        <span className="mt-1 block text-xs text-muted-foreground">
                          {formatMinor(p.refundedAmount ?? 0, p.currency)} refunded
                        </span>
                      )}
                      {!!p.razorpayRefunds?.length && (
                        <span
                          className="block max-w-40 truncate text-xs text-muted-foreground"
                          title={p.razorpayRefunds.map((r) => `${r.id} (${r.status})`).join(", ")}
                        >
                          {p.razorpayRefunds.length} Razorpay refund
                          {p.razorpayRefunds.length === 1 ? "" : "s"}
                        </span>
                      )}
                    </td>
                    <td className="num hidden px-4 py-3 text-xs text-muted-foreground xl:table-cell">
                      {p.razorpayPaymentId || p.razorpayOrderId || "–"}
                    </td>
                  </tr>
                ))}
          </tbody>
        </table>
        {data && data.rows.length === 0 && (
          <div className="flex flex-col items-center px-6 py-14 text-center">
            <SearchX className="size-6 text-muted-foreground" />
            <p className="mt-3 font-medium">No payments match</p>
            <p className="mt-1 text-sm text-muted-foreground">Try another status or search.</p>
          </div>
        )}
      </div>

      {data && data.total > data.pageSize && (
        <nav aria-label="Pagination" className="flex items-center justify-between text-sm">
          <p className="text-muted-foreground">
            {(page - 1) * data.pageSize + 1}–{Math.min(page * data.pageSize, data.total)} of{" "}
            {data.total}
          </p>
          <div className="flex items-center gap-1">
            <Button
              variant="outline"
              size="icon-sm"
              aria-label="Previous page"
              disabled={page <= 1}
              onClick={() => setParams({ page: String(page - 1) })}
            >
              <ChevronLeft />
            </Button>
            <span className="num px-2">
              {page} / {pages}
            </span>
            <Button
              variant="outline"
              size="icon-sm"
              aria-label="Next page"
              disabled={page >= pages}
              onClick={() => setParams({ page: String(page + 1) })}
            >
              <ChevronRight />
            </Button>
          </div>
        </nav>
      )}
    </div>
  );
}
