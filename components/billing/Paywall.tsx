"use client";

import Link from "next/link";
import { useState } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock3,
  Loader2,
  Lock,
  RotateCcw,
  X,
  XCircle,
} from "lucide-react";

import {
  PACKS,
  PLANS,
  formatPrice,
  localCurrency,
  planName,
  type Currency,
} from "@/lib/billing/config";
import type { Balance } from "@/lib/billing/client";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import PlanPicker, { CurrencyToggle, type Selection } from "@/components/billing/PlanPicker";
import { useCheckout, type CheckoutState } from "@/components/billing/useCheckout";

export type PaywallRequest = {
  /** Credits the action needs. Omit for a plain "get credits" dialog. */
  needed?: number;
  /** What the user was trying to do, for the headline. */
  context?: string;
  /** Pre-select an option (e.g. from the billing page). */
  preselect?: Selection;
  currency?: Currency;
  resolve: (ok: boolean) => void;
};

export default function Paywall({
  request,
  balance,
  user,
  onBalance,
  onClose,
}: {
  request: PaywallRequest | null;
  balance: Balance;
  user: { name: string; email: string };
  onBalance: (b: Balance) => void;
  onClose: (ok: boolean) => void;
}) {
  const open = !!request;
  const needed = request?.needed || 0;
  const missing = Math.max(0, needed - balance.credits);
  // BillingProvider remounts this per request, so the initial values are the request's.
  const [currency, setCurrency] = useState<Currency>(() =>
    request ? request.currency || localCurrency() : "INR",
  );
  const [selected, setSelected] = useState<Selection>(() => {
    if (request?.preselect) return request.preselect;
    const pack = PACKS.find((p) => p.credits >= missing) || PACKS[1];
    return { kind: "pack", id: missing > 0 ? pack.id : "starter" };
  });
  const checkout = useCheckout({ prefill: { name: user.name, email: user.email }, onBalance });
  // The server allows one open subscription per account; say so before checkout instead of after.
  const planBlocked =
    selected.kind === "plan" && balance.plan !== "free" && balance.planStatus === "active";

  const product =
    selected.kind === "pack"
      ? PACKS.find((p) => p.id === selected.id)!
      : PLANS.find((p) => p.id === selected.id)!;
  const credits = "credits" in product ? product.credits : product.creditsPerPeriod;
  const price = formatPrice(product.price[currency], currency);
  const busy = checkout.state.step === "creating" || checkout.state.step === "verifying";
  // Release the dialog's focus trap while Razorpay handles keyboard and pointer input.
  const showStatus = !["idle", "creating", "paying"].includes(checkout.state.step);
  const succeeded = checkout.state.step === "success" && checkout.state.balance.credits >= needed;

  const close = () => {
    if (busy) return;
    onClose(
      checkout.state.step === "success" && (checkout.state.balance.credits >= needed || !needed),
    );
  };

  return (
    <DialogPrimitive.Root
      open={open && checkout.state.step !== "paying"}
      onOpenChange={(o) => !o && close()}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-[oklch(0.1_0.04_270/0.6)] backdrop-blur-sm data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        <DialogPrimitive.Content
          aria-describedby="paywall-desc"
          onInteractOutside={(e) => busy && e.preventDefault()}
          className="fixed inset-x-0 bottom-0 z-50 max-h-[94dvh] overflow-y-auto rounded-t-[28px] border bg-popover shadow-2xl outline-none data-[state=open]:animate-in data-[state=open]:slide-in-from-bottom-4 sm:inset-x-auto sm:top-1/2 sm:bottom-auto sm:left-1/2 sm:w-[calc(100%-2rem)] sm:max-w-4xl sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-[28px] sm:data-[state=open]:zoom-in-95"
        >
          <DialogPrimitive.Close
            disabled={busy}
            aria-label="Close"
            className="absolute top-4 right-4 z-10 grid size-9 cursor-pointer place-items-center rounded-full text-muted-foreground transition hover:bg-accent hover:text-foreground disabled:opacity-40"
          >
            <X className="size-4" />
          </DialogPrimitive.Close>

          {showStatus ? (
            <Status
              state={checkout.state}
              needed={needed}
              context={request?.context}
              credits={credits}
              onRetry={() => checkout.reset()}
              onDone={() => onClose(succeeded || (checkout.state.step === "success" && !needed))}
            />
          ) : (
            <div className="p-5 sm:p-8">
              <div className="pr-10">
                <DialogPrimitive.Title className="type-page">
                  {missing > 0 ? `You need ${missing} more credits` : "Get more credits"}
                </DialogPrimitive.Title>
                <DialogPrimitive.Description
                  id="paywall-desc"
                  className="mt-2 max-w-xl text-[15px] text-muted-foreground"
                >
                  {missing > 0
                    ? `${request?.context || "This interview"} uses ${needed} credits and you have ${balance.credits}. Top up once, or subscribe for a monthly allowance.`
                    : "Credits pay for interviews: 2 per question. Packs never expire."}
                </DialogPrimitive.Description>
              </div>

              {needed > 0 && (
                <div className="mt-5 max-w-md">
                  <div className="flex justify-between text-xs text-muted-foreground">
                    <span>
                      Balance{" "}
                      <span className="num font-medium text-foreground">{balance.credits}</span>
                    </span>
                    <span>
                      Needed <span className="num font-medium text-foreground">{needed}</span>
                    </span>
                  </div>
                  <div
                    className="mt-1.5 h-2 overflow-hidden rounded-full bg-muted"
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={needed}
                    aria-valuenow={Math.min(balance.credits, needed)}
                    aria-label="Credits you have toward this interview"
                  >
                    <div
                      className="h-full rounded-full bg-warning"
                      style={{ width: `${Math.min(100, (balance.credits / needed) * 100)}%` }}
                    />
                  </div>
                </div>
              )}

              <div className="mt-6 mb-4 flex items-center justify-between gap-3">
                <p className="text-sm font-medium">Choose an option</p>
                <CurrencyToggle value={currency} onChange={setCurrency} />
              </div>
              <PlanPicker
                currency={currency}
                selected={selected}
                onSelect={setSelected}
                needed={missing}
                compact
              />

              <div className="sticky bottom-0 -mx-5 mt-6 flex flex-col gap-3 border-t bg-popover/95 px-5 pt-4 pb-1 backdrop-blur sm:static sm:mx-0 sm:flex-row sm:items-center sm:justify-between sm:bg-transparent sm:px-0 sm:pb-0">
                <div className="text-sm">
                  <p>
                    <span className="font-medium">{product.name}</span>
                    {selected.kind === "plan"
                      ? ` subscription, ${credits.toLocaleString()} credits each ${(product as (typeof PLANS)[number]).interval}`
                      : `, ${credits} credits`}
                  </p>
                  <p className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Lock className="size-3" /> Secured by Razorpay. UPI, cards, netbanking and
                    wallets.{" "}
                    <Link
                      href="/refunds"
                      className="underline underline-offset-2 hover:text-foreground"
                    >
                      Refund policy
                    </Link>
                  </p>
                </div>
                {planBlocked ? (
                  <div className="flex flex-col items-start gap-1 sm:items-end">
                    <Button variant="outline" size="lg" disabled className="min-w-44">
                      {selected.id === balance.plan ? "Your current plan" : "Subscribe"}
                    </Button>
                    <p className="text-xs text-muted-foreground">
                      You&apos;re on {planName(balance.plan)}.{" "}
                      <Link
                        href="/billing"
                        className="underline underline-offset-2 hover:text-foreground"
                      >
                        Cancel it in Billing
                      </Link>{" "}
                      to switch, or buy a credit pack.
                    </p>
                  </div>
                ) : (
                  <Button
                    variant="brand"
                    size="lg"
                    disabled={busy}
                    onClick={() => checkout.start(selected.kind, selected.id, currency, credits)}
                    className="min-w-44"
                  >
                    {checkout.state.step === "creating" ? (
                      <Loader2 className="animate-spin" />
                    ) : null}
                    {selected.kind === "plan" ? `Subscribe for ${price}` : `Pay ${price}`}
                  </Button>
                )}
              </div>
            </div>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

function Status({
  state,
  needed,
  context,
  credits,
  onRetry,
  onDone,
}: {
  state: CheckoutState;
  needed: number;
  context?: string;
  credits: number;
  onRetry: () => void;
  onDone: () => void;
}) {
  const view = {
    verifying: {
      icon: <Loader2 className="size-7 animate-spin text-brand" />,
      tone: "bg-brand-soft",
      title: "Confirming your payment",
      body: "This takes a few seconds. Please keep this window open.",
    },
    success:
      state.step === "success"
        ? {
            icon: <CheckCircle2 className="size-7 text-success" />,
            tone: "bg-success-soft",
            title: `${state.added.toLocaleString()} credits added`,
            body: `Your balance is ${state.balance.credits.toLocaleString()} credits.${needed && state.balance.credits >= needed ? ` That covers ${context ? context.toLowerCase() : "this interview"}.` : ""} A receipt is in Billing.`,
          }
        : null,
    failed:
      state.step === "failed"
        ? state.beforePayment
          ? {
              icon: <AlertTriangle className="size-7 text-warning" />,
              tone: "bg-warning-soft",
              title: "Checkout couldn't start",
              body: `${state.reason} Nothing was charged.`,
            }
          : {
              icon: <XCircle className="size-7 text-destructive" />,
              tone: "bg-destructive-soft",
              title: "Payment didn't go through",
              body: `${state.reason} You haven't been charged. Try again or pick another method.`,
            }
        : null,
    cancelled: {
      icon: <AlertTriangle className="size-7 text-warning" />,
      tone: "bg-warning-soft",
      title: "Payment cancelled",
      body: "You closed the payment window, so nothing was charged.",
    },
    pending: {
      icon: <Clock3 className="size-7 text-warning" />,
      tone: "bg-warning-soft",
      title: "We're still confirming this payment",
      body:
        state.step === "pending" && state.reason
          ? `${state.reason} Check Billing for the payment status before trying again.`
          : "Check Billing for the payment status. If money left your account, wait for confirmation before trying again.",
    },
    scheduled: {
      icon: <CheckCircle2 className="size-7 text-success" />,
      tone: "bg-success-soft",
      title: "Subscription scheduled",
      body: `Your current plan runs until it ends, then this one starts${
        state.step === "scheduled" && state.startsAt
          ? ` on ${new Date(state.startsAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}`
          : ""
      }. The first charge and its credits come then. Razorpay's small card check today is refunded automatically.`,
    },
  }[state.step as "verifying" | "success" | "failed" | "cancelled" | "pending" | "scheduled"];
  if (!view) return null;

  return (
    <div
      className="flex flex-col items-center px-6 py-12 text-center sm:px-10"
      role="status"
      aria-live="polite"
    >
      <span className={cn("grid size-16 place-items-center rounded-full", view.tone)}>
        {view.icon}
      </span>
      <DialogPrimitive.Title className="type-page mt-6">{view.title}</DialogPrimitive.Title>
      <DialogPrimitive.Description className="mt-2 max-w-md text-[15px] text-muted-foreground">
        {view.body}
      </DialogPrimitive.Description>
      <div className="mt-8 flex flex-col gap-2 sm:flex-row">
        {state.step === "success" && (
          <Button variant="brand" size="lg" onClick={onDone}>
            {needed ? "Continue to interview" : "Done"} <ArrowRight />
          </Button>
        )}
        {(state.step === "failed" || state.step === "cancelled") && (
          <>
            <Button variant="brand" size="lg" onClick={onRetry}>
              <RotateCcw /> Try again
            </Button>
            <Button variant="outline" size="lg" onClick={onDone}>
              Not now
            </Button>
          </>
        )}
        {(state.step === "pending" || state.step === "scheduled") && (
          <Button size="lg" onClick={onDone}>
            Close
          </Button>
        )}
      </div>
      {state.step === "success" && <p className="sr-only">{credits} credits added</p>}
    </div>
  );
}
