/**
 * Analytics routes
 * Dashboard statistics and analytics
 */

import { Hono } from 'hono';
import { authMiddleware } from '../middleware/auth.js';
import { getSupabaseServiceClient } from '@recete/shared';
import { getCache, setCache } from '../lib/cache.js';
import { getMerchantImpact, normalizeImpactDays } from '../lib/merchantImpact.js';
import { buildDailyActivity, toUtcDay, type ActivityConversation } from '../lib/dailyActivity.js';
import { fetchAllRows } from '../lib/fetchAllRows.js';

const analytics = new Hono();

// All routes require authentication
analytics.use('/*', authMiddleware);

/**
 * Get Analytics Dashboard Data
 * GET /api/analytics/dashboard?startDate=...&endDate=...
 */
analytics.get('/dashboard', async (c) => {
  try {
    const merchantId = c.get('merchantId') as string;
    const today = new Date().toISOString().slice(0, 10);
    const monthAgo = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
    const startDate = toUtcDay(c.req.query('startDate') || '') ?? monthAgo;
    const endDate = toUtcDay(c.req.query('endDate') || '') ?? today;

    // Check cache first (5 minute cache)
    // v2: the numbers changed meaning; do not serve ones cached before that.
    const cacheKey = `v2:${merchantId}:${startDate}:${endDate}`;
    const cached = await getCache<any>('analytics_dashboard', cacheKey);
    if (cached) {
      return c.json(cached);
    }

    const serviceClient = getSupabaseServiceClient();

    // Both days are inclusive.
    const rangeStart = new Date(startDate);
    const rangeEndExclusive = new Date(Date.parse(endDate) + 86_400_000);

    // Every conversation that can hold a message from the range: begun before it
    // ends, touched after it starts. The messages are then dated one by one.
    const conversations = await fetchAllRows<ActivityConversation>((from, to) =>
      serviceClient
        .from('conversations')
        .select('id, user_id, history, users!inner(merchant_id)')
        .eq('users.merchant_id', merchantId)
        .gte('updated_at', rangeStart.toISOString())
        .lt('created_at', rangeEndExclusive.toISOString())
        .order('id')
        .range(from, to)
    );
    const { dau, messageVolume } = buildDailyActivity(conversations, startDate, endDate);

    // Average sentiment within the selected range.
    const { data: analyticsEvents } = await serviceClient
      .from('analytics_events')
      .select('sentiment_score, created_at')
      .eq('merchant_id', merchantId)
      .gte('created_at', rangeStart.toISOString())
      .lt('created_at', rangeEndExclusive.toISOString())
      .not('sentiment_score', 'is', null);

    const avgSentiment = analyticsEvents && analyticsEvents.length > 0
      ? analyticsEvents.reduce((sum, e) => sum + (Number(e.sentiment_score) || 0), 0) / analyticsEvents.length
      : 0;

    /*
     * Customers and interaction rate are all-time, not scoped to the range: the
     * whole customer book, and how many of them have ever written. The page
     * shows them under "All time". Customers are counted, not conversations:
     * one with two orders has two conversations.
     */
    const { count: totalUsers } = await serviceClient
      .from('users')
      .select('*', { count: 'exact', head: true })
      .eq('merchant_id', merchantId);

    const customerConversations = await fetchAllRows<{ user_id: string }>((from, to) =>
      serviceClient
        .from('conversations')
        .select('id, user_id, users!inner(merchant_id)')
        .eq('users.merchant_id', merchantId)
        .contains('history', JSON.stringify([{ role: 'user' }]))
        .order('id')
        .range(from, to)
    );
    const engagedUsers = new Set(customerConversations.map((row) => row.user_id)).size;

    const interactionRate = totalUsers ? Math.round((engagedUsers / totalUsers) * 100) : 0;

    // Return rate (orders with status 'returned' / total orders) within the selected range.
    const { count: totalOrders } = await serviceClient
      .from('orders')
      .select('*', { count: 'exact', head: true })
      .eq('merchant_id', merchantId)
      .gte('created_at', rangeStart.toISOString())
      .lt('created_at', rangeEndExclusive.toISOString());

    const { count: returnedOrders } = await serviceClient
      .from('orders')
      .select('*', { count: 'exact', head: true })
      .eq('merchant_id', merchantId)
      .eq('status', 'returned')
      .gte('created_at', rangeStart.toISOString())
      .lt('created_at', rangeEndExclusive.toISOString());

    const returnRate = totalOrders && totalOrders > 0
      ? Math.round((returnedOrders || 0) / totalOrders * 100)
      : 0;

    const result = {
      period: {
        startDate,
        endDate,
      },
      dau,
      messageVolume,
      metrics: {
        avgSentiment: Math.round(avgSentiment * 100) / 100,
        interactionRate,
        engagedUsers,
        returnRate,
        totalUsers: totalUsers || 0,
        totalOrders: totalOrders || 0,
      },
    };

    // Cache for 5 minutes (300 seconds)
    await setCache('analytics_dashboard', cacheKey, result, 300);

    return c.json(result);
  } catch (error) {
    console.error('Analytics dashboard error:', error);
    return c.json({
      error: 'Internal server error',
    }, 500);
  }
});

/**
 * ROI Dashboard
 * GET /api/analytics/roi
 * Returns saved returns, repeat purchases, and ROI metrics
 */
analytics.get('/roi', async (c) => {
  try {
    const merchantId = c.get('merchantId') as string;
    const serviceClient = getSupabaseServiceClient();

    const { count: totalUsers } = await serviceClient
      .from('users')
      .select('id', { count: 'exact', head: true })
      .eq('merchant_id', merchantId);

    if (!totalUsers) {
      return c.json({
        roi: {
          savedReturns: 0,
          repeatPurchases: 0,
          totalConversations: 0,
          resolvedConversations: 0,
          messagesTotal: 0,
          avgSentiment: 0,
          interactionRate: 0,
        },
      });
    }

    const allConversations = await fetchAllRows<
      ActivityConversation & { conversation_status: string | null }
    >((from, to) =>
      serviceClient
        .from('conversations')
        .select('id, user_id, history, conversation_status, users!inner(merchant_id)')
        .eq('users.merchant_id', merchantId)
        .order('id')
        .range(from, to)
    );

    const conversationsTotal = allConversations.length;
    const resolvedCount = allConversations.filter(
      (conversation) => conversation.conversation_status === 'resolved'
    ).length;
    const totalMessageCount = allConversations.reduce(
      (sum, { history }) => sum + (Array.isArray(history) ? history.length : 0),
      0
    );

    // Saved returns: use structured return_prevention_attempts data
    const { count: savedReturns } = await serviceClient
      .from('return_prevention_attempts')
      .select('id', { count: 'exact', head: true })
      .eq('merchant_id', merchantId)
      .eq('outcome', 'prevented');

    // Repeat purchases: users with conversations who have >1 order
    const repeatData = await fetchAllRows<{ user_id: string | null }>((from, to) =>
      serviceClient
        .from('orders')
        .select('id, user_id')
        .eq('merchant_id', merchantId)
        .order('id')
        .range(from, to)
    );

    const ordersByUser = new Map<string, number>();
    repeatData.forEach(({ user_id }) => {
      if (user_id) ordersByUser.set(user_id, (ordersByUser.get(user_id) || 0) + 1);
    });

    // Users with conversations
    const usersWithConvs = new Set(allConversations.map((conversation) => conversation.user_id));
    let repeatPurchases = 0;
    ordersByUser.forEach((count, uid) => {
      if (usersWithConvs.has(uid) && count > 1) repeatPurchases++;
    });

    // Avg sentiment from analytics_events
    const { data: sentimentEvents } = await serviceClient
      .from('analytics_events')
      .select('sentiment_score')
      .eq('merchant_id', merchantId)
      .not('sentiment_score', 'is', null);

    const avgSentiment = sentimentEvents && sentimentEvents.length > 0
      ? sentimentEvents.reduce((sum: number, e: any) => sum + (Number(e.sentiment_score) || 0), 0) / sentimentEvents.length
      : 0;

    const interactionRate = Math.round((usersWithConvs.size / totalUsers) * 100);

    return c.json({
      roi: {
        savedReturns: savedReturns || 0,
        repeatPurchases,
        totalConversations: conversationsTotal,
        resolvedConversations: resolvedCount,
        messagesTotal: totalMessageCount,
        avgSentiment: Math.round(avgSentiment * 100) / 100,
        interactionRate,
        usersWithConversations: usersWithConvs.size,
        totalUsers,
      },
    });
  } catch (error) {
    return c.json({
      error: 'Internal server error',
    }, 500);
  }
});

/**
 * Impact panel: what Recete did over the last 7, 30 or 90 days, as counts.
 * GET /api/analytics/impact?days=30
 */
analytics.get('/impact', async (c) => {
  try {
    const merchantId = c.get('merchantId') as string;
    const days = normalizeImpactDays(c.req.query('days'));
    const cacheKey = `${merchantId}:${days}`;
    const cached = await getCache<any>('analytics_impact', cacheKey);
    if (cached) return c.json({ impact: cached });
    const impact = await getMerchantImpact(merchantId, days);
    await setCache('analytics_impact', cacheKey, impact, 300);
    return c.json({ impact });
  } catch (error) {
    return c.json({ error: 'Internal server error' }, 500);
  }
});

/**
 * Return Prevention Analytics
 * GET /api/analytics/return-prevention
 */
analytics.get('/return-prevention', async (c) => {
  try {
    const merchantId = c.get('merchantId') as string;
    const serviceClient = getSupabaseServiceClient();

    const { data: attempts, error } = await serviceClient
      .from('return_prevention_attempts')
      .select('id, outcome, product_id, order_id')
      .eq('merchant_id', merchantId);

    if (error) {
      return c.json({ error: 'Failed to fetch prevention data' }, 500);
    }

    const all = attempts || [];
    const prevented = all.filter((a: any) => a.outcome === 'prevented').length;
    const returned = all.filter((a: any) => a.outcome === 'returned').length;
    const escalated = all.filter((a: any) => a.outcome === 'escalated').length;
    const pending = all.filter((a: any) => a.outcome === 'pending').length;
    const totalAttempts = all.length;
    const preventionRate = totalAttempts > 0 ? Math.round((prevented / totalAttempts) * 1000) / 10 : 0;

    // Compute average order value for prevented revenue estimate
    let averageOrderValue = 0;
    let preventedRevenue = 0;

    const { data: orderStats } = await serviceClient
      .from('orders')
      .select('id')
      .eq('merchant_id', merchantId);

    const totalOrders = orderStats?.length || 0;

    // If we can get order amounts from external_events, use them; otherwise use count-based estimate
    // For now, use a simple count and let the frontend display it
    if (totalOrders > 0) {
      // Estimate: average order value from merchant's total revenue / orders
      // Since we don't store order amounts directly, we use a placeholder
      averageOrderValue = 0;
      preventedRevenue = 0;
    }

    // Top products by prevention attempts
    const productAttempts = new Map<string, { attempts: number; prevented: number }>();
    all.forEach((a: any) => {
      if (a.product_id) {
        const existing = productAttempts.get(a.product_id) || { attempts: 0, prevented: 0 };
        existing.attempts++;
        if (a.outcome === 'prevented') existing.prevented++;
        productAttempts.set(a.product_id, existing);
      }
    });

    const productIds = [...productAttempts.keys()];
    let topProducts: Array<{ productId: string; productName: string; attempts: number; prevented: number }> = [];

    if (productIds.length > 0) {
      const { data: products } = await serviceClient
        .from('products')
        .select('id, name')
        .in('id', productIds);

      const productNameMap = new Map((products || []).map((p: any) => [p.id, p.name]));

      topProducts = [...productAttempts.entries()]
        .map(([id, stats]) => ({
          productId: id,
          productName: productNameMap.get(id) || 'Unknown',
          attempts: stats.attempts,
          prevented: stats.prevented,
        }))
        .sort((a, b) => b.attempts - a.attempts)
        .slice(0, 10);
    }

    return c.json({
      totalAttempts,
      prevented,
      returned,
      escalated,
      pending,
      preventionRate,
      preventedRevenue,
      averageOrderValue,
      topProducts,
    });
  } catch (error) {
    return c.json({
      error: 'Internal server error',
    }, 500);
  }
});

export default analytics;
