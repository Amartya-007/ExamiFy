"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import dayjs from "dayjs";
import {
  AlertCircle,
  CreditCard,
  X,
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

type PaymentsResponse = Awaited<ReturnType<typeof adminPayments>>;
type PaymentRecord = PaymentsResponse["rows"][number];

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
  const rawStatus = sp.get("status");
  const status = STATUSES.find(([value]) => value === rawStatus)?.[0] ?? "all";
  const q = sp.get("q") || "";
  const rawCurrency = sp.get("currency");
  const currency = rawCurrency === "INR" || rawCurrency === "USD" ? rawCurrency : "";
  const from = sp.get("from") || "";
  const to = sp.get("to") || "";
  const rawPage = Number(sp.get("page") || 1);
  const page = Number.isSafeInteger(rawPage) && rawPage > 0 ? rawPage : 1;
  const [result, setResult] = useState<{ key: string; data: PaymentsResponse | null; error: boolean } | null>(null);
  const [revision, setRevision] = useState(0);
  const [reconciling, setReconciling] = useState(false);
  const [reconcileResult, setReconcileResult] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState(false);
  const [search, setSearch] = useState(q);
  const [previousQ, setPreviousQ] = useState(q);
  const debounce = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const exportLock = useRef(false);
  const reconcileLock = useRef(false);
  const url = sp.toString();
  const pendingUrl = useRef(url);
  useEffect(() => { pendingUrl.current = url; }, [url]);
  useEffect(() => () => clearTimeout(debounce.current), []);
  if (previousQ !== q) {
    setPreviousQ(q);
    setSearch(q);
  }

  const setParams = useCallback((patch: Record<string, string | null>) => {
    const next = new URLSearchParams(pendingUrl.current);
    Object.entries(patch).forEach(([k, v]) => {
      if (v === null || v === "" || (k === "status" && v === "all")) next.delete(k);
      else next.set(k, v);
    });
    if (!("page" in patch)) next.delete("page");
    pendingUrl.current = next.toString();
    router.replace(`${pathname}${next.size ? `?${next}` : ""}`, { scroll: false });
  }, [pathname, router]);

  const invalidDates = Boolean(from && to && from > to);
  const queryKey = JSON.stringify([status, q, currency, from, to, page, revision]);
  const current = result?.key === queryKey ? result : null;
  const data = current?.data ?? null;
  const loading = !current && !invalidDates;
  const failed = current?.error ?? false;
  const hasFilters = status !== "all" || !!(q || currency || from || to || search);
  const refresh = () => setRevision((value) => value + 1);
  const resetFilters = () => {
    clearTimeout(debounce.current);
    setSearch("");
    setParams({ status: null, q: null, currency: null, from: null, to: null, page: null });
  };

  useEffect(() => {
    if (invalidDates) return;
    let active = true;
    adminPayments({ status, q, currency: currency || undefined, from, to, page })
      .then((data) => { if (active) setResult({ key: queryKey, data, error: false }); })
      .catch(() => { if (active) setResult({ key: queryKey, data: null, error: true }); });
    return () => { active = false; };
  }, [status, q, currency, from, to, page, queryKey, invalidDates]);

  const pages = data ? Math.max(1, Math.ceil(data.total / Math.max(1, data.pageSize))) : 1;
  useEffect(() => {
    if (data && page > pages) setParams({ page: String(pages) });
  }, [data, page, pages, setParams]);

  const exportCsv = async () => {
    if (exportLock.current || loading || invalidDates || !data?.total) return;
    exportLock.current = true;
    setExporting(true);
    setExportError(false);
    try {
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
    } catch {
      setExportError(true);
    } finally {
      exportLock.current = false;
      setExporting(false);
    }
  };
  const runReconciliation = async () => {
    if (reconcileLock.current || !permissions.includes("billing.reconcile")) return;
    reconcileLock.current = true;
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
      reconcileLock.current = false;
      setReconciling(false);
      refresh();
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="mb-2 flex items-center gap-2 text-xs font-medium text-muted-foreground"><CreditCard className="size-4" /> Billing / Transactions</div>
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
          <Button variant="outline" onClick={refresh} disabled={loading || invalidDates} aria-label="Refresh payments">
            <RefreshCw className={cn(loading && "animate-spin motion-reduce:animate-none")} /> Refresh
          </Button>
          <Button onClick={exportCsv} disabled={!data?.total || exporting || loading}>
            {exporting ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : <Download />} {exporting ? "Exporting…" : "Export CSV"}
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

      {exportError && <p role="alert" className="rounded-xl border border-destructive/30 bg-card p-3 text-sm text-destructive">CSV export failed. Please try again.</p>}
      <div className="flex flex-wrap items-end gap-3 rounded-2xl border bg-card p-4 shadow-sm">
        <div
          role="group"
          aria-label="Status"
          className="flex w-full flex-wrap gap-1 rounded-xl bg-muted/50 p-1"
        >
          {STATUSES.map(([v, l]) => (
            <button
              key={v}
              aria-pressed={status === v}
              onClick={() => setParams({ status: v })}
              className={cn(
                "h-9 shrink-0 cursor-pointer rounded-lg px-3 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground",
                status === v && "bg-background text-foreground shadow-sm",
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
              const value = e.target.value;
              debounce.current = setTimeout(() => setParams({ q: value.trim() }), 300);
            }}
            placeholder="Search user or Razorpay ID"
            aria-label="Search payments"
            className="h-10 pl-9 text-sm"
          />
        </div>
        {hasFilters && <Button variant="outline" onClick={resetFilters}><X /> Clear filters</Button>}
      </div>

      {invalidDates && <p role="alert" className="text-sm text-destructive">The start date must be on or before the end date.</p>}
      {failed && <div role="alert" className="flex items-center gap-3 rounded-xl border bg-card p-4 text-sm"><AlertCircle className="size-5 text-destructive" /><span className="flex-1">Unable to load payments.</span><Button variant="outline" onClick={refresh}>Try again</Button></div>}
      {!invalidDates && !failed && <div aria-busy={loading} className="overflow-x-auto rounded-2xl border bg-card shadow-sm">
        <div className="flex items-center justify-between border-b px-4 py-4"><h2 className="font-semibold">Transaction history</h2><span role="status" className="text-xs text-muted-foreground">{loading ? "Loading…" : `${data?.total.toLocaleString() ?? 0} results`}</span></div>
        <table className="w-full min-w-[64rem] text-sm">
          <thead className="border-b bg-surface/60 text-left text-muted-foreground">
            <tr>
              <th scope="col" className="px-4 py-3 font-medium">
                Date
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                User
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Product
              </th>
              <th scope="col" className="px-4 py-3 text-right font-medium">
                Credits
              </th>
              <th scope="col" className="px-4 py-3 text-right font-medium">
                Amount
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Status
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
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
                      {dayjs(p.createdAt).format("D MMM YYYY")}
                      <span className="block text-xs">{dayjs(p.createdAt).format("h:mm A")}</span>
                    </td>
                    <td className="px-4 py-3">
                      {permissions.includes("users.view") && p.userId ? (
                        <Link href={`/admin/users?user=${encodeURIComponent(p.userId)}`} className="font-medium hover:underline">
                          {p.userName || p.userId}
                        </Link>
                      ) : <span className="font-medium">{p.userName || p.userId || "Deleted account"}</span>}
                      <span className="block max-w-[200px] truncate text-xs text-muted-foreground">
                        {p.userEmail}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      {productName(p)}
                      <span className="block text-xs text-muted-foreground">
                        {p.method?.toUpperCase()}
                      </span>
                    </td>
                    <td className="num px-4 py-3 text-right">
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
                          p.status === "captured" && !(p.refundedAmount ?? 0)
                            ? "bg-success-soft text-success"
                            : p.status === "failed"
                              ? "bg-destructive-soft text-destructive"
                              : "bg-warning-soft text-warning",
                        )}
                      >
                        {p.status === "captured" && (p.refundedAmount ?? 0) > 0
                          ? "Partially refunded"
                          : (STATUSES.find(([v]) => v === p.status)?.[1] ?? p.status)}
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
                    <td className="num px-4 py-3 text-xs text-muted-foreground">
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
      </div>}

      {data && data.total > data.pageSize && page <= pages && (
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
