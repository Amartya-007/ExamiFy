import { redirect } from "next/navigation";
import { ReactNode } from "react";

import { verifiedSession } from "@/lib/http";
import { AuthShell } from "@/components/auth/AuthShell";

export default async function AuthLayout({ children }: { children: ReactNode }) {
  const session = await verifiedSession({ readOnly: true });
  if (session) {
    redirect(session.account.status === "suspended" ? "/account-restricted" : "/dashboard");
  }
  return <AuthShell>{children}</AuthShell>;
}
