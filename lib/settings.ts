import { z } from "zod";
import { privilegedDb } from "./db";

export const avatarSchema = z.string().max(200000).refine((value) => {
  if (value.length > 200000) return false;
  const url = URL.parse(value);
  if (url?.protocol === "https:") return !url.username && !url.password;
  const match = /^data:image\/(jpeg|png|webp);base64,([a-z0-9+/A-Z]+={0,2})$/.exec(value);
  if (!match) return false;
  const bytes = Buffer.from(match[2], "base64");
  if (bytes.length < 20 || bytes.toString("base64") !== match[2]) return false;
  switch (match[1]) {
    case "jpeg":
      return bytes.toString("hex", 0, 3) === "ffd8ff" && bytes.readUInt16BE(bytes.length - 2) === 0xffd9;
    case "png":
      return bytes.toString("hex",0,8) === "89504e470d0a1a0a" &&
        bytes.toString("latin1",12,16) === "IHDR" &&
        bytes.toString("latin1",bytes.length-8,bytes.length-4) === "IEND";
    default:
      return bytes.toString("latin1",0,4) === "RIFF" && bytes.readUInt32LE(4) === bytes.length-8 &&
        bytes.toString("latin1",8,15) === "WEBPVP8";
  }
}).nullable();

// Partial profile update. Unknown properties are rejected.
export const profileSchema = z
  .object({
    name: z.string().trim().min(2).max(80).optional(),

    targetRole: z.string().trim().max(80).optional(),

    level: z.enum(["Student", "Junior", "Mid", "Senior"]).optional(),

    techStack: z.array(z.string().trim().min(1).max(64)).max(8).optional(),

    avatarUrl: avatarSchema.optional(),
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
