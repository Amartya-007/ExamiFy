import { redirect } from "next/navigation";
import { mfaSession } from "@/lib/http";
import Authenticator from "./authenticator";

export const metadata = { title: "Two-step verification", robots: { index: false, follow: false } };

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ continue?: string }>;
}) {
  const session = await mfaSession({ readOnly: true });
  if (!session) redirect("/sign-in");
  const { user, challenge, mandatory, account, enrolled } = session;
  const restricted = account.status === "suspended";
  if (restricted && !challenge) redirect("/account-restricted");
  const factorIds = (user.factors ?? [])
    .filter((f) => f.status === "verified" && f.factor_type === "totp")
    .map((f) => f.id);
  const destination = restricted
    ? "/account-restricted"
    : (await searchParams).continue === "reset"
      ? "/auth/reset"
      : challenge
        ? "/dashboard"
        : "/settings?tab=security";
  return <Authenticator {...{ factorIds, challenge, mandatory, enrolled, destination }} />;
}
