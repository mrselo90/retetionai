import { describe, expect, it } from 'vitest';
import { analyticsStatus, MIN_CONVERSATIONS_TO_JUDGE } from './analyticsStatus';

const base = { whatsappDown: false, contactedConversations: 50, responseRate: 80 };

describe('analyticsStatus', () => {
  it('never reads as healthy while WhatsApp is down', () => {
    const status = analyticsStatus({ ...base, whatsappDown: true });
    expect(status.kind).toBe('paused');
    expect(status.recommendation.action.url).toBe('/app/integrations');
  });

  it('does not judge a handful of conversations, good or bad', () => {
    const few = MIN_CONVERSATIONS_TO_JUDGE - 1;
    expect(analyticsStatus({ ...base, contactedConversations: few }).kind).toBe('too_early');
    expect(analyticsStatus({ ...base, contactedConversations: few, responseRate: 0 }).kind).toBe(
      'too_early'
    );
  });

  it('judges the response rate once there is enough data', () => {
    const enough = { ...base, contactedConversations: MIN_CONVERSATIONS_TO_JUDGE };
    expect(analyticsStatus(enough).kind).toBe('healthy');
    expect(analyticsStatus({ ...enough, responseRate: 24 }).kind).toBe('low_response');
  });
});
