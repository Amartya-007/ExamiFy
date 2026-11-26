import assert from "node:assert/strict";
import test from "node:test";
import {
  buildQuestions,
  buildReport,
  categories,
  createInterviewSchema,
  interviewSpec,
  type InterviewSpec,
} from "../lib/interviews";

const spec: InterviewSpec = {
  role: "Developer",
  level: "Junior",
  type: "Mixed",
  techstack: ["JS"],
  amount: 5,
};
test("builder contract maps the UI payload to the shared generator spec", () => {
  const input = createInterviewSchema.parse({
    role: "Backend Engineer",
    level: "Senior",
    questionCount: 7,
    focus: "Technical",
    techStack: ["Go", "PostgreSQL"],
    source: "quick_start",
  });
  assert.deepEqual(interviewSpec(input), {
    role: "Backend Engineer",
    level: "Senior",
    type: "Technical",
    techstack: ["Go", "PostgreSQL"],
    amount: 7,
  });
  assert.equal(input.source, "quick_start");
  assert.throws(() =>
    createInterviewSchema.parse({
      role: "Backend Engineer",
      level: "Senior",
      questionCount: 11,
      focus: "Technical",
      techStack: [],
    }),
  );
});
test("exactly five distinct, nonempty questions are accepted", async () => {
  const questions = Array.from({ length: 5 }, (_, i) => "Question " + i);
  assert.deepEqual(
    await buildQuestions(spec, async () => ({ questions })),
    questions,
  );
  for (const bad of [
    questions.slice(1),
    [...questions, "Extra"],
    questions.map(() => "Same"),
    [...questions.slice(1), " "],
  ]) {
    await assert.rejects(
      buildQuestions(spec, async () => ({ questions: bad })),
    );
  }
});
test("question count must be between three and ten", async () => {
  for (const amount of [2, 11])
    await assert.rejects(
      buildQuestions({ ...spec, amount }, async () => assert.fail()),
    );
});
test("an empty call or interviewer-only call never invokes grading", async () => {
  for (const turns of [
    [],
    [{ role: "assistant" as const, content: "Welcome" }],
    [{ role: "user" as const, content: "  " }],
  ]) {
    assert.equal(await buildReport(turns, async () => assert.fail()), null);
  }
});
test("grade preserves all five rubric names with bounded scores", async () => {
  const rubric = Object.fromEntries(
    categories.map((name) => [
      name,
      { score: 80, comment: "Specific feedback" },
    ]),
  );
  const output = {
    rubric,
    totalScore: 80,
    strengths: ["Example"],
    areasForImprovement: ["Details"],
    finalAssessment: "Clear.",
  };
  const turns = [{ role: "user" as const, content: "My answer" }];
  const report = await buildReport(turns, async () => output);
  assert.deepEqual(
    report?.categoryScores.map((c) => c.name),
    [...categories],
  );
  await assert.rejects(
    buildReport(turns, async () => ({ ...output, totalScore: 101 })),
  );
});
