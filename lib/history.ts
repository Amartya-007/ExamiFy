import { z } from "zod";

// Preserve Postgres microseconds. A JS Date round trip would skip rows at the boundary.
export function historyOptions(params: URLSearchParams, max = 100, paymentIds = false) {
  const paged = params.has("pageSize") || params.has("cursor");
  const size = z.coerce
    .number()
    .int()
    .min(1)
    .max(max)
    .parse(params.get("pageSize") ?? max);
  const raw = params.get("cursor");
  const cursor =
    raw === null
      ? null
      : z
          .tuple([
            z.iso.datetime({ offset: true }).max(35),
            paymentIds ? z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/) : z.uuid(),
          ])
          .parse(raw.split("|"));
  // Only the validated timestamp and identifier enter PostgREST's filter grammar.
  const after = cursor
    ? `created_at.lt.${cursor[0]},and(created_at.eq.${cursor[0]},id.lt.${cursor[1]})`
    : null;
  return { size, paged, after, limit: paged ? size + 1 : size };
}
export type HistoryOptions = ReturnType<typeof historyOptions>;

export function historyPage<
  T extends { id: string; created_at: string } | { id: string; createdAt: string },
>(rows: T[], { size }: HistoryOptions) {
  const last = rows[size - 1];
  const time = last && ("created_at" in last ? last.created_at : last.createdAt);
  return {
    items: rows.slice(0, size),
    nextCursor: rows.length > size ? time + "|" + last.id : null,
  };
}
