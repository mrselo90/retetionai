import { describe, expect, it } from 'vitest';
import { getReplyStats } from './replyRate';

type Row = { merchant: string; roles: string[] };

/** Answers the two count queries from rows, applying the filters it is given. */
function clientFor(rows: Row[]) {
  return {
    from: () => ({
      select: () => {
        let left = rows;
        const query = {
          eq: (_column: string, merchant: string) => {
            left = left.filter((row) => row.merchant === merchant);
            return query;
          },
          in: (_column: string, roles: string[]) => {
            left = left.filter((row) => roles.includes(row.roles[0]));
            return query;
          },
          contains: (_column: string, json: string) => {
            const [{ role }] = JSON.parse(json);
            left = left.filter((row) => row.roles.includes(role));
            return query;
          },
          then: (resolve: (value: { count: number }) => void) => resolve({ count: left.length }),
        };
        return query;
      },
    }),
  } as unknown as Parameters<typeof getReplyStats>[0];
}

describe('getReplyStats', () => {
  it('counts customers who wrote back after the store wrote first', async () => {
    const client = clientFor([
      { merchant: 'm1', roles: ['assistant', 'user', 'assistant'] },
      { merchant: 'm1', roles: ['assistant', 'assistant'] },
      { merchant: 'm1', roles: ['merchant'] },
      { merchant: 'm2', roles: ['assistant', 'user'] },
    ]);
    expect(await getReplyStats(client, 'm1')).toEqual({ contacted: 3, replied: 1, rate: 33 });
  });

  it('leaves out conversations the customer started, and empty ones', async () => {
    const client = clientFor([
      { merchant: 'm1', roles: ['user', 'assistant'] },
      { merchant: 'm1', roles: [] },
    ]);
    expect(await getReplyStats(client, 'm1')).toEqual({ contacted: 0, replied: 0, rate: 0 });
  });
});
