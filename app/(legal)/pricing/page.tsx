import Link from "next/link";
import { ArrowRight, AudioLines } from "lucide-react";
import { isAuthenticated } from "@/lib/actions/auth.action";
import { SIGNUP_BONUS_CREDITS, interviewCost } from "@/lib/billing/config";
import PublicHero from "@/components/marketing/PublicHero";
import PricingOptions from "./pricing-options";

export const metadata = {
  title: "Pricing",
  description: "Compare one-time interview credit packs and monthly or yearly Pro subscriptions.",
};

export default async function Page() {
  const signedIn = await isAuthenticated().catch(() => false);
  return (
    <>
      <PublicHero
        title="Interview practice at your pace"
        intro={`Start with ${SIGNUP_BONUS_CREDITS} free credits, enough for ${Math.floor(SIGNUP_BONUS_CREDITS / interviewCost(5))} five-question interviews. Buy a pack when you need more or choose Pro for regular practice.`}
        icon={AudioLines}
      >
        <Link
          href={signedIn ? "/dashboard" : "/sign-up"}
          className="mt-5 inline-flex min-h-11 items-center gap-2 rounded-xl bg-primary px-5 text-sm font-semibold text-primary-foreground hover:opacity-90"
        >
          {signedIn ? "Open dashboard" : "Start practising for free"}
          <ArrowRight className="size-4" />
        </Link>
      </PublicHero>
      <PricingOptions signedIn={signedIn} />
      <section className="mt-8 grid items-start gap-3 border-t pt-7 md:grid-cols-[1fr_2fr]">
        <h2 className="text-xl font-semibold tracking-tight">Payments and receipts</h2>
        <p className="leading-relaxed text-muted-foreground">
          Razorpay processes payments. Review the currency, total and renewal interval at checkout.
          You can download receipts from{" "}
          <Link className="text-brand-strong underline underline-offset-4" href="/billing">
            Billing
          </Link>
          . For a disputed charge or an interrupted interview, see{" "}
          <Link className="text-brand-strong underline underline-offset-4" href="/refunds">
            refunds and cancellations
          </Link>
          .
        </p>
      </section>
    </>
  );
}
