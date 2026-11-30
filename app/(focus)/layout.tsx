import { redirect } from "next/navigation";
import { ReactNode } from "react";
import { getCurrentUser } from "@/lib/actions/auth.action";
import BillingProvider from "@/components/billing/BillingProvider";
import { initialBalance } from "@/lib/billing/initial";
export default async function FocusLayout({ children }: { children: ReactNode }) {
  const user = await getCurrentUser({ redirectOnRestricted: true });
  if (!user) redirect("/sign-in");
  return (
    <BillingProvider initial={initialBalance(user)} user={{ name: user.name, email: user.email }}>
      {children}
    </BillingProvider>
  );
}
