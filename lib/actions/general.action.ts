"use server";

import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { HttpError, verifiedSession } from "@/lib/http";
import { specSchema } from "@/lib/interviews";
import { grade, saveInterview } from "@/lib/practice";
import { recoverAttempt } from "@/lib/recover";
import { decryptAttemptTranscript, decryptFeedbackReport } from "@/lib/security/encrypted-fields";

async function viewer() {
  const session = await verifiedSession({ readOnly: true });
  return session?.account.status === "active" ? session : null;
}

type InterviewRow = {
  id: string;
  role: string;
  level: string;
  type: string;
  owner_id: string;
  techstack: string[];
  questions: string[];
  created_at: string;
  finalized: boolean;
};

function interview(row: InterviewRow): Interview {
  return {
    id: row.id,
    role: row.role,
    level: row.level,
    type: row.type,
    userId: row.owner_id,
    techstack: row.techstack,
    questions: row.questions,
    createdAt: row.created_at,
    finalized: row.finalized,
  };
}

export async function createInterview(params: {
  userId: string;
  role: string;
  level: string;
  type: string;
  techstack: string[];
  amount: number;
}) {
  const session = await viewer();
  if (!session || session.user.id !== params.userId)
    return { success: false as const, message: "Sign in to continue." };
  const { user } = session;
  const parsed = specSchema.safeParse({
    role: params.role,
    level: params.level,
    type: params.type,
    techstack: params.techstack,
    amount: params.amount,
  });
  if (!parsed.success)
    return {
      success: false as const,
      message: "Check the interview details and try again.",
    };
  try {
    const { id } = await saveInterview(user.id, parsed.data);
    return { success: true as const, id };
  } catch (error) {
    return {
      success: false as const,
      message:
        error instanceof HttpError ? error.message : "Could not generate questions. Try again.",
    };
  }
}

export async function getInterviewById(id: string): Promise<Interview | null> {
  const session = await viewer();
  if (!session || !z.uuid().safeParse(id).success) return null;
  const { db } = session;
  const { data, error } = await db.from("interviews").select("*").eq("id", id).maybeSingle();
  if (error) throw error;
  return data ? interview(data) : null;
}

export async function getInterviewsByUserId(userId: string): Promise<Interview[]> {
  const session = await viewer();
  if (!session || session.user.id !== userId) return [];
  const { db, user } = session;
  const { data, error } = await db
    .from("interviews")
    .select("*")
    .eq("owner_id", user.id)
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) throw error;
  return data.map(interview);
}

export async function getLatestInterviews({
  userId,
  limit = 20,
}: GetLatestInterviewsParams): Promise<Interview[]> {
  const session = await viewer();
  if (!session || session.user.id !== userId) return [];
  const { db, user } = session;
  const size = z.number().int().min(1).max(50).safeParse(limit);
  if (!size.success) return [];
  const { data, error } = await db
    .from("interviews")
    .select("*")
    .eq("finalized", true)
    .neq("owner_id", user.id)
    .order("created_at", { ascending: false })
    .limit(size.data);
  if (error) throw error;
  return data.map(interview);
}

async function feedbacks(userId: string, interviewId?: string): Promise<Feedback[]> {
  const session = await viewer();
  if (!session || session.user.id !== userId) return [];
  const { db, user } = session;
  let query = db
    .from("attempts")
    .select("id,interview_id,transcript,transcript_enc,ended_at,feedback!inner(report,report_enc)")
    .eq("owner_id", user.id)
    .eq("mode", "practice")
    .not("ended_at", "is", null);
  if (interviewId) query = query.eq("interview_id", interviewId);
  const { data, error } = await query
    .order("ended_at", { ascending: false })
    .limit(interviewId ? 1 : 100);
  if (error) throw error;
  return data.map((attempt) => {
    const feedback = Array.isArray(attempt.feedback) ? attempt.feedback[0] : attempt.feedback;
    const report = feedback
      ? decryptFeedbackReport<Record<string, unknown>>(
          attempt.id,
          user.id,
          feedback.report_enc,
          feedback.report,
        )
      : null;
    const transcript = decryptAttemptTranscript(
      attempt.id,
      user.id,
      attempt.transcript_enc,
      attempt.transcript,
    );
    return {
      ...(report ?? {}),
      id: attempt.id,
      interviewId: attempt.interview_id,
      createdAt: attempt.ended_at,
      transcript,
    } as Feedback;
  });
}

export async function getFeedbacksByUserId(userId: string): Promise<Feedback[]> {
  return feedbacks(userId);
}

export async function getFeedbackByInterviewId(
  params: GetFeedbackByInterviewIdParams,
): Promise<Feedback | null> {
  if (!z.uuid().safeParse(params.interviewId).success) return null;
  return (await feedbacks(params.userId, params.interviewId))[0] ?? null;
}

export async function createFeedback(params: CreateFeedbackParams) {
  const session = await viewer();
  if (
    !session ||
    session.user.id !== params.userId ||
    !z.uuid().safeParse(params.interviewId).success
  )
    return { success: false };
  const { db, user } = session;
  // The worker owns the canonical transcript. The legacy UI-supplied text is never graded.
  try {
    for (let retry = 0; retry < 20; retry++) {
      const { data, error } = await db
        .from("attempts")
        .select("id,ended_at,last_activity_at")
        .eq("owner_id", user.id)
        .eq("interview_id", params.interviewId)
        .eq("mode", "practice")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error || !data) return { success: false };
      if (!data.ended_at && Date.now() - Date.parse(data.last_activity_at) >= 90_000)
        await recoverAttempt(data.id, user.id, data.last_activity_at);
      if (data.ended_at) {
        const result = await grade(data.id);
        if (result.status === "ready") return { success: true, feedbackId: data.id };
        if (result.status === "empty") return { success: false };
      }
      await delay(1200);
    }
  } catch {
    return { success: false };
  }
  return { success: false };
}
