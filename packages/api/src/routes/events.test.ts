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
}));

import eventRoutes from './events.js';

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
