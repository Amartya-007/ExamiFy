import LegalDoc from "@/components/marketing/LegalDoc";
import { z } from "zod";

export const metadata = { title: "Contact" };

export default function Page() {
  const contact = z
    .email()
    .max(254)
    .safeParse(process.env.NEXT_PUBLIC_BILLING_SUPPORT_EMAIL?.trim());
  return (
    <LegalDoc title="Contact" updated="29 November 2026">
      <p>ExamiFy is an independent interview-practice project.</p>
      <h2>Account, privacy and billing</h2>
      {contact.success ? (
        <p>
          Email <a href={`mailto:${contact.data}`}>{contact.data}</a>.
        </p>
      ) : (
        <p>The project owner has yet to publish a support email.</p>
      )}
    </LegalDoc>
  );
}
