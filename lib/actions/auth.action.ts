"use server";

import { redirect } from "next/navigation";
import { balanceOf } from "@/lib/billing/server";
import { HttpError, verifiedSession } from "@/lib/http";
import { deleteOwnAccount } from "@/lib/billing/account-deletion";
import { profileSchema, updateProfile } from "@/lib/settings";

export async function getCurrentUser({ redirectOnRestricted = false } = {}): Promise<User | null> {
  const session = await verifiedSession({ readOnly: true });
  if (!session) return null;
  const { db, user, account } = session;
  if (account.status === "suspended") {
    if (redirectOnRestricted) redirect("/account-restricted");
    return null;
  }
  const { data, error } = await db
    .from("profiles")
    .select("name,photo_url,target_role,level,techstack,onboarded")
    .eq("id", user.id)
    .single();
  if (error) throw error;
  const balance = await balanceOf(user.id);
  return {
    id: user.id,
    providers: user.identities?.map((identity) => identity.provider) ?? [],
    email: user.email ?? "",
    name: data.name,
    profileURL: data.photo_url ?? undefined,
    targetRole: data.target_role ?? undefined,
    level: data.level ?? undefined,
    techstack: data.techstack,
    onboarded: data.onboarded,
    role: account.role,
    permissions: account.permissions,
    credits: balance.credits,
    plan: balance.plan,
    planStatus: balance.planStatus,
    planRenewsAt: balance.planRenewsAt,
    createdAt: user.created_at,
  };
}

export async function isAuthenticated() {
  return (await verifiedSession({ readOnly: true }))?.account.status === "active";
}

export async function updateUserProfile(params: {
  name?: string;
  profileURL?: string | null;
  targetRole?: string;
  level?: string;
  techstack?: string[];
  onboarded?: boolean;
}) {
  const user = await getCurrentUser();
  if (!user) return { success: false, message: "Sign in again." };
  const profile = profileSchema.safeParse({
    name: params.name,
    avatarUrl: params.profileURL,
    targetRole: params.targetRole,
    level: params.level,
    techStack: params.techstack,
  });
  if (!profile.success)
    return {
      success: false,
      message: "Check the profile fields and try again.",
    };
  try {
    await updateProfile(user.id, profile.data, params.onboarded === true);
    return { success: true };
  } catch {
    return { success: false, message: "Could not save your profile." };
  }
}

export async function deleteAccount() {
  try {
    await deleteOwnAccount();
    return { success: true };
  } catch (error) {
    return {
      success: false,
      message: error instanceof HttpError ? error.message : "Could not delete your account.",
    };
  }
}
