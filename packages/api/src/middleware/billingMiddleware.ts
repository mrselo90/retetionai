import { Context, Next } from 'hono';
import { isSubscriptionActive, isSubscriptionPaid } from '../lib/billing.js';

/**
 * Ensures the merchant has an active or trial subscription before using core features.
 */
export async function requireActiveSubscription(c: Context, next: Next) {
    const merchantId = c.get('merchantId');

    if (!merchantId) {
        return c.json({ error: 'Unauthorized: No merchant ID found in context' }, 401);
    }

    // Exempt internal paths if authenticated via valid API key
    const isInternal = c.get('internalCall');
    if (isInternal) {
        return await next();
    }

    const active = await isSubscriptionActive(merchantId);
    if (!active) {
        return c.json({
            error: 'PaymentRequired',
            message: 'Uygulamanın bu özelliğini kullanmak için aktif bir aboneliğiniz (veya deneme sürümünüz) olması gerekmektedir.'
        }, 402);
    }

    return await next();
}

/**
 * For features that spend AI tokens (drafts, answers): an approved plan, not
 * only the 'trial' an install starts in. Internal worker calls are exempt as above.
 */
export async function requirePaidSubscription(c: Context, next: Next) {
    const merchantId = c.get('merchantId');
    if (!merchantId) {
        return c.json({ error: 'Unauthorized: No merchant ID found in context' }, 401);
    }
    if (c.get('internalCall')) {
        return await next();
    }
    if (!(await isSubscriptionPaid(merchantId))) {
        return c.json({ error: 'PaymentRequired', message: 'Pick a plan to use this feature.' }, 402);
    }
    return await next();
}
