import Link from "next/link";
import { Fingerprint } from "lucide-react";
import LegalDoc, { type PolicySection } from "@/components/marketing/LegalDoc";

export const metadata = {
  title: "Privacy policy",
  description:
    "This policy explains what ExamiFy processes during interview practice, who receives that information and what you can manage in your account.",
};

const sections: PolicySection[] = [
  {
    id: "account",
    title: "Account and device information",
    content: (
      <p>
        We use your name, email address, optional photo, target role and preferences to provide your
        account and personalise practice. Supabase handles authentication and stores account and
        interview records. If you choose Google sign-in, Google authenticates you. Session cookies
        keep you signed in. Browser storage remembers preferences such as your theme and device
        settings.
      </p>
    ),
  },
  {
    id: "practice",
    title: "Questions, answers and feedback",
    content: (
      <p>
        We process your role, experience level and technology choices to generate interview
        questions. We store question sets, practice transcripts, scratchpad notes, scores and
        feedback so you can revisit your work. Other signed-in users can discover finalised question
        sets. Your practice transcript, notes and feedback are associated with your account and are
        not part of those shared sets.
      </p>
    ),
  },
  {
    id: "voice",
    title: "Microphone and camera",
    content: (
      <p>
        When you join a voice interview, your browser sends microphone audio through LiveKit to the
        AI provider used for that session. The interview worker has session recording disabled.
        ExamiFy retains the text transcript to generate and display your report. If you enable the
        camera preview, the video stays on your device. You can manage microphone and camera
        permissions in your browser.
      </p>
    ),
  },
  {
    id: "providers",
    title: "Service providers",
    content: (
      <ul>
        <li>
          <strong>OpenAI and Google Gemini.</strong> Depending on the feature and configuration, an
          AI provider processes interview inputs, audio or transcripts to generate questions,
          conduct the interview or produce feedback.
        </li>
        <li>
          <strong>Supabase and LiveKit.</strong> Supabase provides authentication and database
          storage. LiveKit connects participants in the live voice session.
        </li>
        <li>
          <strong>Razorpay.</strong> Razorpay processes payment credentials. ExamiFy receives
          transaction and subscription references, amounts, currency and payment or refund status to
          issue credits and receipts.
        </li>
        <li>
          <strong>Vercel.</strong> Vercel hosts the web application. Optional Speed Insights measures
          home page performance only when you turn it on. You can change your choice in the{" "}
          <Link href="/#performance-choice">home page footer</Link>. This browser remembers your choice.
        </li>
      </ul>
    ),
  },
  {
    id: "retention",
    title: "Deletion and retained records",
    content: (
      <>
        <p>
          You can download a private copy of your data in{" "}
          <Link href="/settings?tab=security">Security settings</Link>. Keep the downloaded file secure.
          You can also update your profile in <Link href="/settings">Settings</Link>, export feedback
          from an interview report and download receipts from <Link href="/billing">Billing</Link>.
          Save any copies you need before requesting account deletion in{" "}
          <Link href="/settings?tab=security">Security settings</Link>.
        </p>
        <p>
          Type DELETE in the confirmation dialog to request permanent deletion. ExamiFy checks and
          cancels known active subscriptions before deleting your account and associated practice
          records. Restricted financial records, including payment references, refunds and receipt
          snapshots, may remain for reconciliation, dispute resolution and legal obligations.
          Historical receipts may contain the name and email recorded at purchase.
        </p>
      </>
    ),
  },
  {
    id: "requests",
    title: "Privacy requests and concerns",
    content: (
      <p>
        To ask about your information, request a correction or raise a privacy concern, use the{" "}
        <Link href="/contact">contact page</Link> and identify the account concerned. We may need to
        confirm your identity before disclosing or changing personal information. Please omit
        interview transcripts and payment credentials from your initial request.
      </p>
    ),
  },
];

export default function Page() {
  return (
    <LegalDoc
      title={metadata.title}
      intro={metadata.description}
      icon={Fingerprint}
      sections={sections}
    />
  );
}
