import LegalDoc from "@/components/marketing/LegalDoc";
import Link from "next/link";

export const metadata = { title: "Privacy policy" };

export default function Page() {
  return (
    <LegalDoc title="Privacy policy" updated="29 November 2026">
      <p>
        ExamiFy is an independent interview-practice project. This policy describes how the app
        handles your data.
      </p>
      <h2>Account and interview data</h2>
      <p>
        We use your name, email, optional profile photo, target role, technology stack and settings
        to run your account. We store interview questions, practice transcripts, scratchpad notes,
        scores and feedback so you can return to them. Signed-in users can discover finalized
        question sets. Your practice transcripts and feedback are available through your account.
      </p>
      <h2>Microphone and camera</h2>
      <p>
        Voice interviews stream your microphone audio through LiveKit to the configured AI provider.
        The app stores the transcript and uses it to generate feedback. The worker disables session
        recording. The camera preview stays on your device.
      </p>
      <h2>Service providers</h2>
      <ul>
        <li>
          Supabase supports authentication, session management and database storage. If you choose
          Google sign-in, Google authenticates your account.
        </li>
        <li>
          LiveKit carries interview audio. OpenAI or Google Gemini process voice sessions, interview
          inputs and transcripts, depending on the deployment configuration.
        </li>
        <li>
          Razorpay processes payment details. ExamiFy stores payment and subscription references,
          amounts, credits, receipt information and refund status.
        </li>
        <li>
          Vercel hosts the web app. Speed Insights collects page-performance measurements on
          supported deployments.
        </li>
      </ul>
      <h2>Account deletion and financial records</h2>
      <p>
        You can edit your profile, download your own receipts and interview feedback, and request
        account deletion from Settings. Download any copies you need before deleting the account.
        Deletion stops known recurring subscriptions before removing the account and its profile,
        interviews and practice reports. The system retains payment and refund records for
        reconciliation and support. Historical receipt snapshots can retain the name and email
        captured at purchase. Access to those records remains restricted after account deletion.
      </p>
      <h2>Contact</h2>
      <p>
        See the <Link href="/contact">project contact page</Link> for privacy and account questions.
      </p>
    </LegalDoc>
  );
}
