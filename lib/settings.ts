import { z } from "zod";
import { privilegedDb } from "./db";

// Partial profile update. Unknown properties are rejected.
export const profileSchema = z
  .object({
    name: z.string().trim().min(2).max(80).optional(),

    targetRole: z.string().trim().max(80).optional(),

    level: z.enum(["Student", "Junior", "Mid", "Senior"]).optional(),

    techStack: z.array(z.string().trim().min(1).max(64)).max(8).optional(),

    avatarUrl: z.string().max(200000).nullable().optional(),
  })
  .strict();

// Update only the provided profile fields and return the profile.
// Uses the privileged client, so the caller must have authenticated this user.
export async function updateProfile(
  id: string,
  input: z.infer<typeof profileSchema>,
  markOnboarded = false,
) {
  // camelCase input to database columns; undefined fields are left unchanged.
  const patch = {
    ...(markOnboarded ? { onboarded: true } : {}),
    ...(input.name !== undefined ? { name: input.name } : {}),

    ...(input.targetRole !== undefined ? { target_role: input.targetRole } : {}),

    ...(input.level !== undefined ? { level: input.level } : {}),

    ...(input.techStack !== undefined ? { techstack: input.techStack } : {}),

    ...(input.avatarUrl !== undefined ? { photo_url: input.avatarUrl } : {}),
  };

  const { data, error } = await privilegedDb()
    .from("profiles")
    .update(patch)
    .eq("id", id)
    .select("*")
    .single();

  // Propagate database errors to the calling service.
  if (error) {
    throw error;
  }

  // Map database column names to the frontend response format.
  return {
    profile: {
      name: data.name,
      avatarUrl: data.photo_url,
      targetRole: data.target_role,
      level: data.level,
      techStack: data.techstack,
    },
  };
}
