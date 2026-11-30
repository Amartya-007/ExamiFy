"use client";

import { useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { RoleOption } from "@/lib/admin-roles";
import { api, jsonBody } from "@/lib/browser-api";
import type { AdminUserRow } from "@/lib/billing/client";

export default function StaffAccess({
  user,
  roles,
  assign,
  resend,
  onChanged,
}: {
  user: AdminUserRow;
  roles: RoleOption[];
  assign: boolean;
  resend: boolean;
  onChanged: () => Promise<void>;
}) {
  const [role, setRole] = useState(user.role ?? "");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  async function change(invite: boolean) {
    setBusy(true);
    try {
      await api(
        "/api/admin/users/" + user.id + (invite ? "/invite" : "/role"),
        jsonBody(invite ? "POST" : "PATCH", invite ? {} : { role, reason }),
      );
      await onChanged();
      setReason("");
      toast.success(invite ? "Invitation resent." : "Role updated.");
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Request failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-4 grid gap-3 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold">Access</h3>
        <Badge variant="brand">{user.roleName}</Badge>
        <Badge variant="outline">{user.accountType === "staff" ? "Staff" : "Customer"}</Badge>
      </div>
      {(user.employeeId || user.department) && (
        <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-2">
          {user.employeeId && (
            <div className="flex gap-1.5">
              <dt className="text-muted-foreground">Employee ID</dt>
              <dd>{user.employeeId}</dd>
            </div>
          )}
          {user.department && (
            <div className="flex gap-1.5">
              <dt className="text-muted-foreground">Department</dt>
              <dd>{user.department}</dd>
            </div>
          )}
        </dl>
      )}

      {assign && (
        <form
          className="grid gap-3 border-t pt-3"
          onSubmit={(event) => {
            event.preventDefault();
            void change(false);
          }}
        >
          <div className="grid gap-1.5 text-sm font-medium">
            <label htmlFor="assigned-role">Assigned role</label>
            <Select value={role} onValueChange={setRole}>
              <SelectTrigger id="assigned-role" aria-label="Assigned role">
                <SelectValue placeholder="Select a role" />
              </SelectTrigger>
              <SelectContent>
                {roles
                  .filter((item) => item.assignable || item.id === user.role)
                  .map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.name}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          </div>
          <Input
            aria-label="Role change reason"
            placeholder="Reason for role change"
            required
            minLength={3}
            maxLength={500}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
          <div>
            <Button disabled={busy || role === user.role || reason.trim().length < 3}>
              Change role
            </Button>
          </div>
        </form>
      )}
      {resend && (
        <div className="border-t pt-3">
          <Button variant="outline" disabled={busy} onClick={() => void change(true)}>
            Resend setup invitation
          </Button>
        </div>
      )}
    </section>
  );
}
