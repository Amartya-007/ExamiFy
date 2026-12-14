import Link from "next/link";
import { BookOpenText } from "lucide-react";
import LegalDoc, { type PolicySection } from "@/components/marketing/LegalDoc";
import { CREDITS_PER_QUESTION } from "@/lib/billing/config";
export const metadata = {
  title: "Terms of service",
  description:
    "These terms govern your use of ExamiFy, including your account, practice interviews, credit purchases and Pro subscriptions.",
};

const sections: PolicySection[] = [
  {
    id: "account",
    title: "Your account",
    content: (
      <>
        <p>
          By creating an account or purchasing credits, you agree to these terms. You must have the
          legal capacity to enter into this agreement. Provide accurate registration details and
          keep your sign-in credentials secure.
        </p>
        <p>
          If you believe someone else has accessed your account, secure your sign-in method and
          report the issue through our <Link href="/contact">contact page</Link>.
        </p>
      </>
    ),
  },
  {
    id: "practice",
    title: "Interview practice and AI feedback",
    content: (
      <p>
        ExamiFy generates practice questions, conducts mock interviews and produces scores and
        written feedback. AI-generated material can contain errors or reflect bias. Use feedback to
        guide your preparation and verify technical advice independently. ExamiFy does not make
        recruitment decisions or guarantee an interview, qualification or job offer.
      </p>
    ),
  },
  {
    id: "content",
    title: "Your content and acceptable use",
    content: (
      <>
        <p>
          You retain any rights you hold in the material you submit. You permit ExamiFy and its
          service providers to process that material to conduct your interviews, generate feedback
          and display your practice history. Finalised question sets may be discoverable by other
          signed-in users.
        </p>
        <p>
          Only submit material you have permission to share. Keep confidential employer information,
          personal details about others and restricted examination materials out of prompts and
          answers. You may not resell access, impersonate another person, bypass access controls or
          disrupt other users’ sessions. We may restrict access to address misuse or protect the
          service.
        </p>
      </>
    ),
  },
  {
    id: "payments",
    title: "Credits, prices and renewals",
    content: (
      <>
        <p>
          A practice interview costs {CREDITS_PER_QUESTION} credits per question. New accounts
          receive a one-time credit allowance. Purchased packs remain available while your account
          is open. Credits are for use on ExamiFy, have no cash value and cannot be transferred.
        </p>
        <p>
          Credit packs are single purchases. Pro is a recurring subscription. Authorising a Pro
          payment also authorises recurring charges at the interval shown at checkout until
          cancellation or the end of the subscription. Each successful subscription charge adds the
          credits for that period.
        </p>
        <p>
          Review the amount, currency and billing interval before authorising payment through
          Razorpay. You can download a payment receipt from <Link href="/billing">Billing</Link>.
          ExamiFy issues payment receipts rather than GST tax invoices. See{" "}
          <Link href="/pricing">pricing</Link> and the{" "}
          <Link href="/refunds">refund and cancellation policy</Link> for details.
        </p>
      </>
    ),
  },
  {
    id: "rights",
    title: "Applicable law and your rights",
    content: (
      <p>
        Indian law governs these terms, subject to any mandatory protections that apply where you
        live. You may bring a claim before a court, consumer commission or other authority with
        jurisdiction. Nothing in these terms limits a consumer right, remedy or liability that the
        law does not allow us to exclude.
      </p>
    ),
  },
  {
    id: "questions",
    title: "Questions about these terms",
    content: (
      <p>
        Use our <Link href="/contact">contact page</Link> for account or billing questions and
        complaints. The <Link href="/privacy">privacy policy</Link> explains how we handle
        information you provide when using the service.
      </p>
    ),
  },
];

export default function Page() {
  return (
    <LegalDoc
      title={metadata.title}
      intro={metadata.description}
      icon={BookOpenText}
      sections={sections}
    />
  );
}
