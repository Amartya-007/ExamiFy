import type { Turn } from "./interviews";

// Skill identifiers and display labels.
export const skillKeys = [
  "communication",
  "technical",
  "problem_solving",
  "role_fit",
  "confidence",
] as const;

export const skillLabels = [
  "Communication",
  "Technical",
  "Problem solving",
  "Role fit",
  "Confidence",
] as const;

// Estimate interview duration in minutes.
// Estimates interview duration from the question count.
export function estimatedMinutes(questionCount: number) {
  return Math.ceil(questionCount * 2.6);
}

// Categorize the overall interview score.
// Maps a numerical score to a presentation band.
export function scoreBand(score: number) {
  return score >= 80
    ? "Excellent"
    : score >= 70
      ? "Strong"
      : score >= 55
        ? "Developing"
        : "Getting started";
}

// Transform the interview report into a frontend-compatible response.
// Builds the user-facing view model for an interview report.
export function reportView(attempt: any, interview: any, report: any) {
  const scores = report.categoryScores as {
    name: string;
    score: number;
    comment: string;
  }[];

  const keys = [
    "communication",
    "technical",
    "problem_solving",
    "role_fit",
    "confidence",
  ];

  const labels = [
    /communication/i,
    /technical/i,
    /problem/i,
    /cultural|role.fit/i,
    /confidence/i,
  ];

  // Map report categories to standardized skill data.
  const skills = keys.map((key, i) => {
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
  const transcript = (attempt.transcript as Turn[]).map((t, i) => ({
    id: String(i + 1),
    speaker: t.role === "assistant" ? "interviewer" : "candidate",
    text: t.content,
    timestamp: "",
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
