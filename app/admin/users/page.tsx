import { roleOptions } from "@/lib/admin-roles";
import { adminPage } from "@/lib/admin-page";
import { Suspense } from "react";
import UsersTable from "@/components/admin/UsersTable";
export const metadata = { title: "Users" };
export default async function Page() {
  const account = await adminPage("/admin/users");
  return (
    <Suspense>
      <UsersTable roles={await roleOptions()} permissions={account.permissions} />
    </Suspense>
  );
}
