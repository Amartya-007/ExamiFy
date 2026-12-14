import { cryptoReadiness } from "./security/crypto";
import { privilegedDb } from "./db";
import { generateQuestions, scoreTranscript } from "./ai";
import { releaseCredit, reserveCredit } from "./credits";
import { HttpError } from "./http";
import type { InterviewSpec, Turn } from "./interviews";
import {
  decryptAttemptTranscript,
  decryptFeedbackReport,
  encryptFeedbackReport,
} from "./security/encrypted-fields";

type Setup = { attemptId: string; workerId: string };

export async function saveInterview(
  owner: string,
  spec: InterviewSpec,
  setup?: Setup,
  source: "form" | "voice" | "quick_start" | "retake" = "form",
  signal?: AbortSignal,
) {
  const db = privilegedDb();
  const id = setup?.attemptId ?? crypto.randomUUID();

  async function finalizeSetup(
    lease: Setup,
    credit: string | null,
    interview: Record<string, unknown> | null,
  ) {
    const { data, error } = await db.rpc("save_credited_voice_setup", {
      p_attempt: lease.attemptId,
      p_worker: lease.workerId,
      p_credit: credit,
      p_interview: interview,
    });
    if (error) throw error;
    if (data === "stale") throw new HttpError(409, "Voice setup session changed.");
    return data;
  }

  if (setup && (await finalizeSetup(setup, null, null)) === "existing") return { id };

  const credit = crypto.randomUUID();
  await reserveCredit(owner, credit, "questions");
  try {
    const questions = await generateQuestions(spec, { owner, credit, signal });
    const { role, level, type, techstack } = spec;
    const interview = {
      id,
      owner_id: owner,
      role,
      level,
      type,
      techstack,
      questions,
      source,
    };

    if (setup) {
      const result = await finalizeSetup(setup, credit, interview);
      if (result === "existing") await releaseCredit(credit);
      else if (result !== "saved") throw Error("Unexpected voice setup status.");
    } else {
      const { data: saved, error } = await db.rpc("save_credited_interview", {
        p_credit: credit,
        p_interview: interview,
      });
      if (error) throw error;
      if (!saved) throw Error("Interview ID already exists.");
    }
  } catch (error) {
    await releaseCredit(credit);
    throw error;
  }

  return { id };
}

// Grade a completed practice attempt and save its feedback.
export async function grade(id: string, signal?: AbortSignal) {
  const db = privilegedDb();

  // Retrieve attempt details.
  const { data: a, error } = await db
    .from("attempts")
    .select("owner_id,ended_at,mode,transcript,transcript_enc,questions")
    .eq("id", id)
    .single();

  if (error) {
    throw error;
  }

  // Ensure the practice attempt has finished.
  if (!a.ended_at || a.mode !== "practice") {
    throw new HttpError(409, "This practice attempt has not finished.");
  }

  const turns: Turn[] = decryptAttemptTranscript(id, a.owner_id, a.transcript_enc, a.transcript);

  // Skip grading if the candidate provided no responses.
  if (!turns.some((t) => t.role === "user" && t.content.trim())) {
    return { status: "empty" };
  }

  const canGrade = cryptoReadiness().data.configured;

  // Acquire a grading lease to prevent concurrent grading.
  const token = crypto.randomUUID();

  const { data: claimed, error: claimError } = canGrade
    ? await db.rpc("claim_grading", {
        p_attempt: id,
        p_token: token,
      })
    : { data: false, error: null };

  if (claimError) {
    throw claimError;
  }

  // Return existing feedback or the current processing status.
  if (!claimed) {
    const { data: report, error } = await db
      .from("feedback")
      .select("report,report_enc")
      .eq("attempt_id", id)
      .maybeSingle();

    if (error) {
      throw error;
    }

    const decryptedReport = report
      ? decryptFeedbackReport(id, a.owner_id, report.report_enc, report.report)
      : null;

    if (!decryptedReport && !canGrade)
      throw new HttpError(503, "Grading is temporarily unavailable.");
    return decryptedReport
      ? { status: "ready", report: decryptedReport }
      : { status: "processing" };
  }

  try {
    // Reserve usage and generate AI feedback.
    await reserveCredit(a.owner_id, token, "grading");

    const report = await scoreTranscript(turns, a.questions, {
      owner: a.owner_id,
      credit: token,
      signal,
    });

    const reportEnc = report ? encryptFeedbackReport(id, a.owner_id, report) : null;

    // Save the feedback and release the grading lease.
    const { data: saved, error } = await db.rpc("finish_credited_grading", {
      p_attempt: id,
      p_token: token,
      p_report: report ? {} : null,
      p_report_enc: reportEnc,
    });

    if (error) {
      throw error;
    }

    if (!saved) await releaseCredit(token);
    return saved ? { status: "ready", report } : { status: "processing" };
  } catch (error) {
    await releaseCredit(token);
    // Release the grading lease if processing fails.
    await db.rpc("finish_grading", {
      p_attempt: id,
      p_token: token,
      p_report: null,
    });

    throw error;
  }
}
