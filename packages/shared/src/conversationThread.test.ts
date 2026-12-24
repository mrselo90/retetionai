import { describe, expect, it } from 'vitest';
import { getOrCreateConversationThread } from './conversationThread';

type Row = { id: string; user_id: string; order_id: string | null; merchant_id: string | null };

/** Just enough of the query builder, over an array of rows. */
function fakeClient(
  rows: Row[],
  options: { lookupError?: boolean; raceWinner?: Row } = {}
) {
  const updates: Array<{ id: string; patch: Partial<Row> }> = [];
  const client = {
    from: () => {
      const filters: Array<(row: Row) => boolean> = [];
      let patch: Partial<Row> | null = null;
      let insert: Partial<Row> | null = null;
      const b: any = {
        select: () => b,
        order: () => b,
        limit: () => b,
        eq: (column: keyof Row, value: string) => {
          filters.push((row) => row[column] === value);
          return b;
        },
        is: (column: keyof Row) => {
          filters.push((row) => row[column] === null);
          return b;
        },
        update: (value: Partial<Row>) => {
          patch = value;
          return b;
        },
        insert: (value: Partial<Row>) => {
          insert = value;
          return b;
        },
        maybeSingle: async () =>
          options.lookupError
            ? { data: null, error: { message: 'timeout' } }
            : { data: rows.find((row) => filters.every((f) => f(row))) ?? null, error: null },
        single: async () => {
          if (options.raceWinner) {
            rows.push(options.raceWinner);
            options.raceWinner = undefined;
            return { data: null, error: { code: '23505', message: 'duplicate key' } };
          }
          const row = { id: `new-${rows.length}`, ...insert } as Row;
          rows.push(row);
          return { data: { id: row.id }, error: null };
        },
        then: (resolve: (value: unknown) => unknown) => {
          for (const row of rows.filter((r) => filters.every((f) => f(r)))) {
            Object.assign(row, patch);
            updates.push({ id: row.id, patch: patch! });
          }
          return resolve({ data: null, error: null });
        },
      };
      return b;
    },
  };
  return { client: client as any, rows, updates };
}

const input = { userId: 'u1', orderId: 'o1', merchantId: 'm1' };

describe('getOrCreateConversationThread', () => {
  it('creates the thread with its merchant, then finds it again', async () => {
    const { client, rows } = fakeClient([]);
    const id = await getOrCreateConversationThread(client, input);
    expect(rows).toEqual([expect.objectContaining({ user_id: 'u1', order_id: 'o1', merchant_id: 'm1' })]);
    expect(await getOrCreateConversationThread(client, input)).toBe(id);
    expect(rows).toHaveLength(1);
  });

  it('uses a guide thread stored without its merchant, and fills it in', async () => {
    const { client, rows } = fakeClient([{ id: 'guide', user_id: 'u1', order_id: 'o1', merchant_id: null }]);
    expect(await getOrCreateConversationThread(client, input)).toBe('guide');
    expect(rows[0].merchant_id).toBe('m1');
  });

  it('does not open a new thread when the lookup fails', async () => {
    const { client, rows } = fakeClient([], { lookupError: true });
    await expect(getOrCreateConversationThread(client, input)).rejects.toThrow('timeout');
    expect(rows).toHaveLength(0);
  });

  it('takes the other message\'s thread when both create one at once', async () => {
    const { client } = fakeClient([], {
      raceWinner: { id: 'winner', user_id: 'u1', order_id: 'o1', merchant_id: 'm1' },
    });
    expect(await getOrCreateConversationThread(client, input)).toBe('winner');
  });

  it("never returns another merchant's thread", async () => {
    const { client } = fakeClient([{ id: 'x', user_id: 'u1', order_id: 'o1', merchant_id: 'm2' }]);
    await expect(getOrCreateConversationThread(client, input)).rejects.toThrow('another merchant');
  });
});
