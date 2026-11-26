import { z } from "zod";
import { privilegedDb } from "./db";

// =====================================================================
// Profile Validation Schema
// =====================================================================

/**
 * Validates profile update requests.
 *
 * All fields are optional to support partial profile updates.
 * The strict schema rejects unknown properties.
 */
export const profileSchema = z
  .object({
    name: z.string().trim().min(2).max(80).optional(),

    targetRole: z.string().trim().max(80).optional(),

    level: z.enum(["Student", "Junior", "Mid", "Senior"]).optional(),

    techStack: z.array(z.string().trim().min(1).max(64)).max(8).optional(),

    avatarUrl: z.string().max(200000).nullable().optional(),
  })
  .strict();

// =====================================================================
// Update User Profile
// =====================================================================

/**
 * Updates the specified user's profile in the database.
 *
 * Only fields provided in the input are updated.
 * Unspecified fields retain their existing values.
 *
 * @param id - Authenticated user's unique identifier.
 * @param input - Validated profile update data.
 * @returns The updated profile in frontend-compatible format.
 * @throws Database error if the update fails.
 */
// Updates and returns the authenticated user's profile.
export async function updateProfile(
  id: string,
  input: z.infer<typeof profileSchema>,
) {
  // Build the update payload using only explicitly provided fields.
  // Map frontend camelCase properties to database column names.
  const patch = {
    ...(input.name !== undefined ? { name: input.name } : {}),

    ...(input.targetRole !== undefined
      ? { target_role: input.targetRole }
      : {}),

    ...(input.level !== undefined ? { level: input.level } : {}),

    ...(input.techStack !== undefined ? { techstack: input.techStack } : {}),

    ...(input.avatarUrl !== undefined ? { photo_url: input.avatarUrl } : {}),
  };

  // Update the profile associated with the specified user ID.
  // The privileged database client bypasses RLS, so the caller
  // must authenticate the user and verify their identity.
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
