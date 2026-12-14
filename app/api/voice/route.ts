import { readJson } from "@/lib/request-body";
import { z } from "zod";
import { authenticated, endpoint, HttpError } from "@/lib/http";
import { createVoiceSession } from "@/lib/voice-session";

// Validate setup and practice session requests.
const input = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("setup"),
  }),
  z.object({
    mode: z.literal("practice"),
    interviewId: z.uuid(),
  }),
]);

// Create a LiveKit voice interview session.
export function POST(req: Request) {
  return endpoint(req, async () => {
    // Authenticate the user and validate the request.
    const { user, db } = await authenticated();
    const start = input.parse(await readJson(req));

    let questions: string[] = [];
    let interviewId: string | null = null;

    // Retrieve interview questions for practice mode.
    if (start.mode === "practice") {
      const { data, error } = await db
        .from("interviews")
        .select("id,questions")
        .eq("id", start.interviewId)
        .maybeSingle();

      if (error) {
        throw error;
      }

      if (!data) {
        throw new HttpError(404, "Interview not found.");
      }

      questions = data.questions;
      interviewId = data.id;
    }

    // Generate a unique attempt ID and room name.
    return createVoiceSession(user.id, start.mode, interviewId, questions);
  });
}
