import Link from "next/link";
import {
  ArrowRight,
  Mail,
  MessagesSquare,
  ReceiptText,
  Fingerprint,
  CircleUserRound,
} from "lucide-react";
import PublicHero from "@/components/marketing/PublicHero";
import { supportEmail } from "@/lib/billing/config";

export const metadata = {
  title: "Contact",
  description:
    "Contact ExamiFy for help with interview practice, an account, a payment or a privacy request.",
};

const topics = [
  {
    title: "Accounts and interviews",
    icon: CircleUserRound,
    detail:
      "Include your account email, the step that failed and any error message. For an interrupted interview, include its approximate time.",
    href: "/settings",
    link: "Account settings",
  },
  {
    title: "Payments and refunds",
    icon: ReceiptText,
    detail:
      "Include your receipt number or Razorpay payment ID, the amount, currency and payment date. Tell us what you expected to see in Billing.",
    href: "/refunds",
    link: "Refunds and cancellations",
  },
  {
    title: "Privacy requests",
    icon: Fingerprint,
    detail:
      "Identify the account and the information your request concerns. For a correction or deletion request, tell us which action you would like us to take.",
    href: "/privacy",
    link: "Privacy policy",
  },
];

export default function Page() {
  const email = supportEmail();
  return (
    <>
      <PublicHero
        title="Contact ExamiFy"
        intro="For help with a practice session, a billing question or a privacy request, email our support team."
        icon={MessagesSquare}
      >
        <a
          href={`mailto:${email}`}
          className="mt-5 inline-flex min-h-11 max-w-full items-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:opacity-90"
        >
          <Mail aria-hidden="true" className="size-4 shrink-0" />
          <span className="break-all">{email}</span>
        </a>
      </PublicHero>
      <section className="mt-10">
        <h2 className="mb-5 text-2xl font-semibold tracking-tight sm:text-3xl">
          What to include in your email
        </h2>
        <div className="grid gap-4 md:grid-cols-3">
          {topics.map(({ title, icon: Icon, detail, href, link }) => (
            <section
              key={title}
              className="flex flex-col items-start rounded-2xl border bg-card p-6"
            >
              <Icon
                aria-hidden="true"
                className="mb-5 size-6 text-brand-strong"
                strokeWidth={1.6}
              />
              <h3 className="mb-2 text-xl font-semibold tracking-tight">{title}</h3>
              <p className="mb-5 flex-1 leading-relaxed text-muted-foreground">{detail}</p>
              <Link
                href={href}
                className="inline-flex min-h-10 items-center gap-1.5 text-sm font-semibold text-brand-strong hover:underline"
              >
                {link}
                <ArrowRight className="size-4" />
              </Link>
            </section>
          ))}
        </div>
      </section>
      <section className="mt-7 grid gap-3 rounded-2xl border bg-surface px-6 py-5 md:grid-cols-[1fr_2fr] md:items-baseline">
        <h2 className="text-xl font-semibold tracking-tight">Complaints and grievances</h2>
        <p className="leading-relaxed text-foreground/80">
          Email{" "}
          <a
            className="font-semibold text-brand-strong underline underline-offset-4"
            href={`mailto:${email}?subject=Formal%20complaint`}
          >
            a formal complaint
          </a>{" "}
          with a brief account of what happened and the resolution you seek. Keep passwords,
          one-time codes and full payment card details out of your message. Consumers in India can
          also contact the{" "}
          <a
            className="text-brand-strong underline underline-offset-4"
            href="https://consumerhelpline.gov.in/"
          >
            National Consumer Helpline
          </a>
          .
        </p>
      </section>
    </>
  );
}
