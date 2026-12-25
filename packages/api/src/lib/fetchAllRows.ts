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
    for (const row of batch) rows.push(row);
    if (batch.length < PAGE_SIZE) return rows;
  }
}

/** Ids per request: they travel in the URL, which PostgREST refuses when it gets too long. */
const ID_BATCH_SIZE = 100;
const PARALLEL_BATCHES = 5;

/** `fetchAllRows` for a query filtered by a list of ids of any length. */
export async function fetchAllRowsForIds<T>(
  ids: string[],
  page: (ids: string[], from: number, to: number) => QueryResult<T>
): Promise<T[]> {
  const batches: string[][] = [];
  for (let i = 0; i < ids.length; i += ID_BATCH_SIZE) batches.push(ids.slice(i, i + ID_BATCH_SIZE));

  const rows: T[] = [];
  for (let i = 0; i < batches.length; i += PARALLEL_BATCHES) {
    const results = await Promise.all(
      batches
        .slice(i, i + PARALLEL_BATCHES)
        .map((batch) => fetchAllRows<T>((from, to) => page(batch, from, to)))
    );
    for (const result of results) for (const row of result) rows.push(row);
  }
  return rows;
}
