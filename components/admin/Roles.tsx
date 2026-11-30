"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, jsonBody } from "@/lib/browser-api";
import type { RoleRecord } from "@/lib/admin-roles";

const emptyRole: RoleRecord = {
  id: "",
  name: "",
  description: "",
  active: true,
  permissions: [],
  assigned: 0,
  system_role: false,
};

const permissionNames: Record<string, string> = {
  "admin.access": "Open the admin area",
  "users.view": "View customers and staff",
  "users.create": "Create staff accounts",
  "users.invite": "Send setup invitations",
  "users.update": "Update user details",
  "users.block": "Block and unblock accounts",
  "users.delete": "Delete accounts",
  "roles.view": "View roles",
  "roles.create": "Create roles",
  "roles.update": "Edit roles",
  "roles.delete": "Delete unused roles",
  "roles.assign": "Assign roles to accounts",
  "permissions.manage": "Manage role permissions",
  "employees.view": "View employee details",
  "employees.manage": "Manage employee details",
  "billing.view": "View billing and credit history",
  "credits.manage": "Adjust customer credits",
  "billing.reconcile": "Reconcile payment events",
  "payments.view": "View payment history",
  "subscriptions.view": "View subscriptions",
  "subscriptions.cancel": "Cancel subscriptions",
  "audit.view": "View administrative audit history",
  "analytics.view": "View analytics",
};

function permissionLabel(id: string) {
  return permissionNames[id] ?? id;
}

export default function Roles({
  roles,
  permissions,
  account,
}: {
  roles: RoleRecord[];
  permissions: { id: string; module: string }[];
  account: { role: string; permissions: string[] };
}) {
  const router = useRouter();
  const [draft, setDraft] = useState<RoleRecord | null>(null);
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const can = (permission: string) => account.permissions.includes(permission);
  const manageable = (role: RoleRecord) =>
    (!role.system_role ||
      (account.role === "super_admin" && !["super_admin", "admin", "user"].includes(role.id))) &&
    role.id !== account.role &&
    role.permissions.every(can);
  const editable =
    !!draft && (draft.id ? manageable(draft) && can("roles.update") : can("roles.create"));
  const modules = [...new Set(permissions.map((permission) => permission.module))];

  function select(role: RoleRecord) {
    setDraft({ ...role, permissions: [...role.permissions] });
    setReason("");
    setMessage("");
  }

  function startCreate() {
    select(emptyRole);
  }

  async function save(remove = false) {
    if (!draft || busy) return;
    setBusy(true);
    setMessage("");
    try {
      const method = remove ? "DELETE" : draft.id ? "PATCH" : "POST";
      const body = remove
        ? { id: draft.id, reason }
        : {
            ...(draft.id ? { id: draft.id } : {}),
            name: draft.name,
            description: draft.description,
            active: draft.active,
            permissions: draft.permissions,
            reason,
          };
      await api("/api/admin/roles", jsonBody(method, body));
      setDraft(null);
      setMessage(remove ? "Role deleted." : "Role saved.");
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not save the role.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="type-page">Roles and permissions</h1>
          <p className="mt-1.5 text-[15px] text-muted-foreground">
            Grant each team only the access it needs.
          </p>
        </div>
        {can("roles.create") && <Button onClick={startCreate}>Create role</Button>}
      </header>

      <section aria-label="Roles" className="overflow-hidden rounded-xl border bg-card">
        <div className="border-b bg-surface/60 px-4 py-3 text-sm font-medium text-muted-foreground">
          {roles.length} {roles.length === 1 ? "role" : "roles"}
        </div>
        <ul className="divide-y">
          {roles.map((role) => (
            <li key={role.id} className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-5">
              <button
                type="button"
                className="min-w-[12rem] flex-1 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => select(role)}
              >
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{role.name}</span>
                  <Badge variant={role.system_role ? "outline" : "default"}>
                    {role.system_role ? "System role" : "Custom role"}
                  </Badge>
                  <Badge variant={role.active ? "success" : "warning"}>
                    {role.active ? "Active" : "Inactive"}
                  </Badge>
                </span>
                <span className="mt-1 block text-sm text-muted-foreground">
                  {role.description || "No description"}
                </span>
              </button>
              {can("users.view") ? (
                <Link
                  className="rounded-md text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                  href={`/admin/users?role=${encodeURIComponent(role.id)}`}
                >
                  {role.assigned} assigned
                </Link>
              ) : (
                <span className="text-sm text-muted-foreground">{role.assigned} assigned</span>
              )}
              <Button type="button" variant="outline" size="sm" onClick={() => select(role)}>
                View role
              </Button>
            </li>
          ))}
        </ul>
      </section>

      {draft && (
        <form
          className="grid gap-5 rounded-xl border bg-card p-4 sm:p-5"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <div className="flex flex-wrap items-start justify-between gap-3 border-b pb-4">
            <div>
              <h2 className="text-lg font-semibold">
                {draft.id ? `Edit ${draft.name}` : "Create role"}
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                New roles start with no permissions. Select each permission explicitly.
              </p>
            </div>
            {draft.system_role && <Badge variant="outline">Protected system role</Badge>}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="grid gap-1.5 text-sm font-medium">
              Role name
              <Input
                required
                maxLength={80}
                disabled={!editable}
                value={draft.name}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              />
            </label>
            <label className="grid gap-1.5 text-sm font-medium">
              Description
              <Input
                maxLength={500}
                disabled={!editable}
                value={draft.description}
                onChange={(event) => setDraft({ ...draft, description: event.target.value })}
              />
            </label>
          </div>

          <label className="flex items-center gap-2 text-sm">
            <input
              className="size-4 accent-brand"
              type="checkbox"
              disabled={!editable || draft.system_role}
              checked={draft.active}
              onChange={(event) => setDraft({ ...draft, active: event.target.checked })}
            />
            <span>Role is active</span>
          </label>

          <div>
            <div className="mb-3">
              <h3 className="font-medium">Permission matrix</h3>
              <p className="mt-1 text-sm text-muted-foreground">
                Permissions outside your own access cannot be granted.
              </p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {modules.map((module) => (
                <fieldset key={module} className="min-w-0 rounded-xl border p-3">
                  <legend className="px-1 text-sm font-medium">{module}</legend>
                  <div className="grid gap-2">
                    {permissions
                      .filter((permission) => permission.module === module)
                      .map((permission) => (
                        <label
                          key={permission.id}
                          className="flex items-start gap-2 rounded-md text-sm text-muted-foreground"
                        >
                          <input
                            className="mt-0.5 size-4 shrink-0 accent-brand"
                            type="checkbox"
                            disabled={
                              !editable || !can("permissions.manage") || !can(permission.id)
                            }
                            checked={draft.permissions.includes(permission.id)}
                            onChange={(event) =>
                              setDraft({
                                ...draft,
                                permissions: event.target.checked
                                  ? [...draft.permissions, permission.id]
                                  : draft.permissions.filter((value) => value !== permission.id),
                              })
                            }
                          />
                          <span>
                            <span className="block text-foreground">
                              {permissionLabel(permission.id)}
                            </span>
                            <span className="block text-xs">{permission.id}</span>
                          </span>
                        </label>
                      ))}
                  </div>
                </fieldset>
              ))}
            </div>
          </div>

          {(editable || (manageable(draft) && can("roles.delete"))) && (
            <label className="grid max-w-xl gap-1.5 text-sm font-medium">
              Reason for change
              <Input
                required
                minLength={3}
                maxLength={500}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
            </label>
          )}

          <div className="flex flex-wrap items-center gap-2 border-t pt-4">
            {editable && (
              <Button disabled={busy || reason.trim().length < 3}>
                {busy ? "Saving…" : "Save role"}
              </Button>
            )}
            {draft.id && !draft.system_role && manageable(draft) && can("roles.delete") && (
              <Button
                variant="destructive"
                type="button"
                disabled={busy || draft.assigned > 0 || reason.trim().length < 3}
                onClick={() => {
                  if (window.confirm("Delete this unused role?")) void save(true);
                }}
              >
                Delete role
              </Button>
            )}
            <Button type="button" variant="outline" onClick={() => setDraft(null)}>
              Close
            </Button>
          </div>
        </form>
      )}

      {message && (
        <p role="status" className="rounded-lg border bg-card px-4 py-3 text-sm">
          {message}
        </p>
      )}
    </div>
  );
}
