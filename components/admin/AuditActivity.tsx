"use client";

import dayjs from "dayjs";

import type { RoleOption } from "@/lib/admin-roles";
import type { AdminUserDetail } from "@/lib/billing/client";
import { Badge } from "@/components/ui/badge";

type AuditAction = NonNullable<AdminUserDetail["adminActions"]>[number];

const ACTION_LABELS: Record<string, string> = {
  "user.create": "Account created",
  "user.invite": "Staff invitation",
  "user.reinvite": "Invitation resent",
  "user.update": "Profile updated",
  "role.assign": "Role changed",
  "user.block": "Account blocked",
  "user.unblock": "Account unblocked",
  "user.delete": "Account deletion",
  "credit.adjust": "Credits adjusted",
  "subscription.cancel": "Subscription cancellation",
};

const humanize = (value: string) =>
  value
    .replace(/[._-]+/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());

const stateString = (state: Record<string, unknown> | null, key: string) => {
  const value = state?.[key];
  return typeof value === "string" ? value : undefined;
};

const formatStatus = (value?: string) => {
  if (value === "active") return "Active";
  if (value === "suspended") return "Suspended";
  return value ? humanize(value) : undefined;
};

function roleName(value: string | undefined, roles: RoleOption[]) {
  if (!value) return undefined;
  const role = roles.find((item) => item.id === value);
  if (role) return role.name;
  const systemRoles: Record<string, string> = {
    super_admin: "Super Admin",
    admin: "Admin",
    hr: "HR",
    employee: "Employee",
    support: "Support",
    finance: "Finance",
    user: "User",
  };
  return systemRoles[value] ?? (/^[0-9a-f-]{36}$/i.test(value) ? "Custom role" : humanize(value));
}

function auditSummary(action: AuditAction, roles: RoleOption[]) {
  const previous = action.previous_state;
  const next = action.new_state;
  const previousValue = stateString(previous, "value");
  const nextValue = stateString(next, "value");
  const previousRole = roleName(stateString(previous, "role"), roles);
  const nextRole = roleName(stateString(next, "role"), roles);

  switch (action.action) {
    case "role.assign": {
      const lines =
        previousRole && nextRole
          ? [`Role: ${previousRole} → ${nextRole}`]
          : nextRole
            ? [`Role assigned: ${nextRole}`]
            : [];
      const previousType = stateString(previous, "accountType");
      const nextType = stateString(next, "accountType");
      if (previousType && nextType && previousType !== nextType) {
        lines.push(
          `Account type: ${previousType === "staff" ? "Staff" : "Customer"} → ${nextType === "staff" ? "Staff" : "Customer"}`,
        );
      }
      return lines;
    }
    case "user.create":
      return [
        next?.accountType === "staff"
          ? "Account type: Internal staff"
          : next?.accountType === "customer"
            ? "Account type: Customer"
            : undefined,
        formatStatus(stateString(next, "status")) &&
          `Account status: ${formatStatus(stateString(next, "status"))}`,
      ].filter((line): line is string => Boolean(line));
    case "user.invite":
      return [
        nextRole ? `Invitation sent with the ${nextRole} role` : "Staff invitation sent",
        formatStatus(stateString(next, "status")) &&
          `Account status: ${formatStatus(stateString(next, "status"))}`,
      ].filter((line): line is string => Boolean(line));
    case "user.reinvite":
      return [action.result === "success" ? "Setup invitation resent" : "Invitation resend did not complete"];
    case "user.update":
      return previousValue && nextValue
        ? [`Name changed: ${previousValue} → ${nextValue}`]
        : ["Profile details updated"];
    case "user.block":
    case "user.unblock":
      return previousValue && nextValue
        ? [`Account status: ${formatStatus(previousValue)} → ${formatStatus(nextValue)}`]
        : [action.action === "user.block" ? "Account suspended" : "Account reactivated"];
    case "credit.adjust": {
      const before = previous?.credits;
      const after = next?.credits;
      const delta = next?.delta;
      const amount = new Intl.NumberFormat("en-IN").format(
        typeof delta === "number" ? Math.abs(delta) : 0,
      );
      if (typeof before === "number" && typeof after === "number" && typeof delta === "number") {
        const direction = delta > 0 ? "added" : "removed";
        return [`${amount} credits ${direction} · Balance: ${before} → ${after}`];
      }
      return ["Credit balance adjusted"];
    }
    case "subscription.cancel": {
      if (action.result === "failure") return ["Cancellation request failed"];
      if (action.result === "pending") return ["Cancellation is awaiting provider confirmation"];
      if (next?.cancelScheduled === true) return ["Cancellation scheduled for the end of the billing period"];
      if (stateString(next, "status") === "cancelled") return ["Subscription cancelled"];
      const mode = stateString(next, "mode") ?? stateString(previous, "mode");
      return [mode === "cycle_end" ? "Cancellation processed for the billing period end" : "Cancellation processed"];
    }
    case "user.delete":
      if (action.result === "failure") return ["Account was not deleted"];
      if (next?.deleted === true) {
        return [
          "Account deleted",
          next.financialRecordsRetained === true ? "Billing history retained" : undefined,
        ].filter((line): line is string => Boolean(line));
      }
      return ["Account deletion did not complete"];
    default:
      return [];
  }
}

export function AuditActivity({
  actions,
  roles,
}: {
  actions: AuditAction[];
  roles: RoleOption[];
}) {
  return (
    <section className="mt-5 rounded-xl border bg-card p-4">
      <h3 className="font-medium">Administrative activity</h3>
      {actions.length ? (
        <ul className="mt-2 divide-y">
          {actions.map((action) => (
            <li key={action.id} className="py-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{ACTION_LABELS[action.action] ?? humanize(action.action)}</span>
                <Badge
                  variant={
                    action.result === "success"
                      ? "success"
                      : action.result === "failure"
                        ? "destructive"
                        : "warning"
                  }
                >
                  {humanize(action.result)}
                </Badge>
                <time className="text-xs text-muted-foreground">
                  {dayjs(action.created_at).format("D MMM YYYY, h:mm A")}
                </time>
              </div>
              {action.reason && (
                <p className="mt-1 break-words text-xs text-muted-foreground">
                  Reason: {action.reason}
                </p>
              )}
              {auditSummary(action, roles).map((line) => (
                <p key={line} className="mt-2 text-sm text-foreground">
                  {line}
                </p>
              ))}
              <p className="mt-2 text-xs text-muted-foreground">
                Performed by <span className="font-medium text-foreground">{action.admin_name}</span>
              </p>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-sm text-muted-foreground">No administrative activity recorded.</p>
      )}
    </section>
  );
}
