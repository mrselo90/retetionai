import { describe, it, expect, beforeEach, vi } from 'vitest';
import { authMiddleware, optionalAuthMiddleware } from './auth.js';
import { getSupabaseServiceClient } from '@recete/shared';

vi.mock('@recete/shared', () => ({
  getSupabaseServiceClient: vi.fn(),
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

describe('Auth Middleware', () => {
  let mockContext: any;
  let mockNext: any;
  let mockSupabase: any;

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.INTERNAL_SERVICE_SECRET;

    mockNext = vi.fn();
    mockContext = {
      req: {
        header: vi.fn(),
        path: '/api/products',
      },
      json: vi.fn(),
      set: vi.fn(),
    };

    mockSupabase = {
      auth: { getUser: vi.fn() },
      from: vi.fn().mockReturnThis(),
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      contains: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      // findShopifyIntegration ends in .order().limit(1), resolving to a list.
      limit: vi.fn(),
      maybeSingle: vi.fn(),
      insert: vi.fn().mockReturnThis(),
      single: vi.fn(),
    };

    vi.mocked(getSupabaseServiceClient).mockReturnValue(mockSupabase);
  });

  it('returns 401 if no auth header', async () => {
    mockContext.req.path = '/api/secure-resource';
    mockContext.req.header.mockReturnValue(undefined);

    await authMiddleware(mockContext, mockNext);

    expect(mockContext.json).toHaveBeenCalledWith(
      { error: 'Unauthorized: Missing authentication' },
      401
    );
    expect(mockNext).not.toHaveBeenCalled();
  });

  it('authenticates valid JWT', async () => {
    mockContext.req.header.mockImplementation((name: string) =>
      name === 'Authorization' ? 'Bearer valid-jwt-token' : undefined
    );
    mockSupabase.auth.getUser.mockResolvedValue({
      data: { user: { id: 'merchant-1', email: 'x@test.com' } },
      error: null,
    });
    mockSupabase.maybeSingle.mockResolvedValue({ data: { id: 'merchant-1' }, error: null });

    await authMiddleware(mockContext, mockNext);

    expect(mockContext.set).toHaveBeenCalledWith('merchantId', 'merchant-1');
    expect(mockContext.set).toHaveBeenCalledWith('authMethod', 'jwt');
    expect(mockNext).toHaveBeenCalled();
  });

  it('authenticates valid JWT on merchant settings route', async () => {
    mockContext.req.path = '/api/merchants/me';
    mockContext.req.header.mockImplementation((name: string) =>
      name === 'Authorization' ? 'Bearer valid-jwt-token' : undefined
    );
    mockSupabase.auth.getUser.mockResolvedValue({
      data: { user: { id: 'merchant-1', email: 'x@test.com' } },
      error: null,
    });
    mockSupabase.maybeSingle.mockResolvedValue({ data: { id: 'merchant-1' }, error: null });

    await authMiddleware(mockContext, mockNext);

    expect(mockContext.set).toHaveBeenCalledWith('merchantId', 'merchant-1');
    expect(mockContext.set).toHaveBeenCalledWith('authMethod', 'jwt');
    expect(mockNext).toHaveBeenCalled();
  });

  it('creates merchant record for first-time OAuth user', async () => {
    mockContext.req.header.mockImplementation((name: string) =>
      name === 'Authorization' ? 'Bearer valid-jwt-token' : undefined
    );
    mockSupabase.auth.getUser.mockResolvedValue({
      data: {
        user: {
          id: 'merchant-2',
          email: 'new@test.com',
          user_metadata: { full_name: 'New Merchant' },
        },
      },
      error: null,
    });
    mockSupabase.maybeSingle.mockResolvedValueOnce({ data: null, error: null });
    mockSupabase.single.mockResolvedValueOnce({ data: { id: 'merchant-2' }, error: null });

    await authMiddleware(mockContext, mockNext);

    expect(mockSupabase.insert).toHaveBeenCalledWith({
      id: 'merchant-2',
      name: 'New Merchant',
    });
    expect(mockNext).toHaveBeenCalled();
  });

  it('supports internal-secret auth on internal product route', async () => {
    process.env.INTERNAL_SERVICE_SECRET = 'secret-123';
    mockContext.req.path = '/api/products/enrich';
    mockSupabase.maybeSingle.mockResolvedValue({ data: { id: 'merchant-eval' }, error: null });
    mockContext.req.header.mockImplementation((name: string) => {
      if (name === 'X-Internal-Secret') return 'secret-123';
      if (name === 'X-Internal-Merchant-Id') return 'merchant-eval';
      return undefined;
    });

    await authMiddleware(mockContext, mockNext);

    expect(mockContext.set).toHaveBeenCalledWith('merchantId', 'merchant-eval');
    expect(mockContext.set).toHaveBeenCalledWith('authMethod', 'internal');
    expect(mockContext.set).toHaveBeenCalledWith('internalCall', true);
    expect(mockNext).toHaveBeenCalled();
  });

  it.each(['secret-124', 'secret-1234', 'secret'])(
    'rejects a wrong internal secret (%s) with 403',
    async (provided) => {
      process.env.INTERNAL_SERVICE_SECRET = 'secret-123';
      mockContext.req.path = '/api/products/enrich';
      mockContext.req.header.mockImplementation((name: string) => {
        if (name === 'X-Internal-Secret') return provided;
        if (name === 'X-Internal-Merchant-Id') return 'merchant-eval';
        return undefined;
      });

      await authMiddleware(mockContext, mockNext);

      expect(mockContext.json).toHaveBeenCalledWith(
        { error: 'Forbidden: Invalid internal secret' },
        403
      );
      expect(mockNext).not.toHaveBeenCalled();
    }
  );

  it('supports internal-secret auth on internal whatsapp route', async () => {
    process.env.INTERNAL_SERVICE_SECRET = 'secret-123';
    mockContext.req.path = '/api/whatsapp/inbound-events/event-1/process';
    mockSupabase.maybeSingle.mockResolvedValue({ data: { id: 'merchant-eval' }, error: null });
    mockContext.req.header.mockImplementation((name: string) => {
      if (name === 'X-Internal-Secret') return 'secret-123';
      if (name === 'X-Internal-Merchant-Id') return 'merchant-eval';
      return undefined;
    });

    await authMiddleware(mockContext, mockNext);

    expect(mockContext.set).toHaveBeenCalledWith('merchantId', 'merchant-eval');
    expect(mockContext.set).toHaveBeenCalledWith('authMethod', 'internal');
    expect(mockContext.set).not.toHaveBeenCalledWith('internalCall', true);
    expect(mockNext).toHaveBeenCalled();
  });

  it.each([
    '/api/integrations/shopify/merchant-overview',
    '/api/analytics/impact',
  ])('supports internal-secret auth on internal merchant route %s via shop domain lookup', async (path) => {
    process.env.INTERNAL_SERVICE_SECRET = 'secret-123';
    mockContext.req.path = path;
    mockSupabase.limit.mockResolvedValueOnce({
      data: [{ merchant_id: 'merchant-shop' }],
      error: null,
    });
    mockSupabase.maybeSingle.mockResolvedValueOnce({ data: { id: 'merchant-shop' }, error: null });
    mockContext.req.header.mockImplementation((name: string) => {
      if (name === 'X-Internal-Secret') return 'secret-123';
      if (name === 'X-Internal-Shop-Domain') return 'receteshop.myshopify.com';
      return undefined;
    });

    await authMiddleware(mockContext, mockNext);

    expect(mockContext.set).toHaveBeenCalledWith('merchantId', 'merchant-shop');
    expect(mockContext.set).toHaveBeenCalledWith('authMethod', 'internal');
    expect(mockNext).toHaveBeenCalled();
  });

  it('supports internal-secret auth on internal product route via shop domain lookup', async () => {
    process.env.INTERNAL_SERVICE_SECRET = 'secret-123';
    mockContext.req.path = '/api/products';
    mockSupabase.limit.mockResolvedValueOnce({
      data: [{ merchant_id: 'merchant-shop' }],
      error: null,
    });
    mockSupabase.maybeSingle.mockResolvedValueOnce({ data: { id: 'merchant-shop' }, error: null });
    mockContext.req.header.mockImplementation((name: string) => {
      if (name === 'X-Internal-Secret') return 'secret-123';
      if (name === 'X-Internal-Shop-Domain') return 'receteshop.myshopify.com';
      return undefined;
    });

    await authMiddleware(mockContext, mockNext);

    expect(mockContext.set).toHaveBeenCalledWith('merchantId', 'merchant-shop');
    expect(mockContext.set).toHaveBeenCalledWith('authMethod', 'internal');
    expect(mockContext.set).toHaveBeenCalledWith('internalCall', true);
    expect(mockNext).toHaveBeenCalled();
  });

  it('answers 500, not 403, when the shop lookup itself fails', async () => {
    // Regression guard for the duplicate-merchant loop. A failed lookup used to
    // fall through to 403; the Shopify shell reads 403 as "not provisioned" and
    // runs its bootstrap repair, which provisioned another merchant. One shop
    // reached 41 merchants in a day. A 500 is retried, not repaired.
    process.env.INTERNAL_SERVICE_SECRET = 'secret-123';
    mockContext.req.path = '/api/integrations/shopify/merchant-overview';
    mockSupabase.limit.mockResolvedValueOnce({
      data: null,
      error: { message: 'JSON object requested, multiple (or no) rows returned', code: 'PGRST116' },
    });
    mockContext.req.header.mockImplementation((name: string) => {
      if (name === 'X-Internal-Secret') return 'secret-123';
      if (name === 'X-Internal-Shop-Domain') return 'receteshop.myshopify.com';
      return undefined;
    });

    await authMiddleware(mockContext, mockNext);

    expect(mockContext.json).toHaveBeenCalledWith(
      expect.objectContaining({ error: 'Internal merchant validation failed' }),
      500
    );
    expect(mockNext).not.toHaveBeenCalled();
  });

  it('optionalAuth proceeds without auth', async () => {
    mockContext.req.path = '/api/public-resource';
    mockContext.req.header.mockReturnValue(undefined);

    await optionalAuthMiddleware(mockContext, mockNext);

    expect(mockNext).toHaveBeenCalled();
  });
});
