/** When the sweeper queues a stored order event again (sweepers.ts). */

const MINUTE = 60_000;

/** Waits after the 1st, 2nd and 3rd time its job gave up; then it stays failed. */
const RETRY_AFTER_MS = [10 * MINUTE, 60 * MINUTE, 6 * 60 * MINUTE];

/** A delivery fallback is stored ahead of time: not due before it "happens". */
export function isEventDue(occurredAt: string | null | undefined, now: Date): boolean {
  const at = Date.parse(occurredAt ?? '');
  return !Number.isFinite(at) || at <= now.getTime();
}

export function eventRetryDue(sweeps: number, finishedOn: number | undefined, now: Date): boolean {
  const wait = RETRY_AFTER_MS[sweeps];
  return wait !== undefined && now.getTime() - (finishedOn ?? 0) >= wait;
}
