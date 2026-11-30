type Filters = {
  status?: string;
  q?: string;
  currency?: "INR" | "USD";
  from?: string;
  to?: string;
};

/** Downloads must traverse the API's bounded pages so a large history is not silently truncated. */
export async function allPaymentPages<T>(
  fetchPage: (query: Filters & { page: number; pageSize: number }) => Promise<{
    rows: T[];
    total: number;
  }>,
  filters: Filters,
) {
  const rows: T[] = [];
  let page = 1;
  let total = 0;
  do {
    const result = await fetchPage({ ...filters, page, pageSize: 100 });
    rows.push(...result.rows);
    total = result.total;
    page++;
    if (!result.rows.length) break;
  } while (rows.length < total);
  return rows;
}
