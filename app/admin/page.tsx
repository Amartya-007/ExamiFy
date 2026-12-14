import AiUsage from "@/components/admin/AiUsage";
import { Suspense } from "react";
import Operations from "@/components/admin/Operations";
import { adminPage } from "@/lib/admin-page";
import Overview from "@/components/admin/Overview";
export const metadata = { title: "Overview" };
export default async function Page() {
  const account = await adminPage("/admin");
  return account.permissions.includes("analytics.view") &&
    account.permissions.includes("billing.view") ? (
    <>
      <Overview permissions={account.permissions} />
      <Suspense fallback={<p>Loading operations…</p>}>
        <Operations />
      </Suspense>
      <Suspense fallback={<p>Loading AI usage…</p>}>
        <AiUsage account={account} />
      </Suspense>
    </>
  ) : (
    <h1 className="type-page">Staff workspace</h1>
  );
}
