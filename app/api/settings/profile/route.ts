import { readJson } from "@/lib/request-body";
import { authenticated, endpoint } from "@/lib/http";
import { profileSchema, updateProfile } from "@/lib/settings";

// Update the signed-in user's profile settings.
export function PATCH(req: Request) {
  return endpoint(req, async () => {
    // Authenticate the caller before updating profile data.
    const { user } = await authenticated();

    // Parse and persist the submitted profile fields.
    return updateProfile(user.id, profileSchema.parse(await readJson(req)));
  });
}
