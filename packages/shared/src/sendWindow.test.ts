import { describe, expect, it } from 'vitest';
import {
  automatedSendTime,
  clampToSendWindow,
  decideAutomatedSend,
  isWithinSendWindow,
  nextSendWindowStart,
  sendWindowStartAtOrAfter,
} from './sendWindow.js';

// Europe/Istanbul is UTC+3 all year.
const utc = (iso: string) => new Date(iso);

describe('send window (09:00-20:00 Europe/Istanbul)', () => {
  it('is open from 09:00 to 19:59 local time', () => {
    expect(isWithinSendWindow(utc('2026-12-17T06:00:00Z'))).toBe(true); // 09:00
    expect(isWithinSendWindow(utc('2026-12-17T16:59:59Z'))).toBe(true); // 19:59
    expect(isWithinSendWindow(utc('2026-12-17T17:00:00Z'))).toBe(false); // 20:00
    expect(isWithinSendWindow(utc('2026-12-17T05:59:00Z'))).toBe(false); // 08:59
    expect(isWithinSendWindow(utc('2026-12-17T00:00:00Z'))).toBe(false); // 03:00
  });

  it('opens later the same day before 09:00', () => {
    expect(nextSendWindowStart(utc('2026-12-17T01:30:00Z')).toISOString()).toBe('2026-12-17T06:00:00.000Z');
  });

  it('opens the next day after 20:00, across month and year ends', () => {
    expect(nextSendWindowStart(utc('2026-12-17T18:00:00Z')).toISOString()).toBe('2026-12-18T06:00:00.000Z');
    // 31 Dec 23:30 local
    expect(nextSendWindowStart(utc('2026-12-31T20:30:00Z')).toISOString()).toBe('2027-01-01T06:00:00.000Z');
    // 22:00 UTC on 31 Dec is already 01:00 on 1 Jan in Istanbul
    expect(nextSendWindowStart(utc('2026-12-31T22:00:00Z')).toISOString()).toBe('2027-01-01T06:00:00.000Z');
  });

  it('leaves a time inside the window alone', () => {
    const inside = utc('2026-12-17T10:00:00Z');
    expect(clampToSendWindow(inside)).toBe(inside);
  });

  it('never schedules in the past', () => {
    const now = utc('2026-12-17T10:00:00Z');
    expect(automatedSendTime(utc('2026-12-10T00:00:00Z'), now)).toEqual(now);
    expect(automatedSendTime(utc('2026-12-20T19:00:00Z'), now).toISOString()).toBe('2026-12-21T06:00:00.000Z');
  });

  it('defers a capped send to the window after the cap resets', () => {
    // Cap resets at UTC midnight = 03:00 local; first send at 09:00 local.
    expect(sendWindowStartAtOrAfter(utc('2026-12-18T00:00:00Z')).toISOString()).toBe('2026-12-18T06:00:00.000Z');
  });

  it('works for a timezone with DST', () => {
    const window = { startHour: 9, endHour: 20, timeZone: 'Europe/Berlin' };
    // Summer: UTC+2
    expect(nextSendWindowStart(utc('2026-07-01T02:00:00Z'), window).toISOString()).toBe('2026-07-01T07:00:00.000Z');
    // Winter: UTC+1
    expect(nextSendWindowStart(utc('2026-12-01T02:00:00Z'), window).toISOString()).toBe('2026-12-01T08:00:00.000Z');
  });
});

describe('decideAutomatedSend', () => {
  const now = utc('2026-12-17T10:00:00Z'); // 13:00 local

  it('sends a message that is due inside the window', () => {
    expect(decideAutomatedSend({ scheduledFor: now, queuedAt: now, now })).toEqual({ action: 'send' });
  });

  it('skips a check-in whose time was already more than a day past when it was queued', () => {
    expect(
      decideAutomatedSend({ scheduledFor: utc('2026-12-15T10:00:00Z'), queuedAt: now, now })
    ).toEqual({ action: 'skip', reason: 'backdated' });
  });

  it('drops a message deferred more than three days past its time', () => {
    expect(
      decideAutomatedSend({
        scheduledFor: utc('2026-12-13T09:00:00Z'),
        queuedAt: utc('2026-12-10T09:00:00Z'),
        now,
      })
    ).toEqual({ action: 'skip', reason: 'stale' });
  });

  it('defers to the next window at night', () => {
    const night = utc('2026-12-17T20:00:00Z'); // 23:00 local
    expect(decideAutomatedSend({ scheduledFor: night, queuedAt: night, now: night })).toEqual({
      action: 'defer',
      until: utc('2026-12-18T06:00:00Z'),
    });
  });
});
