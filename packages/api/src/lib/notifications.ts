/**
 * WhatsApp alerts to the merchant, sent from the store's own linked number to
 * the notification phone in Settings. (They used to need a Recete number, which
 * does not exist, so none was ever sent.)
 */

import { getSupabaseServiceClient, logger } from '@recete/shared';
import { sendWhatsAppMessage, getEffectiveWhatsAppCredentials } from './whatsapp.js';
import { decryptPhone } from './encryption.js';
import { normalizePhone } from './events.js';

type Language = 'tr' | 'en';

/** Best effort: a failed alert is logged and never breaks the flow it is part of. */
async function notifyMerchant(
  merchantId: string,
  text: (language: Language, appUrl: (path: string) => string) => string
): Promise<boolean> {
  try {
    const supabase = getSupabaseServiceClient();
    const [{ data: merchant, error }, { data: integration }] = await Promise.all([
      supabase.from('merchants').select('notification_phone, persona_settings').eq('id', merchantId).maybeSingle(),
      supabase
        .from('integrations')
        .select('auth_data')
        .eq('merchant_id', merchantId)
        .eq('provider', 'shopify')
        .limit(1)
        .maybeSingle(),
    ]);
    if (error) throw new Error(error.message);

    const persona = (merchant?.persona_settings ?? {}) as Record<string, string | undefined>;
    const stored = merchant?.notification_phone || persona.notification_phone || persona.contact_phone;
    if (!stored) {
      logger.info({ merchantId }, '[notify] No notification phone set');
      return false;
    }
    let phone: string;
    try {
      phone = decryptPhone(stored);
    } catch {
      phone = stored; // Saved as typed.
    }
    phone = normalizePhone(phone);

    const credentials = await getEffectiveWhatsAppCredentials(merchantId);
    if (!credentials) {
      logger.warn({ merchantId }, '[notify] WhatsApp is not connected; merchant not notified');
      return false;
    }

    const shop = (integration?.auth_data as { shop?: string } | null)?.shop;
    const handle = process.env.SHOPIFY_MANAGED_PRICING_APP_HANDLE?.trim() || 'blackeagle';
    const appUrl = (path: string) =>
      shop
        ? `https://admin.shopify.com/store/${shop.replace('.myshopify.com', '')}/apps/${handle}${path}`
        : 'https://admin.shopify.com';

    const result = await sendWhatsAppMessage(
      { to: phone, text: text(phone.startsWith('+90') ? 'tr' : 'en', appUrl) },
      credentials
    );
    if (!result.success) throw new Error(result.error || 'send failed');
    return true;
  } catch (error) {
    logger.error(
      { merchantId, error: error instanceof Error ? error.message : String(error) },
      '[notify] Failed to notify the merchant'
    );
    return false;
  }
}

const REASONS: Record<string, Record<Language, string>> = {
  crisis_keyword: { tr: 'Kriz / acil durum', en: 'Possible emergency' },
  medical_advice: { tr: 'Tıbbi soru', en: 'Medical question' },
  human_request: { tr: 'Temsilci istedi', en: 'Asked for a person' },
  return_intent_insistence: { tr: 'İade ısrarı', en: 'Insists on a return' },
};
const OTHER_REASON: Record<Language, string> = { tr: 'Kural tetiklendi', en: 'One of your rules was triggered' };

/** A customer needs a person: the assistant has stopped answering this conversation. */
export async function notifyMerchantOfEscalation(params: {
  merchantId: string;
  customerName: string | null;
  customerPhone: string;
  conversationId: string;
  triggerMessage: string;
  reason: string;
}): Promise<boolean> {
  const { merchantId, customerName, customerPhone, conversationId, triggerMessage, reason } = params;
  const customer = customerName ? `${customerName} (${customerPhone})` : customerPhone;
  const preview = triggerMessage.length > 120 ? `${triggerMessage.slice(0, 120)}…` : triggerMessage;

  return notifyMerchant(merchantId, (language, appUrl) => {
    const why = (REASONS[reason] ?? OTHER_REASON)[language];
    const url = appUrl(`/app/conversations/${conversationId}`);
    return language === 'tr'
      ? `🔴 *Recete: bir müşteri sizi bekliyor*\n\nMüşteri: ${customer}\nNeden: ${why}\nMesaj: "${preview}"\n\nYanıtlamak için: ${url}\nBu mesaja verilen yanıt müşteriye gitmez.`
      : `🔴 *Recete: a customer is waiting for you*\n\nCustomer: ${customer}\nReason: ${why}\nMessage: "${preview}"\n\nAnswer here: ${url}\nReplies to this message don't reach the customer.`;
  });
}

/** Shopify passed on a customer's request for their data; the merchant has to answer it. */
export async function notifyMerchantOfDataRequest(merchantId: string): Promise<boolean> {
  return notifyMerchant(merchantId, (language, appUrl) => {
    const url = appUrl('/app/settings');
    return language === 'tr'
      ? `📄 *Recete: bir müşteri verilerini istedi*\n\nDosya hazır. İndirip 30 gün içinde müşteriye iletin: ${url}`
      : `📄 *Recete: a customer asked for their data*\n\nThe file is ready. Download it and send it to the customer within 30 days: ${url}`;
  });
}
