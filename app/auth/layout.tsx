import type { ReactNode } from "react";

import { AuthShell } from "@/components/auth/AuthShell";

// Invite credentials arrive in the URL fragment, so keep this shell presentation-only.
export default function AuthRecoveryLayout({ children }: { children: ReactNode }) {
  return <AuthShell>{children}</AuthShell>;
}
