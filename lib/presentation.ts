import type { Turn } from "./interviews";

// Skill identifiers and display labels, in report order.
const skillKeys = [
  "communication",
  "technical",
  "problem_solving",
  "role_fit",
  "confidence",
] as const;

const skillLabels = [
  "Communication",
  "Technical",
  "Problem solving",
  "Role fit",
  "Confidence",
] as const;

// Estimated interview length in minutes for a question count.
export function estimatedMinutes(questionCount: number) {
  return Math.ceil(questionCount * 2.6);
}

// Maps an overall score to a presentation band.
function scoreBand(score: number) {
  return score >= 80
    ? "Excellent"
    : score >= 70
      ? "Strong"
      : score >= 55
        ? "Developing"
        : "Getting started";
}

// Builds the user-facing view model for an interview report.
type ReportAttempt = {
  interview_id: string;
  ended_at: string;
  transcript: Turn[];
};
type ReportInterview = { role: string; level: string; type: string };
type StoredReport = {
  totalScore: number;
  categoryScores: { name: string; score: number; comment: string }[];
  strengths: string[];
  areasForImprovement: string[];
  finalAssessment: string;
};

export function reportView(
  attempt: ReportAttempt,
  interview: ReportInterview,
  report: StoredReport,
) {
  const scores = report.categoryScores;

  // Stored category names vary between grader versions; match them loosely.
  const labels = [/communication/i, /technical/i, /problem/i, /cultural|role.fit/i, /confidence/i];

  const skills = skillKeys.map((key, i) => {
    const s = scores.find((x) => labels[i].test(x.name));

    return {
      key,
      label: skillLabels[i],
      score: s?.score ?? 0,
      summary: s?.comment ?? "",
    };
  });

  // Identify the lowest-scoring skill.
  const weakest = [...skills].sort((a, b) => a.score - b.score)[0];

  // Convert conversation turns into transcript entries.
  const transcript = attempt.transcript.map((t, i) => ({
    id: String(i + 1),
    speaker: t.role === "assistant" ? "interviewer" : "candidate",
    text: t.content,
    timestamp:
      t.offsetSeconds === undefined
        ? ""
        : String(Math.floor(t.offsetSeconds / 60)).padStart(2, "0") +
          ":" +
          String(t.offsetSeconds % 60).padStart(2, "0"),
  }));

  // Build the interview feedback response.
  return {
    interviewId: attempt.interview_id,
    role: interview.role,
    level: interview.level,
    focus: interview.type,
    completedAt: attempt.ended_at,
    overallScore: report.totalScore,
    scoreBand: scoreBand(report.totalScore),

    workOnNext: {
      skill: weakest.label,
      score: weakest.score,
      advice: weakest.summary,
    },

    skills,

    radarData: {
      axes: [...skillLabels],
      values: skills.map((s) => s.score),
    },

    transcript,
    strengths: report.strengths,
    areasForImprovement: report.areasForImprovement,
    finalAssessment: report.finalAssessment,
  };
}
