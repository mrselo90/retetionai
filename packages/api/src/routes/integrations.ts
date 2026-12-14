/**
 * Integration routes
 * CRUD operations for merchant integrations
 */

import { Hono } from 'hono';
import { getSupabaseServiceClient } from '@recete/shared';
import { authMiddleware } from '../middleware/auth.js';

const integrations = new Hono();

/**
 * Non-secret view of an integration's auth_data. Shopify rows hold the shop's
 * access/refresh tokens, other providers their API keys; none of that may reach
 * a browser. Only the shop domain and granted scope are exposed.
 */
export function publicAuthData(authData: unknown): { shop?: string; scope?: string } {
  if (!authData || typeof authData !== 'object' || Array.isArray(authData)) return {};
  const { shop, scope } = authData as { shop?: unknown; scope?: unknown };
  const out: { shop?: string; scope?: string } = {};
  if (typeof shop === 'string') out.shop = shop;
  if (typeof scope === 'string') out.scope = scope;
  return out;
}

// All routes require authentication
// integrations.use('/*', authMiddleware); // Removed global middleware to avoid affecting nested routes

/**
 * List All Integrations (Protected)
 * GET /api/integrations
 */
integrations.get('/', authMiddleware, async (c) => {
  try {
    const merchantId = c.get('merchantId') as string;

    const serviceClient = getSupabaseServiceClient();
    const { data: rawList, error } = await serviceClient
      .from('integrations')
      .select('id, provider, status, auth_type, created_at, updated_at, auth_data')
      .eq('merchant_id', merchantId)
      .order('created_at', { ascending: false });

    if (error) {
      return c.json({ error: 'Failed to fetch integrations' }, 500);
    }

    const integrationList = (rawList || []).map(
      (row: { auth_data?: unknown; provider?: string; [k: string]: unknown }) => {
        const { auth_data, ...rest } = row;
        const out: Record<string, unknown> = { ...rest };
        const { shop } = publicAuthData(auth_data);
        if (row.provider === 'shopify' && shop) {
          out.shop_domain = shop;
        }
        return out;
      }
    );

    return c.json({ integrations: integrationList });
  } catch (error) {
    return c.json(
      {
        error: 'Internal server error',
      },
      500
    );
  }
});

/**
 * Get Single Integration (Protected)
 * GET /api/integrations/:id
 */
integrations.get('/:id', authMiddleware, async (c) => {
  try {
    const merchantId = c.get('merchantId') as string;
    const integrationId = c.req.param('id');

    const serviceClient = getSupabaseServiceClient();
    const { data: integration, error } = await serviceClient
      .from('integrations')
      .select('id, provider, status, auth_type, auth_data, created_at, updated_at')
      .eq('id', integrationId)
      .eq('merchant_id', merchantId)
      .single();

    if (error || !integration) {
      return c.json({ error: 'Integration not found' }, 404);
    }

    // auth_data holds provider secrets (Shopify access/refresh tokens, API keys,
    // legacy WhatsApp credentials); return only its non-secret fields.
    const { auth_data, ...rest } = integration;
    const safeAuthData = publicAuthData(auth_data);
    return c.json({
      integration: {
        ...rest,
        auth_data: safeAuthData,
        ...(integration.provider === 'shopify' && safeAuthData.shop
          ? { shop_domain: safeAuthData.shop }
          : {}),
      },
    });
  } catch (error) {
    return c.json(
      {
        error: 'Internal server error',
      },
      500
    );
  }
});

/**
 * Create Integration (Protected)
 * POST /api/integrations
 */
integrations.post('/', authMiddleware, async (c) => {
  try {
    const merchantId = c.get('merchantId') as string;
    const body = await c.req.json();

    // Validate required fields
    const { provider, auth_type, auth_data } = body;

    if (!provider || typeof provider !== 'string') {
      return c.json({ error: 'provider is required and must be a string' }, 400);
    }

    // Validate provider
    // 'whatsapp' is gone with the Twilio/Meta integrations (2026-09-24).
    const validProviders = ['shopify', 'woocommerce', 'ticimax', 'manual'];
    if (!validProviders.includes(provider)) {
      return c.json(
        {
          error: `provider must be one of: ${validProviders.join(', ')}`,
        },
        400
      );
    }

    // A Shopify integration binds a shop domain to this merchant, and install-sync
    // later writes that shop's access token into the row it finds. Only the OAuth
    // callback and install-sync, which prove control of the shop, may create one.
    if (provider === 'shopify') {
      return c.json({ error: 'Shopify integrations are created by installing the Shopify app' }, 400);
    }

    if (!auth_type || typeof auth_type !== 'string') {
      return c.json({ error: 'auth_type is required and must be a string' }, 400);
    }

    // Validate auth_type
    const validAuthTypes = ['oauth', 'api_key', 'token'];
    if (!validAuthTypes.includes(auth_type)) {
      return c.json(
        {
          error: `auth_type must be one of: ${validAuthTypes.join(', ')}`,
        },
        400
      );
    }

    if (!auth_data || typeof auth_data !== 'object' || Array.isArray(auth_data)) {
      return c.json({ error: 'auth_data is required and must be an object' }, 400);
    }

    // Check if integration already exists for this provider
    const serviceClient = getSupabaseServiceClient();
    const { data: existing } = await serviceClient
      .from('integrations')
      .select('id')
      .eq('merchant_id', merchantId)
      .eq('provider', provider)
      .single();

    if (existing) {
      return c.json(
        {
          error: `Integration for provider '${provider}' already exists`,
        },
        409
      );
    }

    // Create integration
    const { data: integration, error } = await serviceClient
      .from('integrations')
      .insert({
        merchant_id: merchantId,
        provider,
        status: 'pending', // Default status
        auth_type,
        auth_data,
      })
      .select('id, provider, status, auth_type, created_at, updated_at')
      .single();

    if (error) {
      return c.json({ error: 'Failed to create integration' }, 500);
    }

    return c.json({ integration }, 201);
  } catch (error) {
    return c.json(
      {
        error: 'Internal server error',
      },
      500
    );
  }
});

/**
 * Update Integration (Protected)
 * PUT /api/integrations/:id
 */
integrations.put('/:id', authMiddleware, async (c) => {
  try {
    const merchantId = c.get('merchantId') as string;
    const integrationId = c.req.param('id');
    const body = await c.req.json();

    // Validate allowed fields
    const allowedFields = ['status', 'auth_data'];
    const updates: Record<string, any> = {};

    if (body.status !== undefined) {
      const validStatuses = ['pending', 'active', 'error', 'disabled'];
      if (!validStatuses.includes(body.status)) {
        return c.json(
          {
            error: `status must be one of: ${validStatuses.join(', ')}`,
          },
          400
        );
      }
      updates.status = body.status;
    }

    if (body.auth_data !== undefined) {
      if (typeof body.auth_data !== 'object' || Array.isArray(body.auth_data)) {
        return c.json({ error: 'auth_data must be an object' }, 400);
      }
      updates.auth_data = body.auth_data;
    }

    if (Object.keys(updates).length === 0) {
      return c.json({ error: 'No valid fields to update' }, 400);
    }

    const serviceClient = getSupabaseServiceClient();

    // Verify integration belongs to merchant
    const { data: existing } = await serviceClient
      .from('integrations')
      .select('id, provider')
      .eq('id', integrationId)
      .eq('merchant_id', merchantId)
      .single();

    if (!existing) {
      return c.json({ error: 'Integration not found' }, 404);
    }

    if ((existing as { provider?: string }).provider === 'whatsapp') {
      return c.json({ error: 'WhatsApp provider integrations are no longer supported' }, 410);
    }

    // auth_data on a Shopify row holds the shop domain and its access token; only
    // OAuth and install-sync may set it (see POST above).
    if ((existing as { provider?: string }).provider === 'shopify' && updates.auth_data) {
      return c.json({ error: 'Shopify credentials are managed by the Shopify app install' }, 400);
    }

    // Update integration
    const { data: integration, error } = await serviceClient
      .from('integrations')
      .update(updates)
      .eq('id', integrationId)
      .eq('merchant_id', merchantId)
      .select('id, provider, status, auth_type, created_at, updated_at')
      .single();

    if (error) {
      return c.json({ error: 'Failed to update integration' }, 500);
    }

    return c.json({ integration });
  } catch (error) {
    return c.json(
      {
        error: 'Internal server error',
      },
      500
    );
  }
});

/**
 * Delete Integration (Protected)
 * DELETE /api/integrations/:id
 */
integrations.delete('/:id', authMiddleware, async (c) => {
  try {
    const merchantId = c.get('merchantId') as string;
    const integrationId = c.req.param('id');

    const serviceClient = getSupabaseServiceClient();

    // Verify integration belongs to merchant
    const { data: existing } = await serviceClient
      .from('integrations')
      .select('id')
      .eq('id', integrationId)
      .eq('merchant_id', merchantId)
      .single();

    if (!existing) {
      return c.json({ error: 'Integration not found' }, 404);
    }

    // Delete integration
    const { error } = await serviceClient
      .from('integrations')
      .delete()
      .eq('id', integrationId)
      .eq('merchant_id', merchantId);

    if (error) {
      return c.json({ error: 'Failed to delete integration' }, 500);
    }

    return c.json({ message: 'Integration deleted successfully' });
  } catch (error) {
    return c.json(
      {
        error: 'Internal server error',
      },
      500
    );
  }
});

export default integrations;
