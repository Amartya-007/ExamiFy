import assert from "node:assert/strict";
import test from "node:test";
import { allPaymentPages } from "../lib/billing/admin-export";

test("payment CSV export traverses every bounded page with the selected filters", async () => {
  const calls: { page: number; pageSize: number; currency?: string; from?: string; to?: string }[] =
    [];
  const rows = await allPaymentPages(
    async (query) => {
      calls.push(query);
      return {
        rows: query.page === 1 ? Array.from({ length: 100 }, (_, i) => i + 1) : [101],
        total: 101,
      };
    },
    { status: "captured", currency: "USD", from: "2026-11-01", to: "2026-11-28" },
  );
  assert.equal(rows.length, 101);
  assert.deepEqual(calls, [
    {
      status: "captured",
      currency: "USD",
      from: "2026-11-01",
      to: "2026-11-28",
      page: 1,
      pageSize: 100,
    },
    {
      status: "captured",
      currency: "USD",
      from: "2026-11-01",
      to: "2026-11-28",
      page: 2,
      pageSize: 100,
    },
  ]);
});
