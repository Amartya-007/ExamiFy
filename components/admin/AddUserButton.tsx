"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { UserPlus, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { adminAddUser } from "@/lib/billing/client";
import type { RoleOption } from "@/lib/admin-roles";

export default function AddUserButton({
  roles,
  onCreated,
}: {
  roles: RoleOption[];
  onCreated: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [role, setRole] = useState("");
  const [status, setStatus] = useState<"active" | "suspended">("active");
  const assignableRoles = roles.filter((item) => item.assignable);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;

    const form = event.currentTarget;
    const data = new FormData(form);
    const field = (key: string) => String(data.get(key) ?? "");
    setBusy(true);
    setError("");
    try {
      await adminAddUser({
        name: field("name"),
        email: field("email"),
        role,
        status,
        employeeId: field("employeeId"),
        department: field("department"),
        reason: field("reason"),
      });
      form.reset();
      setRole("");
      setStatus("active");
      setOpen(false);
      onCreated();
      toast.success("Setup invitation sent.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not send the invitation.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        setOpen(next);
        setError("");
      }}
    >
      <Dialog.Trigger asChild>
        <Button>
          <UserPlus />
          Add user
        </Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[oklch(0.1_0.04_270/0.45)] backdrop-blur-[2px] data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        <Dialog.Content className="fixed top-1/2 left-1/2 z-50 max-h-[90dvh] w-[min(94vw,36rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border bg-popover p-5 shadow-2xl outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 sm:p-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <Dialog.Title className="text-lg font-semibold tracking-[-0.02em]">
                Invite a staff member
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-sm text-muted-foreground">
                Examify will email a secure setup link so they can choose their own password.
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button variant="ghost" size="icon-sm" aria-label="Close invitation form">
                <X />
              </Button>
            </Dialog.Close>
          </div>

          <form className="mt-5 grid gap-4" onSubmit={submit}>
            <label className="grid gap-1.5 text-sm font-medium">
              Full name
              <Input name="name" minLength={2} maxLength={80} required />
            </label>
            <label className="grid gap-1.5 text-sm font-medium">
              Email address
              <Input name="email" type="email" maxLength={254} required />
            </label>
            <div className="grid gap-1.5 text-sm font-medium">
              <label htmlFor="invite-role">Role</label>
              <Select value={role} onValueChange={setRole} required>
                <SelectTrigger id="invite-role" aria-label="Role">
                  <SelectValue placeholder="Select a role" />
                </SelectTrigger>
                <SelectContent>
                  {assignableRoles.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5 text-sm font-medium">
              <label htmlFor="invite-status">Account status</label>
              <Select
                value={status}
                onValueChange={(value) => setStatus(value as "active" | "suspended")}
              >
                <SelectTrigger id="invite-status" aria-label="Account status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">Active</SelectItem>
                  <SelectItem value="suspended">Blocked</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="grid gap-1.5 text-sm font-medium">
                Employee ID <span className="font-normal text-muted-foreground">Optional</span>
                <Input name="employeeId" maxLength={80} />
              </label>
              <label className="grid gap-1.5 text-sm font-medium">
                Department <span className="font-normal text-muted-foreground">Optional</span>
                <Input name="department" maxLength={80} />
              </label>
            </div>
            <label className="grid gap-1.5 text-sm font-medium">
              Reason <span className="font-normal text-muted-foreground">Optional</span>
              <Input name="reason" maxLength={500} placeholder="Staff onboarding" />
            </label>

            {error && (
              <p
                role="alert"
                className="rounded-lg bg-destructive-soft px-3 py-2 text-sm text-destructive"
              >
                {error}
              </p>
            )}
            <div className="flex justify-end gap-2 border-t pt-4">
              <Dialog.Close asChild>
                <Button type="button" variant="outline" disabled={busy}>
                  Close
                </Button>
              </Dialog.Close>
              <Button disabled={busy || !role || !assignableRoles.length}>
                <UserPlus />
                {busy ? "Sending invitation…" : "Send invitation"}
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
