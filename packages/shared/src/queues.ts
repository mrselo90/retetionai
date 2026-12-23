/**
 * Queue type definitions and constants
 * Queue names and job data types for BullMQ
 */

/**
 * Queue names
 */
export const QUEUE_NAMES = {
  SCHEDULED_MESSAGES: 'scheduled-messages',
  SCRAPE_JOBS: 'scrape-jobs',
  ANALYTICS: 'analytics',
  COMMERCE_EVENTS: 'commerce-events',
  GDPR_JOBS: 'gdpr-jobs',
  WHATSAPP_INBOUND: 'whatsapp-inbound',
  RFM_ANALYSIS: 'rfm-analysis',
  CHURN_PREDICTION: 'churn-prediction',
  PRODUCT_RECOMMENDATIONS: 'product-recommendations',
} as const;

/**
 * Job types for scheduled messages queue
 */
export type ScheduledMessageJobType =
  | 'welcome' // T+0: Welcome message when order delivered
  | 'checkin_t3' // T+3: First check-in
  | 'checkin_t14' // T+14: Second check-in
  | 'checkin_t25' // T+25: Optional third check-in
  | 'upsell'; // Upsell recommendation

/**
 * Scheduled message job data
 */
export interface ScheduledMessageJobData {
  type: ScheduledMessageJobType;
  userId: string;
  orderId?: string;
  merchantId: string;
  to: string; // Phone number (E.164)
  message?: string; // Message text (optional, can be generated)
  scheduledFor: string; // ISO timestamp
  messageTemplate?: string; // Optional custom message template
  /** T+0 welcome: Shopify product IDs (external_product_id) for beauty-consultant prompt */
  productIds?: string[];
  /** T+0 welcome: product names captured from the source order event for template placeholders */
  productNames?: string[];
  /**
   * When the message was first scheduled, if this job was re-added later (the
   * reconciler). Staleness is judged from this, not from the new job's time.
   */
  originallyQueuedAt?: string;
  /**
   * The merchant's own test from the setup page, to a number they typed: sent
   * at once, day or night, and without a WhatsApp opt-in (never to a number
   * that opted out).
   */
  isTest?: boolean;
}

/**
 * Scrape job data
 */
export interface ScrapeJobData {
  productId: string;
  merchantId: string;
  url: string;
  retryCount?: number;
}

/**
 * Analytics job data
 */
export interface AnalyticsJobData {
  merchantId: string;
  eventType: string;
  value: Record<string, unknown>;
  sentimentScore?: number;
}

/**
 * Commerce event processing job data
 */
export interface CommerceEventJobData {
  externalEventId: string;
  merchantId: string;
}

export interface GdprJobData {
  gdprJobId: string;
  merchantId: string;
}

/**
 * WhatsApp inbound processing job data
 */
export interface WhatsAppInboundJobData {
  inboundEventId: string;
  merchantId: string;
}
