import { authenticated, endpoint, HttpError } from "@/lib/http";
import { saveInterview } from "@/lib/practice";
import { createInterviewSchema, interviewSpec } from "@/lib/interviews";

// Create a new interview for the authenticated user.
export function POST(req: Request) {
  return endpoint(req, async () => {
    const { user } = await authenticated();
    const input = createInterviewSchema.parse(await req.json());

    // Generate and save the interview.
    const interview = await saveInterview(
      user.id,
      interviewSpec(input),
      undefined,
      input.source,
    );

    // Return the newly created interview details.
    return Response.json(
      {
        id: interview.id,
        role: input.role,
        level: input.level,
        questionCount: input.questionCount,
        estimatedMinutes: Math.ceil(input.questionCount * 2.6),
        focus: input.focus,
        techStack: input.techStack,
        status: "not_started",
        redirectUrl: `/interview/${interview.id}/`,
      },
      { status: 201 },
    );
  });
}

// List interviews for the authenticated user.
export function GET(req: Request) {
  return endpoint(req, async () => {
    const { db, user } = await authenticated();
    const params = new URL(req.url).searchParams;

    const focus = params.get("focus")?.toLowerCase() ?? "all";
    const sort = params.get("sort") ?? "recent";

    // Validate filtering and sorting parameters.
    if (!["all", "technical", "behavioral", "mixed"].includes(focus)) {
      throw new HttpError(400, "Invalid focus filter.");
    }

    if (!["recent", "highest_score", "lowest_score"].includes(sort)) {
      throw new HttpError(400, "Invalid sort order.");
    }

    // Retrieve the user's 100 most recent interviews.
    const { data: interviews, error } = await db
      .from("interviews")
      .select("id,role,level,type,techstack,questions,created_at")
      .eq("owner_id", user.id)
      .order("created_at", { ascending: false })
      .limit(100);

    if (error) {
      throw error;
    }

    const ids = (interviews ?? []).map((item) => item.id);

    // Retrieve practice attempts and feedback in a single query.
    const { data: attempts, error: attemptsError } = ids.length
      ? await db
          .from("attempts")
          .select("interview_id,ended_at,feedback(report)")
          .eq("owner_id", user.id)
          .eq("mode", "practice")
          .in("interview_id", ids)
          .order("created_at", { ascending: false })
      : { data: [], error: null };

    if (attemptsError) {
      throw attemptsError;
    }

    // Index the latest practice attempt for each interview.
    const latest = new Map<string, NonNullable<typeof attempts>[number]>();

    for (const attempt of attempts ?? []) {
      if (attempt.interview_id && !latest.has(attempt.interview_id)) {
        latest.set(attempt.interview_id, attempt);
      }
    }

    const counts = {
      all: 0,
      technical: 0,
      behavioral: 0,
      mixed: 0,
    };

    // Build interview summaries and category counts in one pass.
    const items = (interviews ?? []).map((item) => {
      const attempt = latest.get(item.id);

      const feedback = Array.isArray(attempt?.feedback)
        ? attempt.feedback[0]
        : attempt?.feedback;

      const report = feedback?.report as { totalScore?: number } | undefined;

      const questionCount = item.questions.length;

      const status = attempt?.ended_at
        ? "completed"
        : attempt
          ? "in_progress"
          : "not_started";

      // Update interview category counts.
      counts.all++;

      switch (item.type) {
        case "Technical":
          counts.technical++;
          break;

        case "Behavioral":
          counts.behavioral++;
          break;

        case "Mixed":
          counts.mixed++;
          break;
      }

      return {
        id: item.id,
        role: item.role,
        level: item.level,
        focus: item.type,
        questionCount,
        estimatedMinutes: Math.ceil(questionCount * 2.6),
        techStack: item.techstack,
        status,
        score: report?.totalScore ?? null,
        createdAt: item.created_at,
        completedAt: report ? (attempt?.ended_at ?? null) : null,
      };
    });

    // Apply the requested focus filter.
    const filtered =
      focus === "all"
        ? items
        : items.filter((item) => item.focus.toLowerCase() === focus);

    // Sort interviews while keeping unscored entries last.
    switch (sort) {
      case "highest_score":
        filtered.sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
        break;

      case "lowest_score":
        filtered.sort((a, b) => (a.score ?? 101) - (b.score ?? 101));
        break;
    }

    // Return category counts and filtered interviews.
    return {
      counts,
      items: filtered,
    };
  });
}
