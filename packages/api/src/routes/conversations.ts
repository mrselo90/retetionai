/**
 * Conversation routes
 * List and view conversations
 */

import { Hono } from 'hono';
import { authMiddleware } from '../middleware/auth.js';
import { requireActiveSubscription } from '../middleware/billingMiddleware.js';
import { getSupabaseServiceClient, logger } from '@recete/shared';
import { decryptPhone } from '../lib/encryption.js';
import { sendWhatsAppMessage, getEffectiveWhatsAppCredentials } from '../lib/whatsapp.js';
import { addMessageToConversation } from '../lib/conversation.js';
import { logPersonalDataAccess } from '../lib/personalDataAudit.js';
import { getCachedApiResponse, invalidateApiCache, setCachedApiResponse } from '../lib/cache.js';

const conversations = new Hono();
const CONVERSATIONS_CACHE_TTL_SECONDS = 15;

// All routes require authentication
conversations.use('/*', authMiddleware);
conversations.use('/*', requireActiveSubscription as any);

/**
 * List conversations
 * GET /api/conversations?page=1&limit=100
 * Returns list of conversations with user info and last message, plus
 * total/page/limit so callers can page. Without page/limit it returns the
 * newest 100, as it always did.
 */
conversations.get('/', async (c) => {
  try {
    const merchantId = c.get('merchantId') as string;
    const authMethod = c.get('authMethod') as 'jwt' | 'shopify' | 'internal' | undefined;
    const rawPage = c.req.query('page');
    const rawLimit = c.req.query('limit');
    const page = Math.max(1, Number.parseInt(rawPage || '1', 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(rawLimit || '100', 10) || 100));
    const offset = (page - 1) * limit;
    const cacheKey = `conversations:${merchantId}`;
    // The default view keeps the bare key, which the reply route invalidates.
    // Paged views use their own keys and simply expire after the short TTL.
    const cacheParams = rawPage || rawLimit ? { page, limit } : undefined;
    const cached = (await getCachedApiResponse(cacheKey, cacheParams)) as { conversations: any[] } | null;

    if (cached) {
      logPersonalDataAccess({
        merchantId,
        authMethod,
        route: '/api/conversations',
        action: 'read',
        resource: 'conversation',
        recordCount: cached.conversations.length,
      });

      return c.json(cached);
    }

    const serviceClient = getSupabaseServiceClient();

    // Scope through the user join rather than loading every user id of the
    // merchant first: conversations.merchant_id is not set by every writer, so
    // it cannot be trusted on its own yet.
    const { data: conversationsData, error, count } = await serviceClient
      .from('conversations')
      .select(
        'id, user_id, order_id, updated_at, history, current_state, conversation_status, users!inner(merchant_id)',
        { count: 'exact' }
      )
      .eq('users.merchant_id', merchantId)
      .order('updated_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (error) {
      return c.json({ error: 'Failed to fetch conversations' }, 500);
    }

    // Get user info for each conversation
    const uniqueUserIds = [...new Set((conversationsData || []).map((c: any) => c.user_id))];
    const { data: usersData } = await serviceClient
      .from('users')
      .select('id, name, phone')
      .in('id', uniqueUserIds);

    const usersMap = new Map((usersData || []).map((u: any) => [u.id, u]));

    // Orders were never fetched, so the response only ever carried the order UUID
    // and the dashboard's order column rendered "-" even for order-linked
    // conversations. Batch-load them the same way users are loaded above.
    const uniqueOrderIds = [
      ...new Set((conversationsData || []).map((c: any) => c.order_id).filter(Boolean)),
    ];
    const ordersMap = new Map<string, any>();
    if (uniqueOrderIds.length > 0) {
      const { data: ordersData } = await serviceClient
        .from('orders')
        .select('id, external_order_id, status')
        .in('id', uniqueOrderIds);
      for (const order of ordersData || []) {
        ordersMap.set(order.id, order);
      }
    }

    // Format conversations with decrypted phone and last message
    const formattedConversations = (conversationsData || []).map((conv: any) => {
      const history = (conv.history as any[]) || [];
      const lastMessage = history.length > 0 ? history[history.length - 1] : null;

      const user = usersMap.get(conv.user_id);

      // Decrypt phone (for display)
      let phoneDisplay = 'N/A';
      try {
        if (user?.phone) {
          phoneDisplay = decryptPhone(user.phone);
        }
      } catch {
        phoneDisplay = '***';
      }

      // Determine sentiment from last message (simple heuristic)
      let sentiment: 'positive' | 'neutral' | 'negative' = 'neutral';
      if (lastMessage) {
        const content = lastMessage.content?.toLowerCase() || '';
        if (
          content.includes('teşekkür') ||
          content.includes('harika') ||
          content.includes('mükemmel') ||
          content.includes('thanks') ||
          content.includes('great') ||
          content.includes('perfect') ||
          content.includes('awesome')
        ) {
          sentiment = 'positive';
        } else if (
          content.includes('kötü') ||
          content.includes('şikayet') ||
          content.includes('problem') ||
          content.includes('bad') ||
          content.includes('complain') ||
          content.includes('issue') ||
          content.includes('wrong')
        ) {
          sentiment = 'negative';
        }
      }

      return {
        id: conv.id,
        userId: conv.user_id,
        orderId: conv.order_id,
        userName: user?.name || 'Guest User',
        phone: phoneDisplay,
        lastMessage: lastMessage
          ? {
              role: lastMessage.role,
              content: lastMessage.content,
              timestamp: lastMessage.timestamp,
            }
          : null,
        messageCount: history.length,
        lastMessageAt: conv.updated_at,
        order:
          conv.order_id && ordersMap.has(conv.order_id)
            ? {
                id: conv.order_id,
                external_order_id: ordersMap.get(conv.order_id)?.external_order_id ?? null,
                status: ordersMap.get(conv.order_id)?.status ?? null,
              }
            : null,
        status: conv.current_state || 'active',
        conversationStatus: conv.conversation_status || 'ai',
        sentiment,
      };
    });

    const payload = {
      conversations: formattedConversations,
      total: count ?? formattedConversations.length,
      page,
      limit,
    };

    logPersonalDataAccess({
      merchantId,
      authMethod,
      route: '/api/conversations',
      action: 'read',
      resource: 'conversation',
      recordCount: formattedConversations.length,
    });

    await setCachedApiResponse(cacheKey, payload, CONVERSATIONS_CACHE_TTL_SECONDS, cacheParams);
    return c.json(payload);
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
 * Get single conversation
 * GET /api/conversations/:id
 * Returns full conversation history
 */
conversations.get('/:id', async (c) => {
  try {
    const merchantId = c.get('merchantId') as string;
    const authMethod = c.get('authMethod') as 'jwt' | 'shopify' | 'internal' | undefined;
    const conversationId = c.req.param('id');
    const cacheKey = `conversation:${merchantId}:${conversationId}`;
    const cached = (await getCachedApiResponse(cacheKey)) as { conversation: any } | null;

    if (cached) {
      logPersonalDataAccess({
        merchantId,
        authMethod,
        route: '/api/conversations/:id',
        action: 'read',
        resource: 'conversation',
        targetUserId: cached.conversation.userId,
        targetConversationId: conversationId,
        recordCount: 1,
      });

      return c.json(cached);
    }

    const serviceClient = getSupabaseServiceClient();

    // Get conversation with user info
    const { data: conversation, error } = await serviceClient
      .from('conversations')
      .select(
        `
        id,
        user_id,
        order_id,
        history,
        current_state,
        conversation_status,
        assigned_to,
        escalated_at,
        created_at,
        updated_at,
        users!inner (
          id,
          name,
          phone,
          merchant_id
        )
      `
      )
      .eq('id', conversationId)
      .single();

    if (error || !conversation) {
      return c.json({ error: 'Conversation not found' }, 404);
    }

    // Get user info
    const { data: user, error: userError } = await serviceClient
      .from('users')
      .select('id, name, phone, merchant_id')
      .eq('id', conversation.user_id)
      .single();

    if (userError || !user) {
      return c.json({ error: 'User not found' }, 404);
    }

    // Verify merchant ownership
    if (user.merchant_id !== merchantId) {
      return c.json({ error: 'Unauthorized' }, 403);
    }

    // Decrypt phone
    let phoneDisplay = 'N/A';
    try {
      if (user?.phone) {
        phoneDisplay = decryptPhone(user.phone);
      }
    } catch {
      phoneDisplay = '***';
    }

    // Get order info if exists
    let orderInfo = null;
    if (conversation.order_id) {
      const { data: order } = await serviceClient
        .from('orders')
        .select('id, external_order_id, status, delivery_date')
        .eq('id', conversation.order_id)
        .single();

      if (order) {
        orderInfo = {
          id: order.id,
          externalOrderId: order.external_order_id,
          status: order.status,
          deliveryDate: order.delivery_date,
        };
      }
    }

    // Check for return prevention attempt on this conversation
    let returnPreventionAttempt = null;
    const { data: rpa } = await serviceClient
      .from('return_prevention_attempts')
      .select('id, outcome, trigger_message, created_at')
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (rpa) {
      returnPreventionAttempt = {
        id: rpa.id,
        outcome: rpa.outcome,
        triggerMessage: rpa.trigger_message,
        createdAt: rpa.created_at,
      };
    }

    const payload = {
      conversation: {
        id: conversation.id,
        userId: conversation.user_id,
        orderId: conversation.order_id,
        userName: user?.name || 'Guest User',
        phone: phoneDisplay,
        history: (conversation.history as any[]) || [],
        status: conversation.current_state || 'active',
        conversationStatus: conversation.conversation_status || 'ai',
        assignedTo: conversation.assigned_to,
        escalatedAt: conversation.escalated_at,
        createdAt: conversation.created_at,
        updatedAt: conversation.updated_at,
        order: orderInfo,
        returnPreventionAttempt,
      },
    };

    logPersonalDataAccess({
      merchantId,
      authMethod,
      route: '/api/conversations/:id',
      action: 'read',
      resource: 'conversation',
      targetUserId: user.id,
      targetConversationId: conversationId,
      recordCount: 1,
    });

    await setCachedApiResponse(cacheKey, payload, CONVERSATIONS_CACHE_TTL_SECONDS);
    return c.json(payload);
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
 * Reply to conversation (merchant sends message to user)
 * POST /api/conversations/:id/reply
 */
conversations.post('/:id/reply', async (c) => {
  try {
    const merchantId = c.get('merchantId') as string;
    const conversationId = c.req.param('id');
    const { text } = await c.req.json();

    if (!text) {
      return c.json({ error: 'text is required' }, 400);
    }

    const serviceClient = getSupabaseServiceClient();

    // Get conversation and verify ownership
    const { data: conversation, error: convError } = await serviceClient
      .from('conversations')
      .select('id, user_id, conversation_status')
      .eq('id', conversationId)
      .single();

    if (convError || !conversation) {
      return c.json({ error: 'Conversation not found' }, 404);
    }

    // Verify conversation belongs to merchant's user
    const { data: user, error: userError } = await serviceClient
      .from('users')
      .select('id, phone, merchant_id, consent_status')
      .eq('id', conversation.user_id)
      .single();

    if (userError || !user || user.merchant_id !== merchantId) {
      return c.json({ error: 'Unauthorized' }, 403);
    }

    // A customer who opted out (replied STOP, or asked the assistant to stop)
    // gets nothing more from this line, a typed reply included.
    if (user.consent_status === 'opt_out') {
      return c.json(
        { error: 'Customer has opted out of WhatsApp messages', code: 'customer_opted_out' },
        409
      );
    }

    // Nothing is mutated until the send succeeds.
    //
    // Previously the message was appended to history and the thread was flipped
    // to 'human' BEFORE the WhatsApp call. On a send failure — or when WhatsApp
    // was not configured at all — the reply was already in the transcript, so the
    // next poll rendered it exactly like a delivered message and the merchant
    // believed the customer had received it. The AI was also suppressed on that
    // thread from then on.
    const userPhone = decryptPhone(user.phone);

    const credentials = await getEffectiveWhatsAppCredentials(merchantId);
    if (!credentials) {
      return c.json({ error: 'WhatsApp not configured' }, 400);
    }

    // The merchant typed this, so it is not paced or counted like the
    // assistant's messages (wa-worker caps.go).
    const result = await sendWhatsAppMessage(
      { to: userPhone, text, typedByPerson: true },
      credentials
    );

    if (!result.success) {
      logger.warn({ merchantId, conversationId, error: result.error }, 'Merchant reply send failed');
      return c.json({ error: 'Failed to send message' }, 500);
    }

    // Delivered — now record it and hand the thread to the human.
    await addMessageToConversation(conversationId, 'merchant', text);

    if (conversation.conversation_status !== 'human') {
      await serviceClient
        .from('conversations')
        .update({
          conversation_status: 'human',
          escalated_at: new Date().toISOString(),
          escalation_reason: 'merchant_reply',
        })
        .eq('id', conversationId);
    }

    await invalidateApiCache(`conversations:${merchantId}`);
    await invalidateApiCache(`conversation:${merchantId}:${conversationId}`);
    await invalidateApiCache(`customer:${merchantId}:${conversation.user_id}`);
    return c.json({ success: true, messageId: result.messageId });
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
 * Update conversation status
 * PUT /api/conversations/:id/status
 */
conversations.put('/:id/status', async (c) => {
  try {
    const merchantId = c.get('merchantId') as string;
    const conversationId = c.req.param('id');
    const { status } = await c.req.json();

    // Validate status
    const validStatuses = ['ai', 'human', 'resolved'];
    if (!status || !validStatuses.includes(status)) {
      return c.json({ error: 'Invalid status. Must be one of: ai, human, resolved' }, 400);
    }

    const serviceClient = getSupabaseServiceClient();

    // Get conversation and verify ownership
    const { data: conversation, error: convError } = await serviceClient
      .from('conversations')
      .select('id, user_id')
      .eq('id', conversationId)
      .single();

    if (convError || !conversation) {
      return c.json({ error: 'Conversation not found' }, 404);
    }

    // Verify conversation belongs to merchant's user
    const { data: user, error: userError } = await serviceClient
      .from('users')
      .select('id, merchant_id')
      .eq('id', conversation.user_id)
      .single();

    if (userError || !user || user.merchant_id !== merchantId) {
      return c.json({ error: 'Unauthorized' }, 403);
    }

    // Build update object
    const updateData: Record<string, any> = {
      conversation_status: status,
      updated_at: new Date().toISOString(),
    };

    if (status === 'human') {
      updateData.escalated_at = new Date().toISOString();
      // Tells the merchant's takeover from the assistant's own hand-over
      // (lib/humanTakeover.ts).
      updateData.escalation_reason = 'merchant_takeover';
    }

    if (status === 'ai' || status === 'resolved') {
      updateData.assigned_to = null;
    }

    // Update conversation status
    const { error: updateError } = await serviceClient
      .from('conversations')
      .update(updateData)
      .eq('id', conversationId);

    if (updateError) {
      return c.json({ error: 'Failed to update status' }, 500);
    }

    await invalidateApiCache(`conversations:${merchantId}`);
    await invalidateApiCache(`conversation:${merchantId}:${conversationId}`);
    await invalidateApiCache(`customer:${merchantId}:${conversation.user_id}`);
    return c.json({ success: true, status });
  } catch (error) {
    return c.json(
      {
        error: 'Internal server error',
      },
      500
    );
  }
});

export default conversations;
