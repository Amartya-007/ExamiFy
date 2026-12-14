import Link from "next/link";
import { ReceiptText } from "lucide-react";
import LegalDoc, { type PolicySection } from "@/components/marketing/LegalDoc";

export const metadata = {
  title: "Refunds and cancellations",
  description:
    "Manage a Pro renewal, understand a credit adjustment or request a review of a payment.",
};

const sections: PolicySection[] = [
  {
    id: "cancel",
    title: "Cancel a Pro subscription",
    content: (
      <p>
        Open <Link href="/billing">Billing</Link>, select the relevant subscription and choose the
        cancellation option. For an active subscription, cancellation takes effect at the end of the
        paid period. A subscription that has not become active may end immediately. Check its status
        in Billing. Cancellation stops future renewals and leaves credits already issued in your
        balance. A refund for a past charge requires a separate review.
      </p>
    ),
  },
  {
    id: "review",
    title: "Request a payment review",
    content: (
      <>
        <p>
          If you were charged twice, received fewer credits than you purchased, or believe a charge
          was incorrect, contact us with your account email, payment date, amount, currency and
          Razorpay payment ID or ExamiFy receipt number. Please omit card numbers, bank passwords,
          PINs and one-time passcodes.
        </p>
        <p>
          You may also request a review of an unused credit pack or a disputed renewal. We review
          the payment record, credits delivered, account activity and applicable consumer
          protections. If the service was deficient or differed from what you purchased, you retain
          the remedies available under applicable law.
        </p>
        <p>
          <Link href="/contact">Contact ExamiFy about a payment</Link>
        </p>
      </>
    ),
  },
  {
    id: "interrupted",
    title: "Interrupted interviews",
    content: (
      <p>
        ExamiFy reserves credits when a practice session starts. If the session ends without a
        recorded response, the reservation is released back to your credit balance. This is an
        account credit adjustment. If the balance still appears incorrect, include the approximate
        time of the interview in your request.
      </p>
    ),
  },
  {
    id: "refund",
    title: "How an approved refund works",
    content: (
      <p>
        Approved monetary refunds return through Razorpay to the original payment method. The
        posting time depends on the payment method and financial institution. When a payment is
        fully refunded, ExamiFy deducts up to the credits originally issued for that payment from
        your available balance. A partial refund updates the refunded amount and leaves the credit
        balance unchanged.
      </p>
    ),
  },
  {
    id: "records",
    title: "Receipts and refund status",
    content: (
      <p>
        Use <Link href="/billing">Billing</Link> to review your payment history and receipts. If a
        refund is recorded but has not appeared on your statement, quote the original payment
        reference when following up. Keep your receipt while the issue is under review.
      </p>
    ),
  },
];

export default function Page() {
  return (
    <LegalDoc
      title={metadata.title}
      intro={metadata.description}
      icon={ReceiptText}
      sections={sections}
    />
  );
}
