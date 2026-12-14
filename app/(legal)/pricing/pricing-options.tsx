"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowRight, Layers3, AudioLines } from "lucide-react";
import {
  PACKS,
  PLANS,
  formatPrice,
  interviewCost,
  localCurrency,
  type Currency,
  type Plan,
} from "@/lib/billing/config";
import { useBrowserValue } from "@/lib/use-browser-value";

const toggle =
  "min-h-10 cursor-pointer rounded-lg px-3 text-sm font-semibold text-muted-foreground hover:text-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-sm";

export default function PricingOptions({ signedIn }: { signedIn: boolean }) {
  const detected = useBrowserValue<Currency>(localCurrency, "INR");
  const [chosen, setChosen] = useState<Currency | null>(null);
  const [interval, setInterval] = useState<Plan["interval"]>("month");
  const currency = chosen ?? detected;
  const plan = PLANS.find((p) => p.interval === interval)!;
  const billingHref = signedIn ? "/billing" : "/sign-up";
  return (
    <section className="mt-9 sm:mt-11" aria-labelledby="options">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="options" className="text-3xl font-semibold tracking-tight">
            Compare your options
          </h2>
          <p className="mt-1.5 text-sm text-muted-foreground">
            Each question costs {interviewCost(1)} credits. A five-question interview uses{" "}
            {interviewCost(5)}.
          </p>
        </div>
        <div
          role="group"
          aria-label="Display currency"
          className="inline-flex rounded-xl border bg-muted p-1"
        >
          {(["INR", "USD"] as const).map((c) => (
            <button
              type="button"
              key={c}
              className={toggle}
              aria-pressed={currency === c}
              onClick={() => setChosen(c)}
            >
              {c === "INR" ? "₹ INR" : "$ USD"}
            </button>
          ))}
        </div>
      </div>
      <div className="grid gap-5 md:grid-cols-[1.15fr_1fr]">
        <section className="flex flex-col rounded-3xl border bg-card p-6 sm:p-8">
          <div className="mb-2 flex items-center gap-2.5">
            <Layers3 aria-hidden="true" className="size-6 text-brand-strong" />
            <h3 className="text-2xl font-semibold tracking-tight">Credit packs</h3>
          </div>
          <p className="text-sm leading-relaxed text-muted-foreground">
            One-time purchases. Pack credits last while your account is open.
          </p>
          <dl className="mt-4 flex-1 divide-y border-y">
            {PACKS.map((pack) => (
              <div key={pack.id} className="flex flex-wrap items-center justify-between gap-2 py-4">
                <dt>
                  <span className="block text-lg font-semibold">{pack.name}</span>
                  <span className="mt-0.5 block text-sm text-muted-foreground">
                    {pack.credits} credits · {Math.floor(pack.credits / interviewCost(5))}{" "}
                    five-question{" "}
                    {pack.credits / interviewCost(5) === 1 ? "interview" : "interviews"}
                  </span>
                </dt>
                <dd className="font-display text-2xl font-semibold tracking-tight tabular-nums">
                  {formatPrice(pack.price[currency], currency)}
                </dd>
              </div>
            ))}
          </dl>
          <Link
            href={billingHref}
            className="mt-5 inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-input font-semibold hover:bg-surface"
          >
            {signedIn ? "Choose a credit pack" : "Sign up to buy a pack"}
            <ArrowRight className="size-4" />
          </Link>
        </section>
        <section className="flex flex-col rounded-3xl border border-brand/30 bg-linear-to-br from-card via-card to-brand-soft p-6 sm:p-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="flex items-center gap-2.5 text-2xl font-semibold tracking-tight">
              <AudioLines aria-hidden="true" className="size-6 text-brand-strong" />
              Pro
            </h3>
            <div
              role="group"
              aria-label="Pro billing period"
              className="inline-flex rounded-xl border bg-muted p-1"
            >
              {PLANS.map((p) => (
                <button
                  type="button"
                  key={p.id}
                  className={toggle}
                  aria-pressed={interval === p.interval}
                  onClick={() => setInterval(p.interval)}
                >
                  {p.interval === "month" ? "Monthly" : "Yearly"}
                </button>
              ))}
            </div>
          </div>
          <div aria-live="polite" aria-atomic="true" className="my-auto py-6">
            <p className="flex flex-wrap items-baseline gap-2">
              <span className="font-display text-5xl font-semibold tracking-[-0.055em] tabular-nums">
                {formatPrice(plan.price[currency], currency)}
              </span>
              <span className="text-muted-foreground">/ {interval}</span>
            </p>
            <p className="mt-4 text-lg font-semibold">
              {plan.creditsPerPeriod.toLocaleString("en-US")} credits per {interval}
            </p>
            <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
              Enough for {Math.floor(plan.creditsPerPeriod / interviewCost(5))} five-question
              interviews. Billed {interval === "month" ? "monthly" : "yearly in one payment"}.
            </p>
          </div>
          <p className="border-t pt-4 text-sm leading-relaxed text-muted-foreground">
            Renews automatically. Cancel from Billing to stop the next renewal.
          </p>
          <Link
            href={billingHref}
            className="mt-5 inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-primary font-semibold text-primary-foreground hover:opacity-90"
          >
            {signedIn ? "View Pro in Billing" : "Sign up for Pro"}
            <ArrowRight className="size-4" />
          </Link>
        </section>
      </div>
    </section>
  );
}
