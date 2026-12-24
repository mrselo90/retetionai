/** Below this many conversations started by the store, a reply rate says nothing about quality. */
export const MIN_CONVERSATIONS_TO_JUDGE = 10;
const LOW_RESPONSE_RATE = 25;

export type AnalyticsStatus = {
  kind: 'paused' | 'too_early' | 'low_response' | 'healthy';
  label: string;
  title: string;
  description: string;
  tone: 'attention' | 'info' | 'success';
  recommendation: {
    title: string;
    description: string;
    badge?: { label: string; tone: 'attention' | 'critical' | 'success' };
    action: { content: string; url: string };
  };
};

/**
 * What Analytics says once a store has data. It must not call things healthy
 * while no message can go out, or on a handful of conversations.
 */
export function analyticsStatus(input: {
  whatsappDown: boolean;
  /** Conversations the store wrote first in; the reply rate is a share of these. */
  contactedConversations: number;
  responseRate: number;
}): AnalyticsStatus {
  const reviewThreads = { content: 'Review buyer threads', url: '/app/conversations' };

  if (input.whatsappDown) {
    return {
      kind: 'paused',
      label: 'Paused',
      title: 'No new messages are being sent',
      description: 'The numbers below cover past activity only.',
      tone: 'attention',
      recommendation: {
        title: 'Connect WhatsApp',
        description: "Link your store's WhatsApp number to start sending messages again.",
        badge: { label: 'Action needed', tone: 'critical' },
        action: { content: 'Connect WhatsApp', url: '/app/integrations' },
      },
    };
  }

  if (input.contactedConversations < MIN_CONVERSATIONS_TO_JUDGE) {
    return {
      kind: 'too_early',
      label: 'Collecting data',
      title: 'Too early to judge performance',
      description: `Recete rates performance once it has started at least ${MIN_CONVERSATIONS_TO_JUDGE} conversations with customers. So far: ${input.contactedConversations}.`,
      tone: 'info',
      recommendation: {
        title: 'Read your first conversations',
        description: 'Check that the answers fit your products and your tone.',
        action: reviewThreads,
      },
    };
  }

  if (input.responseRate < LOW_RESPONSE_RATE) {
    return {
      kind: 'low_response',
      label: 'Live',
      title: 'Quality risk detected',
      description:
        'Response quality is below target. Prioritize message quality and escalation handling.',
      tone: 'attention',
      recommendation: {
        title: 'Raise response quality',
        description:
          'Low response rate suggests message relevance, tone, or timing needs adjustment.',
        badge: { label: 'Needs attention', tone: 'attention' },
        action: { content: 'Adjust messaging settings', url: '/app/settings' },
      },
    };
  }

  return {
    kind: 'healthy',
    label: 'Live',
    title: 'Analytics is active',
    description: 'You now have live analytics signals for retention and conversation performance.',
    tone: 'success',
    recommendation: {
      title: 'Maintain healthy performance',
      description:
        'Current signals are stable. Continue routine thread review and incremental improvements.',
      badge: { label: 'On track', tone: 'success' },
      action: reviewThreads,
    },
  };
}
