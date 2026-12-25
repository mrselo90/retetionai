import { describe, expect, it } from 'vitest';
import { fetchAllRowsForIds } from './fetchAllRows.js';

describe('fetchAllRowsForIds', () => {
  it('reads every row for a long id list without putting them all in one URL', async () => {
    const ids = Array.from({ length: 730 }, (_, i) => `p${i}`);
    let longest = 0;
    const rows = await fetchAllRowsForIds<{ id: string }>(ids, async (batch, from, to) => {
      longest = Math.max(longest, batch.length);
      // 15 rows an id, so a batch of 100 is more than one page of 1000.
      const all = batch.flatMap((id) => Array.from({ length: 15 }, () => ({ id })));
      return { data: all.slice(from, to + 1), error: null };
    });
    expect(rows).toHaveLength(730 * 15);
    expect(new Set(rows.map((r) => r.id)).size).toBe(730);
    expect(longest).toBeLessThanOrEqual(100);
  });

  it('asks nothing for an empty list, and fails on an error', async () => {
    const fail = async () => ({ data: null, error: { message: 'boom' } });
    expect(await fetchAllRowsForIds([], fail)).toEqual([]);
    await expect(fetchAllRowsForIds(['a'], fail)).rejects.toThrow('boom');
  });
});
