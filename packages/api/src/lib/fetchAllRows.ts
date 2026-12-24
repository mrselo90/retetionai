const PAGE_SIZE = 1000;

type QueryResult<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>;

/**
 * Read every row of a query, a page at a time: PostgREST returns at most 1000
 * rows per response and says nothing when it cuts. `page` must order by a unique key.
 */
export async function fetchAllRows<T>(
  page: (from: number, to: number) => QueryResult<T>
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await page(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    const batch = data ?? [];
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) return rows;
  }
}
