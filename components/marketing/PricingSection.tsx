"use client";

import { useState } from "react";
import { useBrowserValue } from "@/lib/use-browser-value";
import PlanPicker, { CurrencyToggle } from "@/components/billing/PlanPicker";
import {
  SIGNUP_BONUS_CREDITS,
  interviewCost,
  localCurrency,
  type Currency,
} from "@/lib/billing/config";

/** Public pricing: same cards as the in-app payment wall; every option leads to sign-up. */
export default function PricingSection({ ctaHref }: { ctaHref: string }) {
  // The server renders INR; the browser switches to its locale's currency until the user picks one.
  const detected = useBrowserValue<Currency>(localCurrency, "INR");
  const [chosen, setCurrency] = useState<Currency | null>(null);
  const currency = chosen ?? detected;
  return (
    <div>
      <div className="mb-8 flex flex-col justify-between gap-4 md:flex-row md:items-end">
        <div>
          <h2 className="type-title max-w-xl">Pay for the interviews you take</h2>
          <p className="mt-4 max-w-lg text-[17px] text-muted-foreground">
            Start with {SIGNUP_BONUS_CREDITS} free credits, enough for two interviews. A 5-question
            interview uses {interviewCost(5)} credits.
          </p>
        </div>
        <CurrencyToggle value={currency} onChange={setCurrency} />
      </div>
      <PlanPicker
        currency={currency}
        selected={{ kind: "pack", id: "" }}
        onSelect={() => {}}
        publicHref={ctaHref}
      />
    </div>
  );
}
