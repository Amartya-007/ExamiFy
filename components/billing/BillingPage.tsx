"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import dayjs from "dayjs";
import { toast } from "sonner";
import {
  ArrowDownLeft,
  ArrowUpRight,
  CalendarClock,
  Coins,
  Loader2,
  ReceiptText,
  Sparkles,
} from "lucide-react";

import { cancelSubscription, getLedger, getPayments, getSubscriptions } from "@/lib/billing/client";
import {
  PLANS,
  formatMinor,
  interviewCost,
  planById,
  planName,
  type Currency,
} from "@/lib/billing/config";
import { cn } from "@/lib/utils";
import { useBilling } from "@/components/billing/BillingProvider";
import { DownloadReceipt } from "@/components/billing/DownloadReceipt";
import PlanPicker, { CurrencyToggle, type Selection } from "@/components/billing/PlanPicker";
import PageHeader from "@/components/app/PageHeader";
import RazorpayPaymentButton from "@/components/billing/RazorpayPaymentButton";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";

const REASON: Record<CreditTxn["reason"], string> = {
  signup_bonus: "Welcome credits",
  pack_purchase: "Credit pack",
  plan_renewal: "Subscription credits",
  interview: "Interview",
  admin_grant: "Added by support",
  refund: "Refund",
  expiry: "Expired",
};

export default function BillingPage() {
  const router = useRouter();
  const { balance, setBalance, openPaywall } = useBilling();
  const [ledger, setLedger] = useState<CreditTxn[] | null>(null);
  const [payments, setPayments] = useState<PaymentRecord[] | null>(null);
  const [subs, setSubs] = useState<SubscriptionRecord[] | "error" | null>(null);
  const [subscriptionRefresh, setSubscriptionRefresh] = useState(0);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [currency, setCurrency] = useState<Currency>("INR");
  const [selected, setSelected] = useState<Selection>({
    kind: "plan",
    id: "pro_month",
  });
  const [cancelling, setCancelling] = useState(false);
  const plan = planById(balance.plan);

  const load = () => {
    getLedger()
      .then(setLedger)
      .catch(() => setLedger([]));
    getPayments()
      .then(setPayments)
      .catch(() => setPayments([]));
  };
  useEffect(load, [balance.credits, balance.plan, balance.planStatus]);
  useEffect(() => {
    let current = true;
    getSubscriptions().then(
      (rows) => {
        if (current) setSubs(rows);
      },
      () => {
        if (current) setSubs("error");
      },
    );
    return () => {
      current = false;
    };
  }, [balance.credits, balance.plan, balance.planStatus, subscriptionRefresh]);
  // Cancels one subscription (default: the current plan), then refreshes the plan and the list.
  const cancel = async (id?: string) => {
    setCancelling(true);
    setCancellingId(id ?? null);
    try {
      const result = await cancelSubscription(id);
      if ("ok" in result) {
        router.replace("/account-restricted");
        router.refresh();
        return;
      }
      setBalance(result);
      load();
      setSubscriptionRefresh((n) => n + 1);
      toast.success("Subscription cancellation confirmed.");
    } catch {
      toast.error("We couldn't cancel right now. Try again.");
    } finally {
      setCancelling(false);
      setCancellingId(null);
    }
  };

  const used30 = (ledger || [])
    .filter((t) => t.delta < 0 && dayjs().diff(t.createdAt, "day") <= 30)
    .reduce((s, t) => s - t.delta, 0);

  return (
    <div className="flex flex-col gap-8">
      <PageHeader title="Billing" description="Your credits, plan and receipts." />

      {/* Summary */}
      <section className="grid gap-5 lg:grid-cols-12">
        <div className="card-magic flex flex-col justify-between gap-6 rounded-[28px] p-6 sm:p-8 lg:col-span-7">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h2 className="font-sans text-sm font-medium text-muted-foreground">
                Credit balance
              </h2>
              <p className="mt-2 flex items-baseline gap-2">
                <span className="num text-6xl font-semibold tracking-tight">
                  {balance.credits.toLocaleString()}
                </span>
                <span className="text-muted-foreground">credits</span>
              </p>
              <p className="mt-2 text-sm">
                Enough for about{" "}
                <span className="font-semibold">
                  {Math.floor(balance.credits / interviewCost(5))}
                </span>{" "}
                five-question interviews.{" "}
                <span className="text-muted-foreground">{used30} used in the last 30 days.</span>
              </p>
            </div>
            <Button variant="brand" size="lg" onClick={() => openPaywall()}>
              <Coins /> Get credits
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Interviews use {interviewCost(1)} credits per question. Pack credits never expire.
          </p>
        </div>

        <div className="flex flex-col rounded-[28px] border bg-card p-6 sm:p-8 lg:col-span-5">
          <h2 className="font-sans text-sm font-medium text-muted-foreground">Plan</h2>
          <p className="mt-2 flex items-center gap-2 text-2xl font-semibold tracking-[-0.02em]">
            {plan ? <Sparkles className="size-5 text-brand-strong" /> : null}
            {planName(balance.plan)}
            {balance.planStatus === "cancelled" && (
              <span className="rounded-full bg-warning-soft px-2 py-0.5 text-xs font-medium text-warning">
                Ends soon
              </span>
            )}
          </p>
          {plan ? (
            <>
              <p className="mt-2 text-sm text-muted-foreground">
                {plan.creditsPerPeriod.toLocaleString()} credits each {plan.interval}.{" "}
                {balance.planRenewsAt && (
                  <>
                    {balance.planStatus === "cancelled" ? "Ends" : "Renews"} on{" "}
                    <span className="font-medium text-foreground">
                      {dayjs(balance.planRenewsAt).format("D MMM YYYY")}
                    </span>
                    .
                  </>
                )}
              </p>
              <div className="mt-auto pt-6">
                {balance.planStatus !== "cancelled" ? (
                  <ConfirmCancellation
                    title="Cancel your Pro subscription?"
                    endDate={balance.planRenewsAt}
                    onConfirm={() => cancel()}
                  >
                    <Button variant="outline" disabled={cancelling}>
                      Cancel subscription
                    </Button>
                  </ConfirmCancellation>
                ) : (
                  <Button variant="brand" onClick={() => openPaywall()}>
                    Resubscribe
                  </Button>
                )}
              </div>
            </>
          ) : (
            <>
              <p className="mt-2 text-sm text-muted-foreground">
                Pay as you go with packs, or subscribe to Pro for {PLANS[0].creditsPerPeriod}{" "}
                credits a month.
              </p>
              <div className="mt-auto pt-6">
                <Button
                  variant="outline"
                  onClick={() => {
                    setSelected({ kind: "plan", id: "pro_month" });
                    document
                      .getElementById("buy")
                      ?.scrollIntoView({ behavior: "smooth", block: "start" });
                  }}
                >
                  See Pro
                </Button>
              </div>
            </>
          )}
        </div>
      </section>

      {/* Buy */}
      <section
        id="buy"
        aria-labelledby="buy-h"
        className="scroll-mt-24 rounded-[28px] border bg-card p-5 sm:p-8"
      >
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <h2 id="buy-h" className="text-xl font-semibold tracking-[-0.02em]">
            Buy credits or subscribe
          </h2>
          <CurrencyToggle value={currency} onChange={setCurrency} />
        </div>
        <PlanPicker currency={currency} selected={selected} onSelect={setSelected} />
        <div className="mt-6 flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-col gap-1">
            <p className="text-xs font-medium text-muted-foreground">Quick pay</p>
            <RazorpayPaymentButton />
          </div>
          <Button
            variant="brand"
            size="lg"
            onClick={() => openPaywall({ preselect: selected, currency })}
          >
            Continue to payment
          </Button>
        </div>
      </section>

      {/* History */}
      <section aria-labelledby="hist" className="rounded-[28px] border bg-card p-5 sm:p-8">
        <h2 id="hist" className="sr-only">
          History
        </h2>
        <Tabs defaultValue="credits">
          <TabsList className="w-full sm:w-auto">
            <TabsTrigger value="credits" className="flex-1 sm:flex-none">
              Credit history
            </TabsTrigger>
            <TabsTrigger value="receipts" className="flex-1 sm:flex-none">
              Orders and receipts
            </TabsTrigger>
            <TabsTrigger value="subscriptions" className="flex-1 sm:flex-none">
              Subscriptions
            </TabsTrigger>
          </TabsList>
          <TabsContent value="credits" className="mt-5">
            {!ledger ? (
              <RowsSkeleton />
            ) : (
              <ul className="divide-y">
                {ledger.map((t) => (
                  <li key={t.id} className="flex items-center gap-4 py-3.5">
                    <span
                      className={cn(
                        "grid size-9 shrink-0 place-items-center rounded-xl",
                        t.delta > 0
                          ? "bg-success-soft text-success"
                          : "bg-secondary text-muted-foreground",
                      )}
                    >
                      {t.delta > 0 ? (
                        <ArrowDownLeft className="size-4" />
                      ) : (
                        <ArrowUpRight className="size-4" />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium">{REASON[t.reason]}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {t.note ? `${t.note}, ` : ""}
                        {dayjs(t.createdAt).format("D MMM YYYY, h:mm A")}
                      </span>
                    </span>
                    <span className="text-right">
                      <span
                        className={cn(
                          "num block text-sm font-semibold",
                          t.delta > 0 ? "text-success" : "",
                        )}
                      >
                        {t.delta > 0 ? `+${t.delta}` : t.delta}
                      </span>
                      <span className="num block text-xs text-muted-foreground">
                        Balance {t.balanceAfter}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </TabsContent>
          <TabsContent value="receipts" className="mt-5">
            {!payments ? (
              <RowsSkeleton />
            ) : payments.length === 0 ? (
              <div className="flex flex-col items-center py-12 text-center">
                <ReceiptText className="size-6 text-muted-foreground" />
                <p className="mt-3 font-medium">No payments yet</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  Receipts for packs and subscriptions appear here.
                </p>
              </div>
            ) : (
              <ul className="divide-y">
                {payments.map((p) => {
                  const invoiceUrl = p.razorpayInvoiceUrl;
                  const receiptEligible = Boolean(p.receiptUrl);
                  const status =
                    p.status === "refunded"
                      ? "Refunded"
                      : p.status === "captured"
                        ? p.refundedAmount
                          ? "Partially refunded"
                          : "Paid"
                        : p.status === "failed"
                          ? "Failed"
                          : "Pending";
                  return (
                    <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3.5">
                      <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-brand-soft text-brand-strong">
                        {p.kind === "plan" ? (
                          <CalendarClock className="size-4" />
                        ) : (
                          <Coins className="size-4" />
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-medium">
                          {p.purchaseDescription ||
                            `${p.productId} ${p.kind === "plan" ? "subscription" : "pack"}`}
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          {p.receiptNumber ? `${p.receiptNumber}, ` : ""}
                          {dayjs(p.createdAt).format("D MMM YYYY")}, {p.credits} credits
                          {p.method ? `, ${p.method.toUpperCase()}` : ""}
                          {p.razorpayInvoiceId ? `, invoice ${p.razorpayInvoiceId}` : ""}
                          {p.refundedAmount
                            ? `, ${formatMinor(p.refundedAmount, p.currency)} refunded`
                            : ""}
                        </span>
                      </span>
                      <span
                        className={cn(
                          "rounded-full px-2 py-0.5 text-xs font-medium",
                          p.status === "captured" && !p.refundedAmount
                            ? "bg-success-soft text-success"
                            : p.status === "failed"
                              ? "bg-destructive-soft text-destructive"
                              : "bg-warning-soft text-warning",
                        )}
                      >
                        {status}
                      </span>
                      <span className="num w-20 text-right text-sm font-semibold">
                        {formatMinor(p.amount, p.currency)}
                      </span>
                      {receiptEligible && (
                        <>
                          <Button variant="outline" size="sm" asChild>
                            <a href={p.receiptUrl}>View receipt</a>
                          </Button>
                          <DownloadReceipt
                            id={p.id}
                            filename={`Examify-Receipt-${(p.receiptNumber ?? p.id).replace(/[^a-zA-Z0-9_-]/g, "_")}.pdf`}
                          />
                        </>
                      )}
                      {invoiceUrl && (
                        <Button variant="ghost" size="sm" asChild>
                          <a href={invoiceUrl} target="_blank" rel="noreferrer">
                            Razorpay invoice
                          </a>
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </TabsContent>
          <TabsContent value="subscriptions" className="mt-5">
            {subs === "error" ? (
              <div className="flex flex-col items-center gap-3 py-12 text-center" role="alert">
                <p>We couldn’t load your subscription history.</p>
                <Button
                  variant="outline"
                  onClick={() => {
                    setSubs(null);
                    setSubscriptionRefresh((n) => n + 1);
                  }}
                >
                  Try again
                </Button>
              </div>
            ) : !subs ? (
              <RowsSkeleton />
            ) : subs.length === 0 ? (
              <div className="flex flex-col items-center py-12 text-center">
                <CalendarClock className="size-6 text-muted-foreground" />
                <p className="mt-3 font-medium">No subscriptions yet</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  Your Pro subscriptions appear here, and you can cancel any of them.
                </p>
              </div>
            ) : (
              <ul className="divide-y">
                {subs.map((s) => {
                  const live = ["active", "pending", "halted", "authenticated"].includes(s.status);
                  const label =
                    s.status === "halted"
                      ? "Payment failed"
                      : s.status === "pending"
                        ? "Payment retrying"
                        : s.status === "authenticated"
                          ? "Starts soon"
                          : live
                            ? s.cancelScheduled
                              ? "Ends soon"
                              : "Active"
                            : "Ended";
                  return (
                    <li key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3.5">
                      <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-brand-soft text-brand-strong">
                        <CalendarClock className="size-4" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-medium">
                          {planName(s.productId)} ({planById(s.productId)?.interval}ly),{" "}
                          {s.currency}
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          Started {dayjs(s.createdAt).format("D MMM YYYY")}
                          {s.currentEnd && live
                            ? `, ${s.cancelScheduled ? "ends" : "renews"} ${dayjs(s.currentEnd).format("D MMM YYYY")}`
                            : ""}
                        </span>
                      </span>
                      <span
                        className={cn(
                          "rounded-full px-2 py-0.5 text-xs font-medium",
                          label === "Active"
                            ? "bg-success-soft text-success"
                            : label === "Ended"
                              ? "bg-secondary text-muted-foreground"
                              : "bg-warning-soft text-warning",
                        )}
                      >
                        {label}
                      </span>
                      {live && !s.cancelScheduled && (
                        <ConfirmCancellation
                          title={`Cancel your ${planName(s.productId)} subscription (${s.currency})?`}
                          endDate={s.currentEnd}
                          immediate={s.status !== "active"}
                          onConfirm={() => cancel(s.id)}
                        >
                          <Button variant="outline" size="sm" disabled={cancelling}>
                            {cancellingId === s.id && <Loader2 className="animate-spin" />} Cancel
                          </Button>
                        </ConfirmCancellation>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </TabsContent>
        </Tabs>{" "}
      </section>
    </div>
  );
}

function ConfirmCancellation({
  title,
  endDate,
  immediate = false,
  onConfirm,
  children,
}: {
  title: string;
  endDate?: string | null;
  immediate?: boolean;
  onConfirm: () => void;
  children: React.ReactElement;
}) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>{children}</AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription>
          {immediate
            ? "This subscription will end immediately."
            : `You can use Pro until ${endDate ? dayjs(endDate).format("D MMM YYYY") : "the end of your paid period"}.`}{" "}
          You won’t be charged again for this subscription.
        </AlertDialogDescription>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep subscription</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>Cancel subscription</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function RowsSkeleton() {
  return (
    <div className="flex flex-col gap-3">
      {Array.from({ length: 4 }).map((_, i) => (
        <Skeleton key={i} className="h-12 rounded-xl" />
      ))}
    </div>
  );
}
