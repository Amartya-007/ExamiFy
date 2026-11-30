import {adminPage} from "@/lib/admin-page";
import { Suspense } from "react";
import PaymentsTable from "@/components/admin/PaymentsTable";
export const metadata = { title: "Payments" };
export default async function Page() {
  const account=await adminPage("/admin/payments");
  return (
    <Suspense>
      <PaymentsTable permissions={account.permissions}/>
    </Suspense>
  );
}
