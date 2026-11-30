import { notFound, redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/actions/auth.action";
import AdminShell from "@/components/admin/AdminShell";

export const metadata = {
  title: { default: "Admin", template: "%s · Admin · Examify" },
  robots: { index: false },
};

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser({ redirectOnRestricted: true });
  if (!user) redirect("/sign-in");
  if (!user.permissions?.includes("admin.access")) notFound();
  return (
    <AdminShell user={{ name: user.name, email: user.email, permissions: user.permissions }}>
      {children}
    </AdminShell>
  );
}
