import './loadEnv.js';

import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { timingSafeEqual } from 'crypto';
import { swaggerUI } from '@hono/swagger-ui';
import { getSupabaseClient, getRedisCommandClient } from '@recete/shared';
import authRoutes from './routes/auth.js';
import merchantRoutes from './routes/merchants.js';
import integrationRoutes from './routes/integrations.js';
import shopifyRoutes from './routes/shopify.js';
import webhookRoutes from './routes/webhooks.js';
import eventRoutes from './routes/events.js';
import csvRoutes from './routes/csv.js';
import productRoutes from './routes/products.js';
import ragRoutes from './routes/rag.js';
import whatsappRoutes from './routes/whatsapp.js';
import whatsappConnectionRoutes from './routes/whatsappConnection.js';
import waWorkerRoutes from './routes/waWorker.js';
import messageRoutes from './routes/messages.js';
import conversationRoutes from './routes/conversations.js';
import analyticsRoutes from './routes/analytics.js';
import gdprRoutes from './routes/gdpr.js';
import billingRoutes from './routes/billing.js';
import customerRoutes from './routes/customers.js';
import memberRoutes from './routes/members.js';
import adminRoutes from './routes/admin.js';
import shopifyGdprRoutes from './routes/shopifyGdpr.js';
import answerRoutes from './routes/answer.js';
import testRoutes from './routes/test.js';
import { rateLimitMiddleware, authRateLimitMiddleware } from './middleware/rateLimit.js';
import { securityHeadersMiddleware } from './middleware/securityHeaders.js';
import { loggerMiddleware } from './middleware/logger.js';
import { metricsMiddleware } from './middleware/metricsMiddleware.js';
import { cacheMiddleware } from './middleware/cacheMiddleware.js';
import { httpsMiddleware } from './middleware/https.js';
import { register } from './lib/metrics.js';
import { getPlatformCorporateWhatsAppSettings } from './lib/runtimeModelSettings.js';

if (process.env.NODE_ENV === 'production') {
  /*
   * ENCRYPTION_KEY used to only warn here and let the process start anyway.
   * lib/encryption.ts would then mint a random per-process key the first time a
   * phone number was actually encrypted or decrypted — silently, hours or days
   * into the process's life, well after anyone was watching the boot log. That
   * gap is exactly how four customers' phone numbers ended up unrecoverable:
   * a stray invalid key in one .env file shadowed the valid one in another, the
   * process kept running, and every restart threw away whatever key the
   * previous one had picked. Failing at boot means ops finds out from a crashed
   * deploy, not from a merchant asking why the customers screen shows "***".
   */
  if (
    !process.env.ENCRYPTION_KEY?.trim() ||
    !/^[0-9a-fA-F]{64}$/.test(process.env.ENCRYPTION_KEY)
  ) {
    console.error(
      '✖ ENCRYPTION_KEY is missing or invalid (must be 64 hex characters). Refusing to start: this key protects customer phone numbers, and running without it risks writing data that can never be decrypted again.'
    );
    process.exit(1);
  }
}

const app = new Hono();

// Logger middleware (apply first to capture all requests)
app.use('/*', loggerMiddleware);

// Request metrics (Prometheus registry in lib/metrics.ts, served at /metrics)
app.use('/*', metricsMiddleware);

// HTTPS enforcement (in production, before other middleware)
if (process.env.NODE_ENV === 'production') {
  app.use('/*', httpsMiddleware);
}

// Security headers
app.use('/*', securityHeadersMiddleware);

// CORS middleware (with environment-based origins)
app.use('/*', async (c, next) => {
  const origin = c.req.header('Origin');

  // Get allowed origins from environment variable
  // Format: "http://localhost:3000,https://app.recete.co.uk,https://staging.recete.co.uk"
  const allowedOriginsEnv = process.env.ALLOWED_ORIGINS;
  const allowedOrigins = allowedOriginsEnv
    ? allowedOriginsEnv.split(',').map((o) => o.trim())
    : ['http://localhost:3000', 'http://localhost:3001', 'http://127.0.0.1:3000']; // Default for development

  // Always set CORS headers (even if origin is not in list for development)
  // In production, only allow specific origins
  const isDevelopment = process.env.NODE_ENV !== 'production';

  if (isDevelopment) {
    // In development, allow any localhost origin
    if (origin && (origin.includes('localhost') || origin.includes('127.0.0.1'))) {
      c.header('Access-Control-Allow-Origin', origin);
    } else if (origin) {
      c.header('Access-Control-Allow-Origin', origin);
    } else {
      // No origin header (e.g., Postman), allow all in dev
      c.header('Access-Control-Allow-Origin', '*');
    }
  } else {
    // In production: allow listed origins, or any localhost/127.0.0.1 (for local/ingress dev)
    if (origin) {
      if (
        allowedOrigins.includes(origin) ||
        origin.includes('localhost') ||
        origin.includes('127.0.0.1')
      ) {
        c.header('Access-Control-Allow-Origin', origin);
      }
    }
  }

  // Allow credentials (cookies, authorization headers)
  c.header('Access-Control-Allow-Credentials', 'true');

  // Allowed methods
  c.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, PATCH, OPTIONS');

  // Allowed headers
  c.header(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, X-Internal-Secret, X-Internal-Merchant-Id, X-Requested-With, Accept, Origin'
  );

  // Exposed headers (for rate limiting)
  c.header(
    'Access-Control-Expose-Headers',
    'X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset'
  );

  // Handle preflight requests
  if (c.req.method === 'OPTIONS') {
    return c.body(null, 204);
  }

  return await next();
});

// Rate limiting (apply after CORS, before routes)
// Skip rate limiting for health checks
app.use('/*', async (c, next) => {
  const path = c.req.path;

  // Skip rate limiting for health checks
  if (path === '/' || path === '/health') {
    return await next();
  }

  // Apply rate limiting to all other routes
  return await rateLimitMiddleware(c, next);
});

// Auth routes (stricter rate limit for login/signup)
app.use('/api/auth/login', authRateLimitMiddleware);
app.use('/api/auth/signup', authRateLimitMiddleware);
app.route('/api/auth', authRoutes);

// Merchant routes
app.route('/api/merchants', merchantRoutes);

// Shopify-specific routes (Mount BEFORE generic integration routes)
app.route('/api/integrations/shopify', shopifyRoutes);

// Integration routes
// Before the integrations router, so /api/integrations/:id does not swallow /whatsapp/*.
app.route('/api/integrations/whatsapp', whatsappConnectionRoutes);
app.route('/api/integrations', integrationRoutes);

// CSV import routes
app.route('/api/integrations', csvRoutes);

// Product routes
app.route('/api/products', productRoutes);

// RAG routes
app.route('/api/rag', ragRoutes);

// Answer route (feature-flagged multi-lang RAG support, legacy-compatible)
app.route('/api/answer', answerRoutes);

// WhatsApp routes
app.route('/api/whatsapp', whatsappRoutes);
// Events from the linked-device worker (packages/wa-worker), over loopback.
app.route('/internal/wa-worker', waWorkerRoutes);

// Message scheduling routes
app.route('/api/messages', messageRoutes);

// Conversation routes
app.route('/api/conversations', conversationRoutes);

// Analytics routes
app.route('/api/analytics', analyticsRoutes);

// GDPR compliance routes
app.route('/api/gdpr', gdprRoutes);

// Customer 360 routes
app.route('/api/customers', customerRoutes);

// Team member routes
app.route('/api/merchants/me/members', memberRoutes);

// Super Admin routes
app.route('/api/admin', adminRoutes);

// Event processing routes
app.route('/api/events', eventRoutes);

// Billing & subscription routes
app.route('/api/billing', billingRoutes);

// Webhook routes (public endpoints, authenticated via HMAC/API key)
app.route('/webhooks', webhookRoutes);

// Shopify GDPR Mandatory Webhook routes (public, authenticated via HMAC)
app.route('/api/webhooks/shopify/gdpr', shopifyGdprRoutes);

// Test & development routes — merchant-scoped via authMiddleware inside test.ts.
// Backs the Shopify onboarding "Run a test order" step and the admin RAG debug
// tool; was accidentally unmounted in 1b28d698, 404ing both for every merchant.
app.route('/api/test', testRoutes);

// Swagger UI Documentation
app.get(
  '/api/docs',
  swaggerUI({
    url: '/api/docs/openapi.json',
  })
);

// OpenAPI JSON specification (basic)
app.get('/api/docs/openapi.json', (c) => {
  return c.json({
    openapi: '3.1.0',
    info: {
      title: 'Recete Retention Agent API',
      version: '0.1.0',
      description: 'White-label SaaS platform for post-purchase AI assistance via WhatsApp',
    },
    servers: [
      {
        url: process.env.API_URL || 'http://localhost:3001',
        description: 'API Server',
      },
    ],
    components: {
      securitySchemes: {
        BearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description: 'JWT token from /api/auth/login',
        },
      },
    },
    paths: {
      // Note: Full OpenAPI spec would be auto-generated from route definitions
      // For now, this is a basic structure. Full documentation in docs/api/OPENAPI_SPEC.md
    },
  });
});

// Platform contact (public, for dashboard footer / support display)
app.get('/api/config/platform-contact', async (c) => {
  try {
    const corporate = await getPlatformCorporateWhatsAppSettings();
    const whatsappNumber =
      corporate.phoneNumberDisplay || process.env.PLATFORM_WHATSAPP_NUMBER || '+905545736900';
    return c.json({ whatsapp_number: whatsappNumber });
  } catch {
    const whatsappNumber = process.env.PLATFORM_WHATSAPP_NUMBER || '+905545736900';
    return c.json({ whatsapp_number: whatsappNumber });
  }
});

// Health check endpoint
// Prometheus metrics: request counts and latency plus the AI pipeline counters
// (crisis checks, fallbacks, handoffs...). Internal: needs the service secret
// as a bearer token; without it the route doesn't exist.
app.get('/metrics', async (c) => {
  const expected = process.env.INTERNAL_SERVICE_SECRET?.trim() || '';
  const provided = (c.req.header('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  const matches =
    expected.length > 0 &&
    provided.length === expected.length &&
    timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
  if (!matches) return c.notFound();
  return c.body(await register.metrics(), 200, { 'Content-Type': register.contentType });
});

app.get('/', (c) => {
  return c.json({
    message: 'Recete API',
    version: '0.1.0',
    status: 'ok',
  });
});

// Comprehensive health check
app.get('/health', async (c) => {
  const health = {
    status: 'ok',
    timestamp: new Date().toISOString(),
    services: {
      database: 'unknown',
      redis: 'unknown',
    },
    features: {
      aiVision: {
        openAiConfigured: Boolean(process.env.OPENAI_API_KEY?.trim()),
        shopifyShellUsageConfigured: Boolean(
          (process.env.SHOPIFY_SHELL_URL || process.env.SHOPIFY_APP_URL)?.trim() &&
          process.env.INTERNAL_SERVICE_SECRET?.trim()
        ),
      },
    },
  };

  // Database check
  try {
    const supabase = getSupabaseClient();
    // subscription_plans is the one table anon may read (migration 036); merchants is service-role only (047).
    const { error } = await supabase.from('subscription_plans').select('id').limit(1);
    health.services.database = error ? 'error' : 'connected';
  } catch (error) {
    health.services.database = 'error';
  }

  // Redis check
  try {
    const redis = getRedisCommandClient();
    await redis.ping();
    health.services.redis = 'connected';
  } catch (error) {
    health.services.redis = 'error';
  }

  const allHealthy =
    health.services.database === 'connected' && health.services.redis === 'connected';

  return c.json(health, allHealthy ? 200 : 503);
});

import { logger } from '@recete/shared';

// Production: Nginx proxies to API on 3002; avoid 3000 (conflict with web)
const rawPort = Number(process.env.PORT) || 3002;
const port = rawPort === 3000 ? 3002 : rawPort;
logger.info({ port }, '🚀 Recete API server starting');

const server = serve({
  fetch: app.fetch,
  port,
});

// PM2 runs the API as a cluster and reloads it one process at a time on deploy:
// it starts the new process, waits until it listens, then sends SIGINT to the
// old one. Stop taking connections and let requests in flight finish (an AI
// reply can take several seconds), then exit. PM2's kill_timeout
// (ecosystem.config.cjs) bounds how long this may take.
let shuttingDown = false;
function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'API shutting down: finishing requests in flight');
  server.close(() => process.exit(0));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
