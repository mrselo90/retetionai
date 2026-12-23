/**
 * Quiet hours for automated outbound WhatsApp messages.
 *
 * Welcome messages, check-ins and upsells are business-initiated: they arrive
 * on the customer's phone unasked. Nothing stopped one from going out at 03:00
 * (a delivery reported overnight, a job deferred to UTC midnight by the daily
 * cap). They now go out only inside a daytime window in the store's timezone.
 *
 * Replies to a customer's own message are not subject to this: someone who
 * wrote at 23:00 expects an answer.
 *
 * The window is in the store's timezone (merchantSendWindow.ts reads it from
 * Shopify); the default applies only while that is unknown.
 */

export interface SendWindow {
  /** Local hour the window opens (inclusive), 0-23. */
  startHour: number;
  /** Local hour the window closes (exclusive), 1-24. */
  endHour: number;
  /** IANA timezone, e.g. Europe/Istanbul. */
  timeZone: string;
}

export const DEFAULT_SEND_WINDOW: SendWindow = {
  startHour: 9,
  endHour: 20,
  timeZone: 'Europe/Istanbul',
};

/** A check-in whose time passed more than this ago is not sent at all. */
export const MAX_SEND_BACKDATE_MS = 24 * 60 * 60 * 1000;

/** A deferred message this long past its original time is dropped as stale. */
export const STALE_SEND_CUTOFF_MS = 3 * 24 * 60 * 60 * 1000;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

interface LocalParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function localParts(date: Date, timeZone: string): LocalParts {
  const parts: Record<string, number> = {};
  for (const p of formatterFor(timeZone).formatToParts(date)) {
    if (p.type !== 'literal') parts[p.type] = Number(p.value);
  }
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour === 24 ? 0 : parts.hour,
    minute: parts.minute,
    second: parts.second,
  };
}

/** Offset of `timeZone` from UTC at `date`, in ms (Istanbul: +3h). */
function offsetMs(date: Date, timeZone: string): number {
  const p = localParts(date, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - (date.getTime() - date.getMilliseconds());
}

/** The instant a local wall-clock time in `timeZone` happens. */
function zonedTime(year: number, month: number, day: number, hour: number, timeZone: string): Date {
  const guess = Date.UTC(year, month - 1, day, hour, 0, 0);
  // Two passes settle the offset across a DST change.
  let result = guess - offsetMs(new Date(guess), timeZone);
  result = guess - offsetMs(new Date(result), timeZone);
  return new Date(result);
}

export function isWithinSendWindow(date: Date, window: SendWindow = DEFAULT_SEND_WINDOW): boolean {
  const { hour } = localParts(date, window.timeZone);
  return hour >= window.startHour && hour < window.endHour;
}

/** The next moment the window opens strictly after `date`'s local day/hour. */
export function nextSendWindowStart(date: Date, window: SendWindow = DEFAULT_SEND_WINDOW): Date {
  const p = localParts(date, window.timeZone);
  if (p.hour < window.startHour) {
    return zonedTime(p.year, p.month, p.day, window.startHour, window.timeZone);
  }
  // Next local day. Date.UTC normalises day overflow (31 -> 1st of next month).
  const next = new Date(Date.UTC(p.year, p.month - 1, p.day + 1));
  return zonedTime(
    next.getUTCFullYear(),
    next.getUTCMonth() + 1,
    next.getUTCDate(),
    window.startHour,
    window.timeZone
  );
}

/** `date` itself when it is inside the window, otherwise when the window next opens. */
export function clampToSendWindow(date: Date, window: SendWindow = DEFAULT_SEND_WINDOW): Date {
  return isWithinSendWindow(date, window) ? date : nextSendWindowStart(date, window);
}

/**
 * When an automated message should go out: its scheduled time moved into the
 * window, and never in the past.
 */
export function automatedSendTime(
  scheduledFor: Date,
  now: Date = new Date(),
  window: SendWindow = DEFAULT_SEND_WINDOW
): Date {
  const base = scheduledFor.getTime() > now.getTime() ? scheduledFor : now;
  return clampToSendWindow(base, window);
}

/**
 * The earliest window opening at or after `notBefore` (for example the moment
 * a daily send cap resets).
 */
export function sendWindowStartAtOrAfter(
  notBefore: Date,
  window: SendWindow = DEFAULT_SEND_WINDOW
): Date {
  return clampToSendWindow(notBefore, window);
}

export type AutomatedSendDecision =
  | { action: 'send' }
  | { action: 'defer'; until: Date }
  | { action: 'skip'; reason: 'backdated' | 'stale' };

/**
 * What the worker does with an automated message due now.
 * - Its time passed more than a day before it was first queued (a delivery
 *   reported days late): skip, so old check-ins do not go out in a burst.
 * - More than three days past its time (deferred by outages, caps, quiet
 *   hours): skip as stale.
 * - Outside quiet hours: defer to the next window.
 *
 * `queuedAt` is when the job was created (job.timestamp in BullMQ).
 */
export function decideAutomatedSend(input: {
  scheduledFor: Date;
  queuedAt: Date;
  now?: Date;
  window?: SendWindow;
}): AutomatedSendDecision {
  const now = input.now ?? new Date();
  const window = input.window ?? DEFAULT_SEND_WINDOW;
  const scheduledAt = input.scheduledFor.getTime();
  if (Number.isFinite(scheduledAt)) {
    if (input.queuedAt.getTime() - scheduledAt > MAX_SEND_BACKDATE_MS) {
      return { action: 'skip', reason: 'backdated' };
    }
    if (now.getTime() - scheduledAt > STALE_SEND_CUTOFF_MS) {
      return { action: 'skip', reason: 'stale' };
    }
  }
  if (!isWithinSendWindow(now, window)) {
    return { action: 'defer', until: nextSendWindowStart(now, window) };
  }
  return { action: 'send' };
}
