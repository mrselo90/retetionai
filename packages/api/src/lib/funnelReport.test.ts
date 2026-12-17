import { describe, it, expect } from 'vitest';
import { buildFunnelReport } from './funnelReport.js';

describe('buildFunnelReport', () => {
  it('counts stores per step and keeps each store first timestamp', () => {
    const report = buildFunnelReport(
      [
        { merchant_id: 'a', event: 'app_installed', occurred_at: '2026-12-01T00:00:00Z' },
        { merchant_id: 'a', event: 'preview_viewed', occurred_at: '2026-12-01T00:05:00Z' },
        { merchant_id: 'a', event: 'plan_approved', occurred_at: '2026-12-02T00:00:00Z' },
        { merchant_id: 'b', event: 'app_installed', occurred_at: '2026-12-10T00:00:00Z' },
        { merchant_id: 'b', event: 'unknown_step', occurred_at: '2026-12-10T00:00:00Z' },
      ],
      [{ id: 'a', name: 'Alpha', subscription_status: 'active' }]
    );

    expect(report.steps.find((s) => s.event === 'app_installed')?.merchants).toBe(2);
    expect(report.steps.find((s) => s.event === 'preview_viewed')?.merchants).toBe(1);
    expect(report.steps.find((s) => s.event === 'first_customer_message_sent')?.merchants).toBe(0);

    // Newest install first.
    expect(report.merchants.map((m) => m.merchantId)).toEqual(['b', 'a']);
    const alpha = report.merchants.find((m) => m.merchantId === 'a')!;
    expect(alpha).toMatchObject({
      name: 'Alpha',
      subscriptionStatus: 'active',
      furthestStep: 'plan_approved',
    });
    expect(alpha.events.preview_viewed).toBe('2026-12-01T00:05:00Z');
    expect(report.merchants.find((m) => m.merchantId === 'b')?.events).toEqual({
      app_installed: '2026-12-10T00:00:00Z',
    });
  });

  it('is empty without events', () => {
    const report = buildFunnelReport([]);
    expect(report.merchants).toEqual([]);
    expect(report.steps.every((s) => s.merchants === 0)).toBe(true);
  });
});
