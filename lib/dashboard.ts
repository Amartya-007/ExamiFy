import { privilegedDb } from "./db";
import { decryptFeedbackReport } from "./security/encrypted-fields";

type Report = {
  totalScore: number;
  categoryScores: { name: string; score: number }[];
};

export function calculateDayStreak(practiceDays: Set<string>, now = new Date()) {
  const cursor = new Date(now);
  if (!practiceDays.has(cursor.toISOString().slice(0, 10)))
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  let streak = 0;
  while (practiceDays.has(cursor.toISOString().slice(0, 10))) {
    streak++;
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return streak;
}

// Normalizes stored feedback into a displayable report.
function reportFrom(attemptId: string, ownerId: string, feedback: unknown): Report | null {
  const item = Array.isArray(feedback) ? feedback[0] : feedback;
  if (!item || typeof item !== "object" || !("report" in item)) return null;
  const record = item as { report: unknown; report_enc?: unknown };
  return decryptFeedbackReport<Report>(attemptId, ownerId, record.report_enc, record.report);
}

// Builds dashboard presentation data for a profile owner.
type DashboardProfile = {
  name: string | null;
  target_role: string | null;
  level: string | null;
  techstack: string[] | null;
};

export async function dashboard(owner: string, profile: DashboardProfile) {
  const db = privilegedDb();
  const [{ data: sets, error: setsError }, { data: attempts, error: attemptsError }] =
    await Promise.all([
      db
        .from("interviews")
        .select("id,role,level,type,techstack,questions,created_at")
        .eq("owner_id", owner)
        .order("created_at", { ascending: false })
        .limit(100),
      db
        .from("attempts")
        .select("id,interview_id,created_at,ended_at,feedback(report,report_enc)")
        .eq("owner_id", owner)
        .eq("mode", "practice")
        .order("created_at", { ascending: false })
        .limit(500),
    ]);
  if (setsError) throw setsError;
  if (attemptsError) throw attemptsError;

  const completed = (attempts ?? []).flatMap((attempt) => {
    const report = reportFrom(attempt.id, owner, attempt.feedback);
    return attempt.ended_at && report ? [{ ...attempt, report }] : [];
  });
  const scores = completed.map(({ report }) => report.totalScore);
  const categories = [
    ["Communication Skills", "communication", "Communication"],
    ["Technical Knowledge", "technical", "Technical"],
    ["Problem Solving", "problem_solving", "Problem solving"],
    ["Cultural Fit", "role_fit", "Role fit"],
    ["Confidence and Clarity", "confidence", "Confidence"],
  ] as const;
  const skills = categories.map(([name, key, label]) => {
    const values = completed.flatMap(({ report }) =>
      report.categoryScores.filter((x) => x.name === name).map((x) => x.score),
    );
    return {
      key,
      label,
      score: values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : 0,
    };
  });
  const weakest = [...skills].sort((a, b) => a.score - b.score)[0];
  const practiceDays = new Set(completed.map(({ ended_at }) => ended_at.slice(0, 10)));
  const dayStreak = calculateDayStreak(practiceDays);
  const newestAttempt = new Map<string, (typeof attempts)[number]>();
  for (const attempt of attempts ?? [])
    if (attempt.interview_id && !newestAttempt.has(attempt.interview_id))
      newestAttempt.set(attempt.interview_id, attempt);
  const completedIds = new Set(completed.map(({ interview_id }) => interview_id));
  const pending = (sets ?? []).find((set) => !completedIds.has(set.id));
  const community = await db
    .from("interviews")
    .select("id")
    .eq("finalized", true)
    .neq("owner_id", owner)
    .limit(1)
    .maybeSingle();
  if (community.error) throw community.error;

  return {
    greetingContext: {
      firstName: (profile.name ?? "Candidate").split(" ")[0],
      targetRole: profile.target_role,
    },
    quickStart: {
      role: profile.target_role || "Software Developer",
      level: profile.level || "Junior",
      techStack: profile.techstack ?? [],
      questionCount: 5,
      estimatedMinutes: 13,
      focus: "Technical",
    },
    pendingInterview: pending
      ? {
          id: pending.id,
          role: pending.role,
          questionCount: pending.questions.length,
          status: newestAttempt.has(pending.id) ? "in_progress" : "not_started",
        }
      : null,
    progress: {
      averageScore: scores.length
        ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length)
        : 0,
      completedCount: completed.length,
      dayStreak,
      trend: completed
        .slice(0, 7)
        .reverse()
        .map(({ interview_id, ended_at, report }) => ({
          interviewId: interview_id,
          date: ended_at,
          score: report.totalScore,
        })),
    },
    skillMap: {
      skills,
      focusNext: {
        ...weakest,
        message: `Focus on ${weakest.label.toLowerCase()} next.`,
      },
    },
    recentReports: completed.slice(0, 5).map(({ interview_id, report }) => {
      const set = sets?.find(({ id }) => id === interview_id);
      return {
        id: interview_id,
        title: set?.role ?? "Interview",
        score: report.totalScore,
        focus: set?.type ?? "Mixed",
      };
    }),
    hasCommunity: !!community.data,
  };
}
