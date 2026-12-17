/**
 * Team management routes
 *
 * Team members are not available yet: merchant_members rows are not honoured by
 * the auth middleware (a member signing in does not get the merchant's
 * context), so these routes granted nothing. The invite route could still be
 * used to send Supabase invite emails to arbitrary addresses and, through the
 * instant `accepted_at` on existing accounts, to probe whether an email had an
 * account. The mutating routes are disabled until membership is enforced by
 * auth; the list route returns no contact details and nothing that depends on
 * whether an account exists.
 */

import { Hono } from 'hono';
import { authMiddleware } from '../middleware/auth.js';
import { getSupabaseServiceClient, logger } from '@recete/shared';

const members = new Hono();
members.use('/*', authMiddleware);

const NOT_AVAILABLE = { error: 'Team members are not available yet' } as const;

/**
 * List team members
 * GET /api/merchants/me/members
 */
members.get('/', async (c) => {
  try {
    const merchantId = c.get('merchantId') as string;
    const serviceClient = getSupabaseServiceClient();

    const { data, error } = await serviceClient
      .from('merchant_members')
      .select('id, role, invited_at')
      .eq('merchant_id', merchantId)
      .order('created_at', { ascending: true });

    if (error) {
      logger.error({ code: error.code, merchantId }, 'Failed to fetch members');
      return c.json({ error: 'Failed to fetch members' }, 500);
    }

    const formattedMembers = (data || []).map((m: { id: string; role: string; invited_at: string | null }) => ({
      id: m.id,
      role: m.role,
      invitedAt: m.invited_at,
    }));

    return c.json({ members: formattedMembers, available: false });
  } catch (error) {
    logger.error({ error }, 'List members failed');
    return c.json({ error: 'Internal server error' }, 500);
  }
});

/**
 * POST /api/merchants/me/members/invite
 * PUT /api/merchants/me/members/:id
 * DELETE /api/merchants/me/members/:id
 */
members.post('/invite', (c) => c.json(NOT_AVAILABLE, 501));
members.put('/:id', (c) => c.json(NOT_AVAILABLE, 501));
members.delete('/:id', (c) => c.json(NOT_AVAILABLE, 501));

export default members;
