const DAY_MS = 86_400_000;
const MAX_DAYS = 366;

export interface ActivityConversation {
  user_id: string;
  history: unknown;
}

export interface DailyActivity {
  dau: Array<{ date: string; count: number }>;
  messageVolume: Array<{ date: string; sent: number; received: number }>;
}

/** 'YYYY-MM-DD' of a date or timestamp in UTC, null when it is not a date. */
export function toUtcDay(value: string): string | null {
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : new Date(time).toISOString().slice(0, 10);
}

/**
 * Messages per day, each counted on the day it was written. Received is what
 * customers wrote, sent is everything the store sent: automatic messages, AI
 * answers and the team's own replies. A customer is active on a day they wrote.
 *
 * Both days are inclusive. At most 366 days, the latest ones, so a multi-year
 * range cannot build tens of thousands of bars.
 */
export function buildDailyActivity(
  conversations: ActivityConversation[],
  startDay: string,
  endDay: string
): DailyActivity {
  const end = Date.parse(endDay);
  const start = Math.max(Date.parse(startDay), end - (MAX_DAYS - 1) * DAY_MS);

  const days = new Map<string, { users: Set<string>; sent: number; received: number }>();
  for (let time = Math.min(start, end); time <= end; time += DAY_MS) {
    days.set(new Date(time).toISOString().slice(0, 10), { users: new Set(), sent: 0, received: 0 });
  }

  for (const { user_id, history } of conversations) {
    if (!Array.isArray(history)) continue;
    for (const message of history) {
      const written = typeof message?.timestamp === 'string' ? toUtcDay(message.timestamp) : null;
      const day = written ? days.get(written) : undefined;
      if (!day) continue;
      if (message.role === 'user') {
        day.received++;
        day.users.add(user_id);
      } else {
        day.sent++;
      }
    }
  }

  const entries = [...days];
  return {
    dau: entries.map(([date, day]) => ({ date, count: day.users.size })),
    messageVolume: entries.map(([date, { sent, received }]) => ({ date, sent, received })),
  };
}
