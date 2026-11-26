import { privilegedDb } from "./db";
import { generateQuestions, scoreTranscript } from "./ai";
import { HttpError } from "./http";
import type { InterviewSpec, Turn } from "./interviews";

// Reserve AI usage against the hourly rate limit.
// Reserves usage capacity before starting a practice session.
export async function reserveUse(
  owner: string,
  operation: "questions" | "voice" | "grading",
) {
  const { data, error } = await privilegedDb().rpc("reserve_ai_use", {
    p_owner: owner,
    p_operation: operation,
  });

  if (error) {
    throw error;
  }

  if (!data) {
    throw new HttpError(
      429,
      "Hourly usage limit reached. Try again next hour.",
    );
  }
}

// Generate and save an interview set.
// Persists a practice interview and its initial state.
export async function saveInterview(
  owner: string,
  spec: InterviewSpec,
  setupId?: string,
  source: "form" | "voice" | "quick_start" | "retake" = "form",
) {
  const db = privilegedDb();

  // Reuse the existing interview when a setup session is retried.
  if (setupId) {
    const { data, error } = await db
      .from("interviews")
      .select("id")
      .eq("id", setupId)
      .eq("owner_id", owner)
      .maybeSingle();

    if (error) {
      throw error;
    }

    if (data) {
      return data;
    }
  }

  // Reserve usage and generate interview questions.
  await reserveUse(owner, "questions");

  const questions = await generateQuestions(spec);
  const id = setupId ?? crypto.randomUUID();

  // Exclude the question count from database fields.
  const { amount: _, ...fields } = spec;

  // Save the interview without overwriting an existing record.
  const { error } = await db.from("interviews").upsert(
    {
      id,
      owner_id: owner,
      ...fields,
      questions,
      source,
    },
    {
      onConflict: "id",
      ignoreDuplicates: true,
    },
  );

  if (error) {
    throw error;
  }

  return { id };
}

// Generate feedback for a completed practice attempt.
// Grades a completed practice interview.
export async function grade(id: string) {
  const db = privilegedDb();

  // Retrieve attempt details.
  const { data: a, error } = await db
    .from("attempts")
    .select("owner_id,ended_at,mode,transcript,questions")
    .eq("id", id)
    .single();

  if (error) {
    throw error;
  }

  // Ensure the practice attempt has finished.
  if (!a.ended_at || a.mode !== "practice") {
    throw new HttpError(409, "This practice attempt has not finished.");
  }

  const turns = a.transcript as Turn[];

  // Skip grading if the candidate provided no responses.
  if (!turns.some((t) => t.role === "user" && t.content.trim())) {
    return { status: "empty" };
  }

  // Acquire a grading lease to prevent concurrent grading.
  const token = crypto.randomUUID();

  const { data: claimed, error: claimError } = await db.rpc("claim_grading", {
    p_attempt: id,
    p_token: token,
  });

  if (claimError) {
    throw claimError;
  }

  // Return existing feedback or the current processing status.
  if (!claimed) {
    const { data: report, error } = await db
      .from("feedback")
      .select("report")
      .eq("attempt_id", id)
      .maybeSingle();

    if (error) {
      throw error;
    }

    return report
      ? { status: "ready", report: report.report }
      : { status: "processing" };
  }

  try {
    // Reserve usage and generate AI feedback.
    await reserveUse(a.owner_id, "grading");

    const report = await scoreTranscript(turns, a.questions);

    // Save the feedback and release the grading lease.
    const { data: saved, error } = await db.rpc("finish_grading", {
      p_attempt: id,
      p_token: token,
      p_report: report,
    });

    if (error) {
      throw error;
    }

    return saved ? { status: "ready", report } : { status: "processing" };
  } catch (error) {
    // Release the grading lease if processing fails.
    await db.rpc("finish_grading", {
      p_attempt: id,
      p_token: token,
      p_report: null,
    });

    throw error;
  }
}
