import { z } from "zod";
import { authenticated, endpoint, HttpError } from "@/lib/http";
import { privilegedDb } from "@/lib/db";

// Create a retake of an existing interview.
export function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return endpoint(req, async () => {
    const { db, user } = await authenticated();
    const id = z.uuid().parse((await ctx.params).id);

    // Retrieve the original interview details.
    const { data: interview, error: interviewError } = await db
      .from("interviews")
      .select("role,level,type,techstack,questions")
      .eq("id", id)
      .maybeSingle();

    if (interviewError) {
      throw interviewError;
    }

    if (!interview) {
      throw new HttpError(404, "Interview not found.");
    }

    // Create a new interview using the original configuration.
    const { data, error } = await privilegedDb()
      .from("interviews")
      .insert({
        owner_id: user.id,
        role: interview.role,
        level: interview.level,
        type: interview.type,
        techstack: interview.techstack,
        questions: interview.questions,
        source: "retake",
      })
      .select("id")
      .single();

    if (error) {
      throw error;
    }

    // Return the new interview ID and redirect URL.
    return Response.json(
      {
        id: data.id,
        redirectUrl: `/interview/${data.id}/`,
      },
      {
        status: 201,
      },
    );
  });
}
