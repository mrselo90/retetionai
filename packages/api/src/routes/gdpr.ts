/**
 * GDPR compliance routes
 * Data export, deletion, and consent management
 */

import { Hono } from 'hono';
import { authMiddleware } from '../middleware/auth.js';
import { getSupabaseServiceClient, logger } from '@recete/shared';
import { applyConsentDecision, type ConsentStatus } from '../lib/whatsappConsent.js';
import { exportMerchantData, exportUserData } from '../lib/dataExport.js';
import { processShopifyGdprJob, type ShopifyGdprJobType } from '../lib/shopifyGdprJobs.js';
import { permanentlyDeleteMerchantData, permanentlyDeleteUserData } from '../lib/dataDeletion.js';
import { validateBody, validateParams } from '../middleware/validation.js';
import { invalidateMerchantOverviewCache } from '../lib/cache.js';
import { logPersonalDataAccess } from '../lib/personalDataAudit.js';
import { z } from 'zod';

const gdpr = new Hono();

// All routes require authentication
gdpr.use('/*', authMiddleware);

const gdprJobIdSchema = z.object({
  id: z.string().uuid('Invalid GDPR job ID format'),
});

/**
 * Export merchant data
 * GET /api/gdpr/export
 */
gdpr.get('/export', async (c) => {
  try {
    const merchantId = c.get('merchantId') as string;
    const authMethod = c.get('authMethod') as 'jwt' | 'shopify' | 'internal' | undefined;

    const data = await exportMerchantData(merchantId);

    logPersonalDataAccess({
      merchantId,
      authMethod,
      route: '/api/gdpr/export',
      action: 'export',
      resource: 'gdpr_export',
      recordCount: 1,
    });

    // Return as JSON (can also be formatted as CSV if needed)
    return c.json({
      message: 'Data export successful',
      data,
      format: 'json',
      exported_at: data.exported_at,
    });
  } catch (error) {
    console.error('Data export error:', error);
    return c.json(
      {
        error: 'Failed to export data',
      },
      500
    );
  }
});

/**
 * List GDPR export artifacts prepared for the merchant
 * GET /api/gdpr/exports
 */
gdpr.get('/exports', async (c) => {
  try {
    const merchantId = c.get('merchantId') as string;
    const supabase = getSupabaseServiceClient();

    const { data: exports, error } = await supabase
      .from('gdpr_exports')
      .select('id, user_id, source, shop_domain, status, requested_at, created_at')
      .eq('merchant_id', merchantId)
      .order('requested_at', { ascending: false })
      .limit(50);

    if (error) {
      return c.json({ error: 'Failed to fetch GDPR exports' }, 500);
    }

    return c.json({ exports: exports || [] });
  } catch (error) {
    return c.json(
      {
        error: 'Failed to fetch GDPR exports',
      },
      500
    );
  }
});

/**
 * Get a single GDPR export payload
 * GET /api/gdpr/exports/:id
 */
const gdprExportIdSchema = z.object({
  id: z.string().uuid('Invalid GDPR export ID format'),
});

gdpr.get('/exports/:id', validateParams(gdprExportIdSchema), async (c) => {
  try {
    const merchantId = c.get('merchantId') as string;
    const { id } = c.get('validatedParams') as { id: string };
    const supabase = getSupabaseServiceClient();

    const { data: gdprExport, error } = await supabase
      .from('gdpr_exports')
      .select('id, user_id, source, shop_domain, status, requested_at, created_at, payload')
      .eq('id', id)
      .eq('merchant_id', merchantId)
      .single();

    if (error || !gdprExport) {
      return c.json({ error: 'GDPR export not found' }, 404);
    }

    logPersonalDataAccess({
      merchantId,
      authMethod: c.get('authMethod') as 'jwt' | 'shopify' | 'internal' | undefined,
      route: '/api/gdpr/exports/:id',
      action: 'export',
      resource: 'gdpr_export',
      recordCount: 1,
    });
    // Closes the request in the app; the file can still be downloaded again.
    await supabase
      .from('gdpr_exports')
      .update({ status: 'downloaded', updated_at: new Date().toISOString() })
      .eq('id', id)
      .eq('merchant_id', merchantId);
    await invalidateMerchantOverviewCache(merchantId).catch(() => undefined);

    return c.json({ export: gdprExport });
  } catch (error) {
    return c.json(
      {
        error: 'Failed to fetch GDPR export',
      },
      500
    );
  }
});

/**
 * Process a persisted Shopify GDPR job.
 * POST /api/gdpr/jobs/:id/process
 */
gdpr.post('/jobs/:id/process', validateParams(gdprJobIdSchema), async (c) => {
  try {
    const merchantId = c.get('merchantId') as string;
    const { id } = c.get('validatedParams') as { id: string };
    const supabase = getSupabaseServiceClient();

    const { data: job, error: fetchError } = await supabase
      .from('gdpr_jobs')
      .select('id, merchant_id, job_type, payload, status, attempts')
      .eq('id', id)
      .eq('merchant_id', merchantId)
      .single();

    if (fetchError || !job) {
      return c.json({ error: 'GDPR job not found' }, 404);
    }

    if (job.status === 'completed') {
      return c.json({ ok: true, skipped: true, reason: 'already_completed' });
    }

    const attemptCount = typeof job.attempts === 'number' ? job.attempts + 1 : 1;
    const processingTimestamp = new Date().toISOString();

    const { error: markProcessingError } = await supabase
      .from('gdpr_jobs')
      .update({
        status: 'processing',
        attempts: attemptCount,
        last_error: null,
        updated_at: processingTimestamp,
      })
      .eq('id', id)
      .eq('merchant_id', merchantId);

    if (markProcessingError) {
      return c.json({ error: 'Failed to update GDPR job state' }, 500);
    }

    try {
      await processShopifyGdprJob(
        job.id,
        job.job_type as ShopifyGdprJobType,
        (job.payload || {}) as Record<string, unknown>,
        merchantId,
      );

      const completedAt = new Date().toISOString();
      await supabase
        .from('gdpr_jobs')
        .update({
          status: 'completed',
          processed_at: completedAt,
          updated_at: completedAt,
          last_error: null,
          // Done: the job no longer needs the customer's e-mail and phone.
          payload: { shop_domain: (job.payload as { shop_domain?: string } | null)?.shop_domain ?? null },
        })
        .eq('id', id)
        .eq('merchant_id', merchantId);

      return c.json({ ok: true, status: 'completed' });
    } catch (error) {
      const lastError = error instanceof Error ? error.message : 'Unknown error';

      await supabase
        .from('gdpr_jobs')
        .update({
          status: 'failed',
          last_error: lastError,
          updated_at: new Date().toISOString(),
        })
        .eq('id', id)
        .eq('merchant_id', merchantId);

      return c.json({ error: 'Failed to process GDPR job' }, 500);
    }
  } catch (error) {
    return c.json(
      {
        error: 'Failed to process GDPR job',
      },
      500,
    );
  }
});

/**
 * Export user data (for end users)
 * GET /api/gdpr/users/:userId/export
 */
const userIdSchema = z.object({
  userId: z.string().uuid('Invalid user ID format'),
});

gdpr.get('/users/:userId/export', validateParams(userIdSchema), async (c) => {
  try {
    const merchantId = c.get('merchantId') as string;
    const authMethod = c.get('authMethod') as 'jwt' | 'shopify' | 'internal' | undefined;
    const { userId } = c.get('validatedParams') as { userId: string };

    // Verify user belongs to merchant
    const supabase = getSupabaseServiceClient();
    const { data: user } = await supabase
      .from('users')
      .select('merchant_id')
      .eq('id', userId)
      .eq('merchant_id', merchantId)
      .single();

    if (!user) {
      return c.json({ error: 'User not found or access denied' }, 404);
    }

    const data = await exportUserData(userId);

    logPersonalDataAccess({
      merchantId,
      authMethod,
      route: '/api/gdpr/users/:userId/export',
      action: 'export',
      resource: 'gdpr_export',
      targetUserId: userId,
      recordCount: 1,
    });

    return c.json({
      message: 'User data export successful',
      data,
      format: 'json',
      exported_at: data.exported_at,
    });
  } catch (error) {
    console.error('User data export error:', error);
    return c.json(
      {
        error: 'Failed to export user data',
      },
      500
    );
  }
});

/**
 * Delete merchant data
 * DELETE /api/gdpr/delete
 *
 * Always permanent. The old non-permanent branch wrote a `deleted_at` column
 * that no migration creates and that nothing ever purged, so the "scheduled"
 * deletion either failed or never happened. `permanent: false` is still
 * accepted and answered with the same fields as before (the dates are now the
 * deletion time), so existing clients keep working.
 */
const deleteRequestSchema = z.object({
  confirm: z.boolean().refine((v) => v === true, {
    message: 'Deletion must be confirmed',
  }),
  permanent: z.boolean().default(false),
});

gdpr.delete('/delete', validateBody(deleteRequestSchema) as any, async (c) => {
  try {
    const merchantId = c.get('merchantId') as string;
    const authMethod = c.get('authMethod') as 'jwt' | 'shopify' | 'internal' | undefined;
    const { permanent } = c.get('validatedBody') as { confirm: true; permanent: boolean };

    await permanentlyDeleteMerchantData(merchantId);

    // The dashboard account (auth user id = merchant id for web sign-ups) holds
    // the login email. Best effort: a Shopify-created merchant has none.
    if (authMethod === 'jwt') {
      try {
        const { error } = await getSupabaseServiceClient().auth.admin.deleteUser(merchantId);
        if (error) logger.warn({ merchantId, status: error.status }, 'GDPR delete: auth user not deleted');
      } catch (authError) {
        logger.warn({ merchantId, err: authError }, 'GDPR delete: auth user not deleted');
      }
    }

    logger.info({ merchantId, authMethod }, 'GDPR delete: merchant data permanently deleted');

    if (permanent) {
      return c.json({
        message: 'Data permanently deleted',
        warning: 'This action is irreversible',
      });
    }
    const deletedAt = new Date().toISOString();
    return c.json({
      message: 'Data permanently deleted',
      deleted: true,
      deletion_scheduled_at: deletedAt,
      permanent_deletion_at: deletedAt,
      warning: 'This action is irreversible',
    });
  } catch (error) {
    logger.error({ err: error }, 'Data deletion error');
    return c.json(
      {
        error: 'Failed to delete data',
      },
      500
    );
  }
});

/**
 * Delete one end user's data
 * DELETE /api/gdpr/users/:userId/delete
 *
 * Always permanent (see DELETE /api/gdpr/delete).
 */
const userDeleteRequestSchema = z.object({
  confirm: z.literal(true),
  permanent: z.boolean().default(false),
});

gdpr.delete(
  '/users/:userId/delete',
  validateParams(userIdSchema),
  validateBody(userDeleteRequestSchema) as any,
  async (c) => {
    try {
      const merchantId = c.get('merchantId') as string;
      const authMethod = c.get('authMethod') as 'jwt' | 'shopify' | 'internal' | undefined;
      const { userId } = c.get('validatedParams') as { userId: string };
      const { permanent } = c.get('validatedBody') as { confirm: true; permanent: boolean };

      // Verify user belongs to merchant
      const supabase = getSupabaseServiceClient();
      const { data: user } = await supabase
        .from('users')
        .select('merchant_id')
        .eq('id', userId)
        .eq('merchant_id', merchantId)
        .single();

      if (!user) {
        return c.json({ error: 'User not found or access denied' }, 404);
      }

      await permanentlyDeleteUserData(userId, merchantId);

      logger.info(
        { merchantId, authMethod, targetUserId: userId },
        'GDPR delete: user data permanently deleted'
      );

      if (permanent) {
        return c.json({
          message: 'User data permanently deleted',
          warning: 'This action is irreversible',
        });
      }
      const deletedAt = new Date().toISOString();
      return c.json({
        message: 'User data permanently deleted',
        deleted: true,
        deletion_scheduled_at: deletedAt,
        permanent_deletion_at: deletedAt,
        warning: 'This action is irreversible',
      });
    } catch (error) {
      logger.error({ err: error }, 'User data deletion error');
      return c.json(
        {
          error: 'Failed to delete user data',
        },
        500
      );
    }
  }
);

/**
 * Update user consent
 * PUT /api/gdpr/users/:userId/consent
 */
const consentSchema = z.object({
  consent_status: z.enum(['granted', 'revoked', 'pending']),
  consent_type: z.enum(['marketing', 'data_processing', 'all']).optional(),
});

gdpr.put(
  '/users/:userId/consent',
  validateParams(userIdSchema),
  validateBody(consentSchema),
  async (c) => {
    try {
      const merchantId = c.get('merchantId') as string;
      const authMethod = c.get('authMethod') as 'jwt' | 'shopify' | 'internal' | undefined;
      const { userId } = c.get('validatedParams') as { userId: string };
      const { consent_status, consent_type } = c.get('validatedBody') as {
        consent_status: 'granted' | 'revoked' | 'pending';
        consent_type?: 'marketing' | 'data_processing' | 'all';
      };

      // Verify user belongs to merchant
      const supabase = getSupabaseServiceClient();
      const { data: user } = await supabase
        .from('users')
        .select('merchant_id, consent_status')
        .eq('id', userId)
        .eq('merchant_id', merchantId)
        .single();

      if (!user) {
        return c.json({ error: 'User not found or access denied' }, 404);
      }

      // Through decideConsentUpdate(), like every other consent source: an
      // opt-out always applies, but a merchant's opt-in cannot undo the
      // customer's own opt-out (a STOP reply). Writing the column directly
      // let a merchant re-subscribe someone who had asked to stop.
      // This route speaks granted/revoked; messaging reads opt_in/opt_out.
      const requested: ConsentStatus =
        consent_status === 'granted' ? 'opt_in' : consent_status === 'revoked' ? 'opt_out' : 'pending';
      const decision = await applyConsentDecision(supabase, userId, merchantId, {
        status: requested,
        source: 'merchant_manual',
        updatedAt: new Date().toISOString(),
      });

      if (!decision.changed && decision.status !== requested) {
        return c.json(
          {
            error:
              requested === 'opt_in' && decision.status === 'opt_out'
                ? 'The customer opted out themselves; only they can opt back in'
                : 'Consent was not changed',
            code: 'consent_not_changed',
            consent_status: decision.status,
          },
          409
        );
      }

      // FUTURE: Log consent change in audit log table for compliance tracking
      // Consent changes are tracked via consent_updated_at and structured audit logs.
      logPersonalDataAccess({
        merchantId,
        authMethod,
        route: '/api/gdpr/users/:userId/consent',
        action: 'update',
        resource: 'gdpr_consent',
        targetUserId: userId,
        recordCount: 1,
      });

      return c.json({
        message: 'Consent updated successfully',
        consent_status,
        consent_type: consent_type || 'all',
      });
    } catch (error) {
      console.error('Consent update error:', error);
      return c.json(
        {
          error: 'Failed to update consent',
        },
        500
      );
    }
  }
);

export default gdpr;
