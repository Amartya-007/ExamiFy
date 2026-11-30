import { privilegedDb } from "../db";
import { HttpError } from "../http";
import type { AdminUserRow } from "./client";

type Row = {
  id: string;
  name: string;
  email: string;
  photo_url: string | null;
  role: string;
  role_name: string; account_type: "staff"|"customer"; employee_id:string|null; department:string|null;
  status: "active" | "suspended";
  subscription_status: AdminUserRow["subscriptionStatus"];
  plan: string;
  plan_status: "active" | "cancelled" | "past_due" | null;
  plan_renews_at: string | null;
  credits: number;
  credits_purchased: number;
  credits_used: number;
  interviews: number;
  revenue_inr: number;
  created_at: string;
  last_active_at: string;
  total: number | string;
};

const toAdminUser = (r: Row): AdminUserRow => ({
  id: r.id,
  name: r.name,
  email: r.email,
  profileURL: r.photo_url ?? undefined,
  role: r.role, roleName:r.role_name,accountType:r.account_type,employeeId:r.employee_id,department:r.department,
  status: r.status,
  subscriptionStatus: r.subscription_status,
  plan: r.plan,
  planStatus: r.plan_status,
  planRenewsAt: r.plan_renews_at,
  credits: r.credits,
  creditsPurchased: r.credits_purchased,
  creditsUsed: r.credits_used,
  interviews: r.interviews,
  revenueINR: r.revenue_inr,
  createdAt: r.created_at,
  lastActiveAt: r.last_active_at,
});

const SORT: Record<string, string> = {
  name: "name",
  email: "email",
  plan: "plan",
  status: "status",
  subscriptionStatus: "subscription_status",
  credits: "credits",
  creditsPurchased: "credits_purchased",
  creditsUsed: "credits_used",
  interviews: "interviews",
  revenueINR: "revenue_inr",
  createdAt: "created_at",
  lastActiveAt: "last_active_at",
};

export async function listUsers(opts: {
  role?:string; staffOnly?:boolean;
  q?: string;
  plan?: string;
  status?: string;
  subscriptionStatus?: string;
  sort?: string;
  page: number;
  pageSize: number;
  id?: string;
}) {
  const [key, dir] = (opts.sort || "createdAt:desc").split(":");
  const { data, error } = await privilegedDb().rpc("admin_users", {
    p_role:opts.role || null, p_staff_only: opts.staffOnly ?? false,
    p_q: opts.q || null,
    p_plan: opts.plan || "all",
    p_status: opts.status || "all",
    p_sort: SORT[key] ?? "created_at",
    p_desc: dir !== "asc",
    p_limit: opts.pageSize,
    p_offset: (opts.page - 1) * opts.pageSize,
    p_id: opts.id ?? null,
    p_subscription_status: opts.subscriptionStatus || "all",
  });
  if (error) throw error;
  const rows = data as Row[];
  return { rows: rows.map(toAdminUser), total: Number(rows[0]?.total ?? 0) };
}

export async function getUser(id: string) {
  const { rows } = await listUsers({ id, page: 1, pageSize: 1 });
  if (!rows[0]) throw new HttpError(404, "User not found.");
  return rows[0];
}

// Directory access alone exposes identity and account state. Each related module owns its data.
export function visibleUser(row:AdminUserRow,permissions:readonly string[]) {
  return {...row,
    ...(!permissions.includes("employees.view") ? {employeeId:undefined,department:undefined}:{}),
    ...(!permissions.includes("billing.view") ? {credits:undefined,creditsPurchased:undefined,creditsUsed:undefined,revenueINR:undefined,plan:undefined,planStatus:undefined,planRenewsAt:undefined}:{}),
    ...(!permissions.includes("subscriptions.view") ? {subscriptionStatus:undefined}:{}),
    ...(!permissions.includes("analytics.view") ? {interviews:undefined}:{})
  };
}
