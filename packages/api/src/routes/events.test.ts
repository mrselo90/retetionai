import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';

vi.mock('../middleware/auth.js', () => ({
  authMiddleware: vi.fn(async (c: any) => c.json({ error: 'Unauthorized' }, 401)),
}));

vi.mock('@recete/shared', () => ({
  getSupabaseServiceClient: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('../lib/orderProcessor.js', () => ({
  processExternalEvents: vi.fn(async () => ({ processed: 0, failed: 0 })),
  processNormalizedEvent: vi.fn(),
  claimExternalEvent: vi.fn(async () => true),
  releaseExternalEventClaim: vi.fn(),
}));

vi.mock('../lib/messageScheduler.js', () => ({
  requeueScheduledTask: vi.fn(async () => ({ requeued: true })),
}));

import eventRoutes from './events.js';
import { getSupabaseServiceClient } from '@recete/shared';
import {
  claimExternalEvent,
  processNormalizedEvent,
  releaseExternalEventClaim,
} from '../lib/orderProcessor.js';

const app = new Hono().route('/api/events', eventRoutes);

function post(secret: string) {
  return app.request('/api/events/process', {
    method: 'POST',
    headers: { 'X-Internal-Secret': secret, 'X-Internal-Merchant-Id': 'merchant-1' },
    body: '{}',
  });
}

describe('events internal-secret gate', () => {
  beforeEach(() => {
    process.env.INTERNAL_SERVICE_SECRET = 'secret-123';
    delete process.env.PLATFORM_INTERNAL_SECRET;
  });

  it('accepts the configured secret', async () => {
    expect((await post('secret-123')).status).toBe(200);
  });

  it.each(['secret-124', 'secret-1234', 's'])('rejects %s with 403', async (secret) => {
    expect((await post(secret)).status).toBe(403);
  });
});

describe('POST /api/events/:id/process claim', () => {
  const row = (processed_at: string | null) => ({
    data: { id: 'ev-1', merchant_id: 'merchant-1', payload: { a: 1 }, processed_at },
    error: null,
  });
  let single: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.INTERNAL_SERVICE_SECRET = 'secret-123';
    single = vi.fn();
    const chain: any = {
      from: () => chain,
      select: () => chain,
      update: () => chain,
      eq: () => chain,
      single,
      then: (resolve: (v: unknown) => void) => resolve({ error: null }),
    };
    (getSupabaseServiceClient as any).mockReturnValue(chain);
  });

  const processOne = () =>
    app.request('/api/events/ev-1/process', {
      method: 'POST',
      headers: { 'X-Internal-Secret': 'secret-123', 'X-Internal-Merchant-Id': 'merchant-1' },
      body: '{}',
    });

  it('skips an event that is already processed', async () => {
    single.mockResolvedValueOnce(row('2026-12-17T10:00:00Z'));
    const res = await processOne();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ alreadyProcessed: true });
    expect(claimExternalEvent).not.toHaveBeenCalled();
    expect(processNormalizedEvent).not.toHaveBeenCalled();
  });

  it('answers 409 while another worker holds the claim', async () => {
    single.mockResolvedValueOnce(row(null));
    vi.mocked(claimExternalEvent).mockResolvedValueOnce(false);
    const res = await processOne();
    expect(res.status).toBe(409);
    expect(processNormalizedEvent).not.toHaveBeenCalled();
  });

  it('releases the claim when processing fails', async () => {
    single.mockResolvedValueOnce(row(null));
    vi.mocked(processNormalizedEvent).mockRejectedValueOnce(new Error('boom'));
    const res = await processOne();
    expect(res.status).toBe(500);
    expect(releaseExternalEventClaim).toHaveBeenCalledWith(expect.anything(), 'ev-1', 'merchant-1');
  });
});
