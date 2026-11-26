import { z } from "zod";

// Validate interview configuration.
export const specSchema = z
  .object({
    role: z.string().trim().min(2).max(80),
    level: z.enum(["Student", "Junior", "Mid", "Senior"]),
    type: z.enum(["Technical", "Behavioral", "Mixed"]),
    techstack: z.array(z.string().trim().min(1).max(64)).max(8),
    amount: z.number().int().min(3).max(10),
  })
  .strict();

export type InterviewSpec = z.infer<typeof specSchema>;

export const createInterviewSchema = z
  .object({
    role: z.string().trim().min(2).max(80),
    level: z.enum(["Student", "Junior", "Mid", "Senior"]),
    questionCount: z.number().int().min(3).max(10),
    focus: z.enum(["Technical", "Behavioral", "Mixed"]),
    techStack: z.array(z.string().trim().min(1).max(64)).max(8),
    source: z.enum(["form", "voice", "quick_start", "retake"]).default("form"),
  })
  .strict();

// Builds the normalized interview specification sent to AI services.
export function interviewSpec(
  input: z.infer<typeof createInterviewSchema>,
): InterviewSpec {
  return {
    role: input.role,
    level: input.level,
    type: input.focus,
    techstack: input.techStack,
    amount: input.questionCount,
  };
}

// Validate individual conversation turns.
export const turnSchema = z.object({
  role: z.enum(["assistant", "user"]),
  content: z.string().max(32000),
});

export type Turn = z.infer<typeof turnSchema>;

// Standard interview evaluation categories.
export const categories = [
  "Communication Skills",
  "Technical Knowledge",
  "Problem Solving",
  "Cultural Fit",
  "Confidence and Clarity",
] as const;

// Validate individual evaluation metrics.
const metric = z.object({
  score: z.number().int().min(0).max(100),
  comment: z.string().min(1),
});

// Define the scoring rubric for all evaluation categories.
const rubric = z.object({
  "Communication Skills": metric,
  "Technical Knowledge": metric,
  "Problem Solving": metric,
  "Cultural Fit": metric,
  "Confidence and Clarity": metric,
});

// Validate AI-generated feedback reports.
export const reportSchema = z.object({
  totalScore: z.number().int().min(0).max(100),
  rubric,
  strengths: z.array(z.string()),
  areasForImprovement: z.array(z.string()),
  finalAssessment: z.string().min(1),
});

// Validate AI-generated interview questions.
export const questionSchema = z.object({
  questions: z.array(z.string().trim().min(1).max(2000)),
});

// Generate and validate interview questions.
// Builds scored question data for an interview.
export async function buildQuestions(
  spec: InterviewSpec,
  generate: (s: InterviewSpec) => Promise<unknown>,
) {
  // Validate the input and generated questions.
  const input = specSchema.parse(spec);
  const { questions } = questionSchema.parse(await generate(input));

  // Ensure the requested question count and case-insensitive uniqueness.
  if (
    questions.length !== input.amount ||
    new Set(questions.map((q) => q.toLowerCase())).size !== input.amount
  ) {
    throw new Error("Question count or uniqueness check failed");
  }

  return questions;
}

// Generate and validate an interview feedback report.
// Builds a persisted report for a completed interview.
export async function buildReport(
  turns: Turn[],
  generate: (turns: Turn[]) => Promise<unknown>,
) {
  // Skip evaluation when the candidate has not provided any responses.
  if (!turns.some((t) => t.role === "user" && t.content.trim())) {
    return null;
  }

  // Validate the generated report.
  const { rubric, ...rest } = reportSchema.parse(await generate(turns));

  // Convert rubric entries into standardized category scores.
  return {
    ...rest,
    categoryScores: categories.map((name) => ({
      name,
      ...rubric[name],
    })),
  };
}
