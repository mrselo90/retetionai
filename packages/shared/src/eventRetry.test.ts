import { describe, expect, it } from 'vitest';
import { eventRetryDue, isEventDue } from './eventRetry';

const now = new Date('2026-12-23T12:00:00Z');
const minutesAgo = (m: number) => now.getTime() - m * 60_000;

describe('order event sweep', () => {
  it('leaves a delivery fallback alone until its day', () => {
    expect(isEventDue('2026-12-25T09:00:00Z', now)).toBe(false);
    expect(isEventDue('2026-12-23T09:00:00+02:00', now)).toBe(true);
    expect(isEventDue(null, now)).toBe(true);
  });

  it('retries after 10 minutes, 1 hour and 6 hours, then stops', () => {
    expect(eventRetryDue(0, minutesAgo(5), now)).toBe(false);
    expect(eventRetryDue(0, minutesAgo(11), now)).toBe(true);
    expect(eventRetryDue(1, minutesAgo(11), now)).toBe(false);
    expect(eventRetryDue(1, minutesAgo(61), now)).toBe(true);
    expect(eventRetryDue(2, minutesAgo(361), now)).toBe(true);
    expect(eventRetryDue(3, minutesAgo(10_000), now)).toBe(false);
  });
});
