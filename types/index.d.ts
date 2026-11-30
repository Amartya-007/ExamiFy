interface Feedback {
  id: string;
  interviewId: string;
  totalScore: number;
  categoryScores: Array<{
    name: string;
    score: number;
    comment: string;
  }>;
  strengths: string[];
  areasForImprovement: string[];
  finalAssessment: string;
  createdAt: string;
  transcript?: { role: string; content: string }[];
}

interface Interview {
  id: string;
  role: string;
  level: string;
  questions: string[];
  techstack: string[];
  createdAt: string;
  userId: string;
  type: string;
  finalized: boolean;
}

interface CreateFeedbackParams {
  interviewId: string;
  userId: string;
  transcript: { role: string; content: string }[];
  feedbackId?: string;
}

interface User {
  providers?: string[];
  name: string;
  email: string;
  id: string;
  profileURL?: string;
  targetRole?: string;
  level?: string;
  techstack?: string[];
  onboarded?: boolean;
  role?: string;
  permissions?: string[];
  credits?: number;
  plan?: string;
  planRenewsAt?: string | null;
  planStatus?: "active" | "cancelled" | "past_due" | null;
  createdAt?: string;
  lastActiveAt?: string;
  status?: "active" | "suspended";
}
/** One row in a user's credit history. */
interface CreditTxn {
  id: string;
  userId: string;
  /** Positive = credits added, negative = credits spent. */
  delta: number;
  reason:
    | "signup_bonus"
    | "pack_purchase"
    | "plan_renewal"
    | "interview"
    | "admin_grant"
    | "refund"
    | "expiry";
  note?: string;
  balanceAfter: number;
  createdAt: string;
  interviewId?: string;
  paymentId?: string;
}
/** A Razorpay payment as recorded by the backend. */
interface PaymentRecord {
  id: string;
  userId: string;
  userName?: string;
  userEmail?: string;
  kind: "pack" | "plan";
  productId: string;
  /** Minor units (paise / cents). */
  amount: number;
  currency: "INR" | "USD";
  credits: number;
  status: "captured" | "failed" | "refunded" | "pending";
  razorpayOrderId?: string;
  razorpayPaymentId?: string;
  razorpaySubscriptionId?: string;
  method?: string;
  createdAt: string;
  /** Minor units refunded so far (0 when none). */
  refundedAmount?: number;
  /** Razorpay refund references and lifecycle state, present in admin payment history. */
  razorpayRefunds?: { id: string; amount: number; status: string; createdAt: string }[];
  /** Sequential receipt number, e.g. EXM-000123. Set once the payment is captured. */
  receiptNumber?: string;
  /** Printable receipt for this payment. */
  receiptUrl?: string;
  /** Razorpay-hosted invoice, when the provider issued one. */
  razorpayInvoiceUrl?: string;
  razorpayInvoiceId?: string;
  /** Purchase description captured when payment settled. */
  purchaseDescription?: string;
}
/** A Razorpay subscription as recorded by the backend. */
interface SubscriptionRecord {
  id: string;
  productId: string;
  currency: "INR" | "USD";
  status: "authenticated" | "active" | "pending" | "halted" | "cancelled" | "completed" | "expired";
  /** Cancelled, but still running until currentEnd. */
  cancelScheduled: boolean;
  /** A provider cancellation request is awaiting a confirmed database/provider state. */
  cancelPending?: boolean;
  currentEnd?: string;
  createdAt: string;
}

interface InterviewCardProps {
  interviewId?: string;
  userId?: string;
  role: string;
  type: string;
  techstack: string[];
  createdAt?: string;
}

interface AgentProps {
  userName: string;
  profileImage?: string;
  role?: string;
  userId?: string;
  interviewId?: string;
  feedbackId?: string;
  type: "generate" | "interview";
  questions?: string[];
}

interface RouteParams {
  params: Promise<Record<string, string>>;
  searchParams: Promise<Record<string, string>>;
}

interface GetFeedbackByInterviewIdParams {
  interviewId: string;
  userId: string;
}

interface GetLatestInterviewsParams {
  userId: string;
  limit?: number;
}

type FormType = "sign-in" | "sign-up";

interface InterviewFormProps {
  interviewId: string;
  role: string;
  level: string;
  type: string;
  techstack: string[];
  amount: number;
}

interface TechIconProps {
  techStack: string[];
}
