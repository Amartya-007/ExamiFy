import { authenticated, endpoint } from "@/lib/http";
import { profileSchema, updateProfile } from "@/lib/settings";

// Updates the authenticated user's profile.
// Updates the authenticated user's profile settings.
export function PATCH(req: Request) {
  return endpoint(req, async () => {
    // Authenticate the caller before updating profile data.
    const { user } = await authenticated();

    // Parse and persist the submitted profile fields.
    return updateProfile(user.id, profileSchema.parse(await req.json()));
  });
}
