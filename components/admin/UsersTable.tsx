"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Download,
  Ellipsis,
  Search,
  SearchX,
} from "lucide-react";

import { adminUsers, type AdminUserRow, type AdminUsersPage } from "@/lib/billing/client";
import { LOW_BALANCE_THRESHOLD, planName } from "@/lib/billing/config";
import { cn } from "@/lib/utils";
import { downloadCsv } from "@/components/admin/csv";
import UserSheet from "@/components/admin/UserSheet";
import { Avatar, AvatarFallback, initials } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import AddUserButton from "./AddUserButton";
import type { RoleOption } from "@/lib/admin-roles";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

dayjs.extend(relativeTime);
const inr = (v: number) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(v);

const COLS: { key: keyof AdminUserRow; label: string; numeric?: boolean; className?: string }[] = [
  { key: "name", label: "User" },
  { key: "status", label: "Account", className: "hidden sm:table-cell" },
  { key: "plan", label: "Plan", className: "hidden md:table-cell" },
  { key: "subscriptionStatus", label: "Subscription", className: "hidden lg:table-cell" },
  { key: "credits", label: "Balance", numeric: true },
  { key: "creditsPurchased", label: "Bought", numeric: true, className: "hidden lg:table-cell" },
  { key: "creditsUsed", label: "Used", numeric: true, className: "hidden sm:table-cell" },
  { key: "interviews", label: "Interviews", numeric: true, className: "hidden xl:table-cell" },
  { key: "revenueINR", label: "Revenue", numeric: true, className: "hidden lg:table-cell" },
  { key: "lastActiveAt", label: "Last active", className: "hidden xl:table-cell" },
];

export default function UsersTable({
  permissions,
  roles,
}: {
  permissions: string[];
  roles: RoleOption[];
}) {
  const can = (p: string) => permissions.includes(p);
  const billing = can("billing.view"),
    subscriptions = can("subscriptions.view"),
    analytics = can("analytics.view");
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const role = sp.get("role") || undefined;
  const q = sp.get("q") || "";
  const plan = sp.get("plan") || "all";
  const status = sp.get("status") || "all";
  const subscriptionStatus = sp.get("subscriptionStatus") || "all";
  const sort = sp.get("sort") || "createdAt:desc";
  const page = Number(sp.get("page") || 1);
  const openUser = sp.get("user");
  const [data, setData] = useState<AdminUsersPage | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [search, setSearch] = useState(q);
  const [exporting, setExporting] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const debounce = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => clearTimeout(debounce.current), [sp]);

  const setParams = useCallback(
    (patch: Record<string, string | null>) => {
      const next = new URLSearchParams(sp.toString());
      Object.entries(patch).forEach(([k, v]) =>
        v === null || v === "" || v === "all" ? next.delete(k) : next.set(k, v),
      );
      if (!("page" in patch) && !("user" in patch)) next.delete("page");
      router.replace(`${pathname}?${next}`, { scroll: false });
    },
    [pathname, router, sp],
  );

  // A new query shows the loading state at once; a slower earlier response is ignored.
  const queryKey = [role, q, plan, status, subscriptionStatus, sort, page, refresh].join("|");
  const [shownKey, setShownKey] = useState(queryKey);
  if (shownKey !== queryKey) {
    setShownKey(queryKey);
    setData(null);
    setLoadError(false);
  }
  useEffect(() => {
    let active = true;
    adminUsers({ role, q, plan, status, subscriptionStatus, sort, page })
      .then((d) => {
        if (active) {
          setData(d);
          setLoadError(false);
        }
      })
      .catch(() => {
        if (active) {
          setData({ rows: [], total: 0, page, pageSize: 12 });
          setLoadError(true);
        }
      });
    return () => {
      active = false;
    };
  }, [role, q, plan, status, subscriptionStatus, sort, page, refresh]);

  const [sortKey, sortDir] = sort.split(":");
  const toggleSort = (k: string) =>
    setParams({ sort: `${k}:${sortKey === k && sortDir === "desc" ? "asc" : "desc"}` });
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const visibleColumns = COLS.filter((column) =>
    column.key === "subscriptionStatus"
      ? subscriptions
      : column.key === "interviews"
        ? analytics
        : ["plan", "credits", "creditsPurchased", "creditsUsed", "revenueINR"].includes(column.key)
          ? billing
          : true,
  );

  const exportCsv = async () => {
    setExporting(true);
    try {
      const filters = {
        role,
        q,
        plan,
        status,
        subscriptionStatus,
        sort,
      };
      const firstPage = await adminUsers({ ...filters, page: 1, pageSize: 100 });
      const rows = [...firstPage.rows];
      for (let nextPage = 2; rows.length < firstPage.total; nextPage += 1) {
        const result = await adminUsers({ ...filters, page: nextPage, pageSize: 100 });
        if (!result.rows.length) break;
        rows.push(...result.rows);
      }
      const columns: {
        header: string;
        value: (user: AdminUserRow) => string | number | null | undefined;
      }[] = [
        { header: "id", value: (user) => user.id },
        { header: "name", value: (user) => user.name },
        { header: "email", value: (user) => user.email },
        { header: "role", value: (user) => user.roleName ?? user.role },
        {
          header: "account_type",
          value: (user) => user.accountType,
        },
      ];
      if (billing) {
        columns.push(
          { header: "plan", value: (user) => user.plan },
          { header: "plan_status", value: (user) => user.planStatus },
          { header: "credits_balance", value: (user) => user.credits },
          { header: "credits_bought", value: (user) => user.creditsPurchased },
          { header: "credits_used", value: (user) => user.creditsUsed },
          { header: "revenue_inr", value: (user) => user.revenueINR },
        );
      }
      if (analytics) columns.push({ header: "interviews", value: (user) => user.interviews });
      columns.push(
        { header: "joined", value: (user) => user.createdAt },
        { header: "last_active", value: (user) => user.lastActiveAt },
        { header: "status", value: (user) => user.status },
      );
      if (subscriptions) {
        columns.push({ header: "subscription_status", value: (user) => user.subscriptionStatus });
      }
      downloadCsv(
        `examify-users-${dayjs().format("YYYY-MM-DD")}.csv`,
        columns.map((column) => column.header),
        rows.map((user) => columns.map((column) => column.value(user))),
      );
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="type-page">Users</h1>
          <p className="mt-1.5 text-[15px] text-muted-foreground">
            {data
              ? `${data.total.toLocaleString()} ${data.total === 1 ? "user" : "users"}`
              : "Loading users"}
          </p>
        </div>
        <div className="flex gap-2">
          {["users.create", "users.invite", "roles.assign"].every(can) && (
            <AddUserButton roles={roles} onCreated={() => setRefresh((n) => n + 1)} />
          )}
          <Button variant="outline" onClick={exportCsv} disabled={exporting || !data?.total}>
            <Download /> Export CSV
          </Button>
        </div>
      </div>

      {/* Filters: one row */}
      <div className="flex flex-col gap-2 md:flex-row md:flex-wrap md:items-center">
        <div className="relative md:w-80">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              clearTimeout(debounce.current);
              const value = e.currentTarget.value;
              debounce.current = setTimeout(() => setParams({ q: value }), 250);
            }}
            placeholder="Search name, email or ID"
            aria-label="Search users"
            className="h-10 pl-9 text-sm"
          />
        </div>
        <div className="grid grid-cols-2 gap-2 md:flex md:flex-wrap">
          <Select value={role || "all"} onValueChange={(value) => setParams({ role: value })}>
            <SelectTrigger aria-label="Role" className="w-full min-w-0 md:w-40">
              <SelectValue placeholder="All roles" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All roles</SelectItem>
              {roles.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {billing && (
            <Select value={plan} onValueChange={(v) => setParams({ plan: v })}>
              <SelectTrigger aria-label="Plan" className="w-full min-w-0 md:w-36">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All plans</SelectItem>
                <SelectItem value="free">Free</SelectItem>
                <SelectItem value="paid">Any paid plan</SelectItem>
                <SelectItem value="pro_month">Pro monthly</SelectItem>
                <SelectItem value="pro_year">Pro yearly</SelectItem>
              </SelectContent>
            </Select>
          )}
          <Select value={status} onValueChange={(v) => setParams({ status: v })}>
            <SelectTrigger aria-label="Account status" className="w-full min-w-0 md:w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All accounts</SelectItem>
              {billing && <SelectItem value="low">Low balance</SelectItem>}
              <SelectItem value="active">Active</SelectItem>
              <SelectItem value="suspended">Blocked</SelectItem>
            </SelectContent>
          </Select>
          {subscriptions && (
            <Select
              value={subscriptionStatus}
              onValueChange={(v) => setParams({ subscriptionStatus: v })}
            >
              <SelectTrigger aria-label="Subscription status" className="w-full min-w-0 md:w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All subscriptions</SelectItem>
                <SelectItem value="none">No subscription</SelectItem>
                <SelectItem value="active">Active</SelectItem>
                <SelectItem value="pending">Pending</SelectItem>
                <SelectItem value="halted">Halted</SelectItem>
                <SelectItem value="cancelled">Cancelled / ending</SelectItem>
                <SelectItem value="completed">Completed</SelectItem>
                <SelectItem value="expired">Expired</SelectItem>
              </SelectContent>
            </Select>
          )}
        </div>
        {(q || role || plan !== "all" || status !== "all" || subscriptionStatus !== "all") && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setSearch("");
              setParams({
                role: null,
                q: null,
                plan: null,
                status: null,
                subscriptionStatus: null,
              });
            }}
          >
            Clear filters
          </Button>
        )}
      </div>

      <div className="overflow-x-auto rounded-xl border bg-card">
        <table className="w-full text-sm">
          <thead className="border-b bg-surface/60">
            <tr>
              {visibleColumns.map((c) => {
                const active = sortKey === c.key;
                return (
                  <th
                    key={c.key}
                    scope="col"
                    aria-sort={active ? (sortDir === "asc" ? "ascending" : "descending") : "none"}
                    className={cn(
                      "px-4 py-2.5 font-medium text-muted-foreground",
                      c.numeric ? "text-right" : "text-left",
                      c.className,
                    )}
                  >
                    <button
                      onClick={() => toggleSort(c.key)}
                      className={cn(
                        "inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-md hover:text-foreground",
                        active && "text-foreground",
                      )}
                    >
                      {c.label}
                      {active &&
                        (sortDir === "asc" ? (
                          <ArrowUp className="size-3.5" />
                        ) : (
                          <ArrowDown className="size-3.5" />
                        ))}
                    </button>
                  </th>
                );
              })}
              <th scope="col" className="w-12 px-2 py-2.5 text-right">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {!data
              ? Array.from({ length: 8 }).map((_, i) => (
                  <tr key={i}>
                    <td colSpan={visibleColumns.length + 1} className="px-4 py-3">
                      <Skeleton className="h-9" />
                    </td>
                  </tr>
                ))
              : data.rows.map((u) => {
                  const low = (u.credits || 0) < LOW_BALANCE_THRESHOLD;
                  const usedPct = u.creditsPurchased
                    ? Math.min(100, (u.creditsUsed / u.creditsPurchased) * 100)
                    : 0;
                  return (
                    <tr
                      key={u.id}
                      tabIndex={0}
                      onClick={() => setParams({ user: u.id })}
                      onKeyDown={(e) =>
                        (e.key === "Enter" || e.key === " ") &&
                        (e.preventDefault(), setParams({ user: u.id }))
                      }
                      aria-label={`Open ${u.name}`}
                      className="cursor-pointer transition-colors outline-none hover:bg-accent/60 focus-visible:bg-accent"
                    >
                      <td className="px-4 py-3">
                        <span className="flex items-center gap-3">
                          <Avatar className="size-8">
                            <AvatarFallback className="text-xs">{initials(u.name)}</AvatarFallback>
                          </Avatar>
                          <span className="min-w-0">
                            <span className="flex items-center gap-2 font-medium">
                              <span className="truncate">{u.name}</span>
                              <Badge variant="brand" className="shrink-0 px-2 py-0.5 text-[10px]">
                                {u.roleName}
                              </Badge>
                              <Badge variant="outline" className="shrink-0 px-2 py-0.5 text-[10px]">
                                {u.accountType === "staff" ? "Staff" : "Customer"}
                              </Badge>
                            </span>
                            <span className="block max-w-[220px] truncate text-xs text-muted-foreground">
                              {u.email}
                            </span>
                          </span>
                        </span>
                      </td>
                      <td className="hidden px-4 py-3 sm:table-cell">
                        <span
                          className={cn(
                            "rounded-full px-2 py-0.5 text-xs font-medium",
                            u.status === "active"
                              ? "bg-success-soft text-success"
                              : "bg-destructive-soft text-destructive",
                          )}
                        >
                          {u.status === "active" ? "Active" : "Blocked"}
                        </span>
                      </td>
                      {billing && (
                        <>
                          <td className="hidden px-4 py-3 md:table-cell">
                            <span
                              className={cn(
                                "rounded-full px-2 py-0.5 text-xs font-medium",
                                u.plan === "free"
                                  ? "bg-secondary"
                                  : "bg-brand-soft text-brand-strong",
                              )}
                            >
                              {planName(u.plan)}
                            </span>
                            {u.planStatus === "cancelled" && (
                              <span className="ml-1.5 text-xs text-warning">Cancelled</span>
                            )}
                          </td>
                        </>
                      )}
                      {subscriptions && (
                        <>
                          <td className="hidden px-4 py-3 lg:table-cell">
                            <span
                              className={cn(
                                "rounded-full px-2 py-0.5 text-xs font-medium capitalize",
                                u.subscriptionStatus === "active"
                                  ? "bg-success-soft text-success"
                                  : u.subscriptionStatus === "cancelled"
                                    ? "bg-warning-soft text-warning"
                                    : ["halted", "pending"].includes(u.subscriptionStatus)
                                      ? "bg-destructive-soft text-destructive"
                                      : "bg-secondary text-muted-foreground",
                              )}
                            >
                              {u.subscriptionStatus === "none" ? "None" : u.subscriptionStatus}
                            </span>
                          </td>
                        </>
                      )}
                      {billing && (
                        <>
                          <td
                            className={cn(
                              "num px-4 py-3 text-right font-semibold",
                              low && "text-warning",
                            )}
                          >
                            {(u.credits || 0).toLocaleString()}
                          </td>
                          <td className="num hidden px-4 py-3 text-right lg:table-cell">
                            {u.creditsPurchased.toLocaleString()}
                          </td>
                          <td className="hidden px-4 py-3 text-right sm:table-cell">
                            <span className="num block">{u.creditsUsed.toLocaleString()}</span>
                            <span
                              className="ml-auto mt-1 block h-1 w-16 overflow-hidden rounded-full bg-muted"
                              aria-hidden="true"
                            >
                              <span
                                className="block h-full rounded-full"
                                style={{ width: `${usedPct}%`, background: "var(--series-b)" }}
                              />
                            </span>
                          </td>
                        </>
                      )}
                      {analytics && (
                        <>
                          <td className="num hidden px-4 py-3 text-right xl:table-cell">
                            {u.interviews}
                          </td>
                        </>
                      )}
                      {billing && (
                        <>
                          <td className="num hidden px-4 py-3 text-right lg:table-cell">
                            {u.revenueINR ? inr(u.revenueINR) : "–"}
                          </td>
                        </>
                      )}
                      <td className="hidden px-4 py-3 text-muted-foreground xl:table-cell">
                        {dayjs(u.lastActiveAt).fromNow()}
                      </td>
                      <td className="w-12 px-2 py-3 text-right">
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              aria-label={`Actions for ${u.name}`}
                              onClick={(event) => event.stopPropagation()}
                              onKeyDown={(event) => event.stopPropagation()}
                            >
                              <Ellipsis />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem onSelect={() => setParams({ user: u.id })}>
                              Manage user
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onSelect={() =>
                                void navigator.clipboard.writeText(u.email).catch(() => {})
                              }
                            >
                              Copy email
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </td>
                    </tr>
                  );
                })}
          </tbody>
        </table>
        {data && data.rows.length === 0 && (
          <div className="flex flex-col items-center px-6 py-14 text-center">
            <SearchX className="size-6 text-muted-foreground" />
            <p className="mt-3 font-medium">
              {loadError ? "Couldn't load users" : "No users match"}
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              {loadError
                ? "Check your connection and try again."
                : "Try a different search or clear the filters."}
            </p>
            {loadError && (
              <Button
                className="mt-3"
                size="sm"
                variant="outline"
                onClick={() => setRefresh((n) => n + 1)}
              >
                Retry
              </Button>
            )}
          </div>
        )}
      </div>

      {data && data.total > data.pageSize && (
        <nav aria-label="Pagination" className="flex items-center justify-between text-sm">
          <p className="text-muted-foreground">
            {(page - 1) * data.pageSize + 1}–{Math.min(page * data.pageSize, data.total)} of{" "}
            {data.total}
          </p>
          <div className="flex items-center gap-1">
            <Button
              variant="outline"
              size="icon-sm"
              aria-label="Previous page"
              disabled={page <= 1}
              onClick={() => setParams({ page: String(page - 1) })}
            >
              <ChevronLeft />
            </Button>
            <span className="num px-2">
              {page} / {pages}
            </span>
            <Button
              variant="outline"
              size="icon-sm"
              aria-label="Next page"
              disabled={page >= pages}
              onClick={() => setParams({ page: String(page + 1) })}
            >
              <ChevronRight />
            </Button>
          </div>
        </nav>
      )}

      <UserSheet
        roles={roles}
        permissions={permissions}
        userId={openUser}
        onClose={() => setParams({ user: null })}
        onDeleted={() => setRefresh((n) => n + 1)}
        onChanged={(u) =>
          setData((d) =>
            d ? { ...d, rows: d.rows.map((r) => (r.id === u.id ? { ...r, ...u } : r)) } : d,
          )
        }
      />
    </div>
  );
}
