import { readJson } from "@/lib/request-body";
import {startAdminAudit,finishAdminAudit} from "@/lib/billing/admin-audit";
import { z } from "zod";
import { endpoint } from "@/lib/http";
import { requirePermission } from "@/lib/rbac";
import { runReconciliation } from "@/lib/billing/reconcile-job";

export const maxDuration = 60;

const input = z.object({ days: z.number().int().min(1).max(90).default(90) });

export function POST(req: Request) {
  return endpoint(req, async () => {
    const {user}=await requirePermission("billing.reconcile");
    const { days } = input.parse(await readJson(req, { optional: true }));
    const audit=await startAdminAudit({adminId:user.id,action:"billing.reconcile",reason:"Manual reconciliation",newState:{days}});
    try {const result=await runReconciliation(days);await finishAdminAudit(audit,"success",{days});return result;}
    catch(error){await finishAdminAudit(audit,"failure");throw error;}
  });
}
