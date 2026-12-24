import { describe, expect, it } from 'vitest';
import { buildDailyActivity, toUtcDay } from './dailyActivity';
import { fetchAllRows } from './fetchAllRows';

const message = (role: string, timestamp: string) => ({ role, content: 'x', timestamp });

describe('buildDailyActivity', () => {
  it('counts each message on the day it was written', () => {
    const { dau, messageVolume } = buildDailyActivity(
      [
        {
          user_id: 'u1',
          history: [
            message('assistant', '2026-12-01T09:00:00Z'),
            message('user', '2026-12-01T10:00:00Z'),
            message('assistant', '2026-12-01T10:01:00Z'),
            message('user', '2026-12-03T08:00:00Z'),
            message('merchant', '2026-12-03T08:30:00Z'),
          ],
        },
        { user_id: 'u2', history: [message('user', '2026-12-03T23:59:59Z')] },
      ],
      '2026-12-01',
      '2026-12-03'
    );
    expect(messageVolume).toEqual([
      { date: '2026-12-01', sent: 2, received: 1 },
      { date: '2026-12-02', sent: 0, received: 0 },
      { date: '2026-12-03', sent: 1, received: 2 },
    ]);
    expect(dau.map((day) => day.count)).toEqual([1, 0, 2]);
  });

  it('counts a customer once a day, and not when only the store wrote', () => {
    const { dau } = buildDailyActivity(
      [
        {
          user_id: 'u1',
          history: [message('user', '2026-12-01T09:00:00Z'), message('user', '2026-12-01T09:05:00Z')],
        },
        { user_id: 'u1', history: [message('user', '2026-12-01T12:00:00Z')] },
        { user_id: 'u2', history: [message('assistant', '2026-12-01T09:00:00Z')] },
      ],
      '2026-12-01',
      '2026-12-01'
    );
    expect(dau).toEqual([{ date: '2026-12-01', count: 1 }]);
  });

  it('leaves out messages outside the range, without a date, and broken histories', () => {
    const { messageVolume } = buildDailyActivity(
      [
        {
          user_id: 'u1',
          history: [
            message('user', '2026-11-30T23:59:59Z'),
            message('user', '2026-12-02T00:00:00Z'),
            { role: 'user', content: 'x' },
            null,
          ],
        },
        { user_id: 'u2', history: null },
      ],
      '2026-12-01',
      '2026-12-01'
    );
    expect(messageVolume).toEqual([{ date: '2026-12-01', sent: 0, received: 0 }]);
  });

  it('keeps the latest 366 days of a longer range', () => {
    const { dau } = buildDailyActivity([], '2020-01-01', '2026-12-24');
    expect(dau).toHaveLength(366);
    expect(dau.at(-1)?.date).toBe('2026-12-24');
  });
});

describe('toUtcDay', () => {
  it('reads dates and timestamps, and refuses anything else', () => {
    expect(toUtcDay('2026-12-24')).toBe('2026-12-24');
    expect(toUtcDay('2026-12-24T23:30:00.000Z')).toBe('2026-12-24');
    expect(toUtcDay('soon')).toBeNull();
  });
});

describe('fetchAllRows', () => {
  it('reads past the first 1000 rows', async () => {
    const rows = Array.from({ length: 2300 }, (_, id) => ({ id }));
    const all = await fetchAllRows(async (from, to) => ({
      data: rows.slice(from, to + 1),
      error: null,
    }));
    expect(all).toHaveLength(2300);
  });

  it('throws instead of returning part of the rows', async () => {
    await expect(
      fetchAllRows(async () => ({ data: null, error: { message: 'boom' } }))
    ).rejects.toThrow('boom');
  });
});
