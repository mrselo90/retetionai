import { describe, expect, it, vi } from 'vitest';
import { FUNNEL_EVENTS, isFunnelEvent, recordFunnelEvent } from './funnelEvents';

function fakeClient(result: { error: unknown } | Error) {
  const upsert = vi.fn(async () => {
    if (result instanceof Error) throw result;
    return result;
  });
  const from = vi.fn(() => ({ upsert }));
  return { client: { from } as any, from, upsert };
}

describe('recordFunnelEvent', () => {
  it('inserts the first occurrence and ignores repeats (keeps the first timestamp)', async () => {
    const { client, from, upsert } = fakeClient({ error: null });
    const at = new Date('2026-12-17T10:00:00Z');
    const ok = await recordFunnelEvent('m-1', 'plan_approved', {
      client,
      occurredAt: at,
      metadata: { source: 'webhook' },
    });
    expect(ok).toBe(true);
    expect(from).toHaveBeenCalledWith('merchant_funnel_events');
    expect(upsert).toHaveBeenCalledWith(
      {
        merchant_id: 'm-1',
        event: 'plan_approved',
        occurred_at: at.toISOString(),
        metadata: { source: 'webhook' },
      },
      { onConflict: 'merchant_id,event', ignoreDuplicates: true }
    );
  });

  it('does nothing without a merchant or for an unknown event', async () => {
    const { client, upsert } = fakeClient({ error: null });
    expect(await recordFunnelEvent(null, 'app_installed', { client })).toBe(false);
    expect(await recordFunnelEvent('m-1', 'nope' as any, { client })).toBe(false);
    expect(upsert).not.toHaveBeenCalled();
  });

  it('never throws: a database error or a thrown client answers false', async () => {
    expect(
      await recordFunnelEvent('m-1', 'whatsapp_linked', {
        client: fakeClient({ error: { code: '42P01', message: 'missing' } }).client,
      })
    ).toBe(false);
    expect(
      await recordFunnelEvent('m-1', 'whatsapp_linked', {
        client: fakeClient({ error: { code: '500', message: 'boom' } }).client,
      })
    ).toBe(false);
    expect(
      await recordFunnelEvent('m-1', 'whatsapp_linked', {
        client: fakeClient(new Error('network')).client,
      })
    ).toBe(false);
  });

  it('knows the funnel steps in order', () => {
    expect(FUNNEL_EVENTS[0]).toBe('app_installed');
    expect(FUNNEL_EVENTS).toContain('first_customer_message_sent');
    expect(isFunnelEvent('preview_viewed')).toBe(true);
    expect(isFunnelEvent('preview_clicked')).toBe(false);
  });
});
