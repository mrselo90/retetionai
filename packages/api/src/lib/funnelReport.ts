/**
 * GET /api/admin/funnel: how many stores reached each step, and when each
 * store first did. Built from merchant_funnel_events (migration 056).
 */
import { FUNNEL_EVENTS, isFunnelEvent, type FunnelEvent } from '@recete/shared';

export interface FunnelEventRow {
  merchant_id: string;
  event: string;
  occurred_at: string;
}

export interface FunnelMerchantInfo {
  id: string;
  name?: string | null;
  subscription_status?: string | null;
}

export interface FunnelReport {
  steps: Array<{ event: FunnelEvent; merchants: number }>;
  merchants: Array<{
    merchantId: string;
    name: string | null;
    subscriptionStatus: string | null;
    /** The furthest step reached, in funnel order. */
    furthestStep: FunnelEvent | null;
    events: Partial<Record<FunnelEvent, string>>;
  }>;
}

export function buildFunnelReport(
  rows: FunnelEventRow[],
  merchants: FunnelMerchantInfo[] = []
): FunnelReport {
  const info = new Map(merchants.map((m) => [m.id, m]));
  const byMerchant = new Map<string, Partial<Record<FunnelEvent, string>>>();
  for (const row of rows) {
    if (!row?.merchant_id || !isFunnelEvent(row.event)) continue;
    const events = byMerchant.get(row.merchant_id) ?? {};
    const existing = events[row.event];
    // One row per (merchant, event) in the table; keep the earliest anyway.
    if (!existing || Date.parse(row.occurred_at) < Date.parse(existing)) {
      events[row.event] = row.occurred_at;
    }
    byMerchant.set(row.merchant_id, events);
  }

  const steps = FUNNEL_EVENTS.map((event) => ({
    event,
    merchants: [...byMerchant.values()].filter((events) => Boolean(events[event])).length,
  }));

  const list = [...byMerchant.entries()].map(([merchantId, events]) => {
    const reached = FUNNEL_EVENTS.filter((event) => events[event]);
    return {
      merchantId,
      name: info.get(merchantId)?.name ?? null,
      subscriptionStatus: info.get(merchantId)?.subscription_status ?? null,
      furthestStep: reached.length ? reached[reached.length - 1] : null,
      events,
    };
  });
  // Most recent installs first; stores without an install row last.
  list.sort((a, b) => {
    const ta = Date.parse(a.events.app_installed || '') || 0;
    const tb = Date.parse(b.events.app_installed || '') || 0;
    return tb - ta;
  });

  return { steps, merchants: list };
}
