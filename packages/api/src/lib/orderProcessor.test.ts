
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { processNormalizedEvent } from './orderProcessor.js';
import { getSupabaseServiceClient } from '@recete/shared';
import { cancelOrderMessages, MessageEnqueueError, scheduleOrderMessages, scheduleUserMessage } from './messageScheduler.js';
import { queueDeliveryFallback } from './deliveryTiming.js';
import { applyConsentDecision, shopifyConsentForOrder } from './whatsappConsent.js';
import { normalizeAndHashPhone } from './phoneLookup.js';

// Mock dependencies
vi.mock('@recete/shared', () => ({
  getSupabaseServiceClient: vi.fn(),
  logger: {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
  },
}));

vi.mock('./whatsappConsent.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./whatsappConsent.js')>()),
  shopifyConsentForOrder: vi.fn(async () => null),
  applyConsentDecision: vi.fn(async () => ({ changed: true, status: 'opt_in' })),
}));

vi.mock('./messageScheduler.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./messageScheduler.js')>()),
  scheduleUserMessage: vi.fn(async () => ({ taskId: 't', jobId: 'j' })),
  scheduleOrderMessages: vi.fn(async () => ({ tasks: [], failed: 0 })),
  cancelOrderMessages: vi.fn(async () => ({ cancelled: 2 })),
}));

vi.mock('./deliveryTiming.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./deliveryTiming.js')>()),
  queueDeliveryFallback: vi.fn(async () => ({ queued: true })),
}));

vi.mock('../queues.js', () => ({
  scheduleMessage: vi.fn(),
}));

vi.mock('./encryption.js', () => ({
  encryptPhone: (phone: string) => `encrypted_${phone}`,
}));

vi.mock('./deliveryTemplateService.js', () => ({
  sendDeliveryTemplate: vi.fn(),
}));

describe('processNormalizedEvent - Consent Gate', () => {
  const mockSupabase = {
    from: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    single: vi.fn(),
    insert: vi.fn().mockReturnThis(),
    update: vi.fn().mockReturnThis(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    (getSupabaseServiceClient as any).mockReturnValue(mockSupabase);
  });

  const baseEvent = {
    merchant_id: 'merchant_123',
    source: 'shopify',
    event_type: 'order_delivered',
    occurred_at: new Date().toISOString(),
    external_order_id: 'order_456',
    customer: {
      phone: '+905551234567',
      name: 'Test Customer',
    },
    order: {
      status: 'delivered',
      delivered_at: new Date().toISOString(),
    },
    items: [
      { external_product_id: 'prod_789', name: 'Test Product' }
    ],
    consent_status: 'pending', // Default
  };

  it('should SCHEDULE messages if user consent is opt_in', async () => {
    // Mock user lookup (found with opt_in)
    mockSupabase.single
      .mockResolvedValueOnce({ data: { id: 'user_123' }, error: null }) // Look up user (found)
      .mockResolvedValueOnce({ data: { id: 'order_123' }, error: null }) // Look up order (found)
      .mockResolvedValueOnce({ data: { consent_status: 'opt_in' }, error: null }); // Look up user consent for scheduling

    await processNormalizedEvent({ ...baseEvent, consent_status: 'opt_in' } as any);

    expect(scheduleOrderMessages).toHaveBeenCalled();
    expect(scheduleUserMessage).toHaveBeenCalledWith(
      expect.objectContaining({ messageType: 'welcome', orderId: 'order_123', productIds: ['prod_789'], isTest: false })
    );
  });

  it.each([
    ['today', 0, 1],
    ['months ago', 90, 0],
  ])('an imported order delivered %s gets its guide only while it is timely', async (_label, daysAgo, welcomes) => {
    mockSupabase.single
      .mockResolvedValueOnce({ data: { id: 'user_123' }, error: null })
      .mockResolvedValueOnce({ data: { id: 'order_123' }, error: null })
      .mockResolvedValueOnce({ data: { consent_status: 'opt_in' }, error: null });
    const delivered_at = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString();

    await processNormalizedEvent({ ...baseEvent, source: 'manual', order: { status: 'delivered', delivered_at } } as any);

    expect(scheduleUserMessage).toHaveBeenCalledTimes(welcomes);
  });

  it('should NOT schedule messages if user consent is opt_out', async () => {
    // Mock user lookup (found with opt_out)
    mockSupabase.single
      .mockResolvedValueOnce({ data: { id: 'user_123' }, error: null }) // Look up user
      .mockResolvedValueOnce({ data: { id: 'order_123' }, error: null }) // Look up order
      .mockResolvedValueOnce({ data: { consent_status: 'opt_out' }, error: null }); // Look up user consent

    await processNormalizedEvent({ ...baseEvent, consent_status: 'opt_out' } as any);

    expect(scheduleOrderMessages).not.toHaveBeenCalled();
    expect(scheduleUserMessage).not.toHaveBeenCalled();
  });

  it('should NOT schedule messages if user consent is pending', async () => {
    // Mock user lookup (found with pending)
    mockSupabase.single
      .mockResolvedValueOnce({ data: { id: 'user_123' }, error: null }) // Look up user
      .mockResolvedValueOnce({ data: { id: 'order_123' }, error: null }) // Look up order
      .mockResolvedValueOnce({ data: { consent_status: 'pending' }, error: null }); // Look up user consent

    await processNormalizedEvent({ ...baseEvent, consent_status: 'pending' } as any);

    expect(scheduleOrderMessages).not.toHaveBeenCalled();
    expect(scheduleUserMessage).not.toHaveBeenCalled();
  });
});

describe('processNormalizedEvent - delivery timing', () => {
  const mockSupabase = {
    from: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    single: vi.fn(),
    insert: vi.fn().mockReturnThis(),
    update: vi.fn().mockReturnThis(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    // Answers a test didn't use would leak into the next one.
    mockSupabase.single.mockReset();
    (getSupabaseServiceClient as any).mockReturnValue(mockSupabase);
  });

  const event = (eventType: string, order: Record<string, unknown>) => ({
    merchant_id: 'merchant_123',
    source: 'shopify',
    event_type: eventType,
    occurred_at: new Date().toISOString(),
    external_order_id: 'order_456',
    customer: { phone: '+905551234567', name: 'Test Customer' },
    order,
    items: [{ external_product_id: 'prod_789', name: 'Test Product' }],
  });
  const existingOrder = (status: string) => {
    mockSupabase.single
      .mockResolvedValueOnce({ data: { id: 'user_123' }, error: null })
      .mockResolvedValueOnce({ data: { id: 'order_123', status }, error: null })
      .mockResolvedValueOnce({ data: { consent_status: 'opt_in' }, error: null });
  };

  it('shipping queues the delivery fallback and sends nothing yet', async () => {
    existingOrder('created');
    await processNormalizedEvent(event('order_shipped', { status: 'fulfilled', shipped_at: new Date().toISOString() }) as any);

    expect(mockSupabase.update).toHaveBeenCalledWith(expect.objectContaining({ status: 'shipped' }));
    expect(queueDeliveryFallback).toHaveBeenCalledTimes(1);
    expect(scheduleOrderMessages).not.toHaveBeenCalled();
    expect(scheduleUserMessage).not.toHaveBeenCalled();
  });

  it('a second delivered event (the fallback after the carrier) starts nothing again', async () => {
    existingOrder('delivered');
    await processNormalizedEvent(
      event('order_delivered', { status: 'delivered', delivered_at: new Date().toISOString(), delivery_source: 'estimated' }) as any
    );

    expect(scheduleOrderMessages).not.toHaveBeenCalled();
    expect(scheduleUserMessage).not.toHaveBeenCalled();
  });

  it('never delivers a cancelled order', async () => {
    existingOrder('cancelled');
    await processNormalizedEvent(
      event('order_delivered', { status: 'delivered', delivered_at: new Date().toISOString(), delivery_source: 'estimated' }) as any
    );

    expect(mockSupabase.update).toHaveBeenCalledWith(expect.objectContaining({ status: 'cancelled' }));
    expect(scheduleOrderMessages).not.toHaveBeenCalled();
  });

  it('a late shipped event keeps a delivered order delivered', async () => {
    existingOrder('delivered');
    await processNormalizedEvent(event('order_shipped', { status: 'fulfilled' }) as any);

    expect(mockSupabase.update).toHaveBeenCalledWith(expect.objectContaining({ status: 'delivered' }));
    expect(queueDeliveryFallback).not.toHaveBeenCalled();
  });

  it('cancelling drops the scheduled messages', async () => {
    existingOrder('shipped');
    await processNormalizedEvent(event('order_cancelled', { status: 'paid' }) as any);

    expect(mockSupabase.update).toHaveBeenCalledWith(expect.objectContaining({ status: 'cancelled' }));
    expect(cancelOrderMessages).toHaveBeenCalledWith('order_123', 'merchant_123');
  });

  it('a return drops the scheduled messages too', async () => {
    existingOrder('delivered');
    await processNormalizedEvent(event('order_returned', { status: 'returned' }) as any);

    expect(cancelOrderMessages).toHaveBeenCalledWith('order_123', 'merchant_123');
  });

  it('the carrier delivery of a shipped order starts the post-delivery flow', async () => {
    existingOrder('shipped');
    await processNormalizedEvent(
      event('order_delivered', { status: 'delivered', delivered_at: new Date().toISOString(), delivery_source: 'carrier' }) as any
    );

    expect(scheduleOrderMessages).toHaveBeenCalledTimes(1);
    expect(scheduleUserMessage).toHaveBeenCalledWith(expect.objectContaining({ messageType: 'welcome', orderId: 'order_123' }));
  });
});


describe('processNormalizedEvent - failures are retried, not lost', () => {
  const mockSupabase = {
    from: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    single: vi.fn(),
    insert: vi.fn().mockReturnThis(),
    update: vi.fn().mockReturnThis(),
  };
  const now = new Date().toISOString();
  const event = (overrides: Record<string, unknown> = {}) =>
    ({
      merchant_id: 'merchant_123',
      source: 'shopify',
      event_type: 'order_delivered',
      occurred_at: now,
      external_order_id: '#1',
      customer: { phone: '+61491570156', shopify_customer_id: '42' },
      order: { status: 'delivered', delivered_at: now },
      items: [{ external_product_id: 'p1', name: 'Serum' }],
      ...overrides,
    }) as any;
  const found = (status: string, consent: string) =>
    mockSupabase.single
      .mockResolvedValueOnce({ data: { id: 'user_1' }, error: null })
      .mockResolvedValueOnce({ data: { id: 'order_1', status }, error: null })
      .mockResolvedValueOnce({ data: { consent_status: consent }, error: null });
  const savedStatuses = () => mockSupabase.update.mock.calls.map(([patch]) => patch.status).filter(Boolean);

  beforeEach(() => {
    vi.clearAllMocks();
    mockSupabase.single.mockReset();
    (getSupabaseServiceClient as any).mockReturnValue(mockSupabase);
  });

  it('marks the order delivered only after its messages are stored', async () => {
    found('shipped', 'opt_in');
    await processNormalizedEvent(event());
    expect(savedStatuses()).toEqual(['shipped', 'delivered']);
  });

  it('leaves the order undelivered when the welcome cannot be stored, so a retry sends it', async () => {
    found('shipped', 'opt_in');
    vi.mocked(scheduleUserMessage).mockRejectedValueOnce(new Error('database down'));
    await expect(processNormalizedEvent(event())).rejects.toThrow('database down');
    expect(savedStatuses()).toEqual(['shipped']);
  });

  it('goes on when only the queue is down: the reconciler adds the job', async () => {
    found('shipped', 'opt_in');
    vi.mocked(scheduleUserMessage).mockRejectedValueOnce(new MessageEnqueueError(new Error('redis down')));
    expect((await processNormalizedEvent(event())).welcomeScheduled).toBe(true);
    expect(savedStatuses()).toEqual(['shipped', 'delivered']);
  });

  it('does not save "shipped" when the delivery fallback cannot be stored', async () => {
    found('created', 'opt_in');
    vi.mocked(queueDeliveryFallback).mockRejectedValueOnce(new Error('database down'));
    await expect(processNormalizedEvent(event({ event_type: 'order_shipped' }))).rejects.toThrow('database down');
    expect(savedStatuses()).toEqual([]);
  });

  it("messages the number that holds the customer's WhatsApp consent, not the shipping one", async () => {
    vi.mocked(shopifyConsentForOrder).mockResolvedValueOnce({ phoneNumber: '+447911123456', state: 'SUBSCRIBED', updatedAt: now });
    found('shipped', 'opt_in');
    await processNormalizedEvent(event());
    const hashes = mockSupabase.eq.mock.calls.filter(([column]) => column === 'phone_lookup_hash');
    expect(hashes[0][1]).toBe(normalizeAndHashPhone('+447911123456').phoneLookupHash);
  });

  it("a merchant's test is sent without an opt-in, once, and never after an opt-out", async () => {
    found('created', 'pending');
    expect((await processNormalizedEvent(event({ source: 'test' }))).welcomeScheduled).toBe(true);
    expect(scheduleUserMessage).toHaveBeenCalledWith(expect.objectContaining({ isTest: true }));
    expect(scheduleOrderMessages).not.toHaveBeenCalled();
    expect(applyConsentDecision).not.toHaveBeenCalled();

    vi.mocked(scheduleUserMessage).mockClear();
    found('created', 'opt_out');
    expect((await processNormalizedEvent(event({ source: 'test' }))).welcomeScheduled).toBe(false);
    expect(scheduleUserMessage).not.toHaveBeenCalled();
  });
});

describe('processNormalizedEvent - concurrent first orders', () => {
  it('reuses the row of the insert that won instead of failing on the unique index', async () => {
    vi.clearAllMocks();
    const mockSupabase: any = {
      from: vi.fn().mockReturnThis(),
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue({ data: [] }),
      single: vi.fn(),
      maybeSingle: vi.fn(),
      insert: vi.fn().mockReturnThis(),
      update: vi.fn().mockReturnThis(),
    };
    (getSupabaseServiceClient as any).mockReturnValue(mockSupabase);
    mockSupabase.single
      .mockResolvedValueOnce({ data: null, error: { code: 'PGRST116' } }) // hash lookup: none yet
      .mockResolvedValueOnce({ data: null, error: { code: '23505', message: 'duplicate key' } }) // insert lost the race
      .mockResolvedValueOnce({ data: null, error: null }) // order lookup: none
      .mockResolvedValueOnce({ data: { id: 'order_1' }, error: null }); // order insert
    mockSupabase.maybeSingle.mockResolvedValueOnce({ data: { id: 'user_winner' }, error: null });

    const result = await processNormalizedEvent({
      merchant_id: 'merchant_123',
      source: 'manual',
      event_type: 'order_created',
      occurred_at: new Date().toISOString(),
      external_order_id: 'order_1',
      customer: { phone: '0532 123 45 67', name: 'New Customer' },
      order: { status: 'created' },
      items: [],
    } as any);

    expect(result.userId).toBe('user_winner');
  });
});
