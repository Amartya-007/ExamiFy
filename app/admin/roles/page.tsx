import { roleCatalog } from "@/lib/admin-roles";
import { adminPage } from "@/lib/admin-page";
import Roles from "@/components/admin/Roles";
export const metadata = { title: "Roles and permissions" };
export default async function Page() {
  await adminPage("/admin/roles");
  return <Roles {...await roleCatalog()} />;
}
