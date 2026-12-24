import { describe, expect, it } from 'vitest';
import { churnProbability } from './churnScore';

const HIGH_RISK = 0.6; // the Customers page's threshold
const score = (recency: number, frequency: number, hasRecentConversation = false) =>
  churnProbability({ rfm: { recency, frequency }, hasRecentConversation })!;

describe('churnProbability', () => {
  it('spans 0 to 1 without being cut off', () => {
    expect(score(5, 5, true)).toBe(0);
    expect(score(1, 1)).toBe(1);
    expect(score(2, 1)).toBeLessThan(1);
  });

  it('does not call a recent first-time buyer high risk', () => {
    expect(score(5, 1)).toBeLessThan(HIGH_RISK);
    expect(score(4, 1)).toBeLessThan(HIGH_RISK);
  });

  it('does not call a frequent buyer from the last 90 days high risk', () => {
    expect(score(3, 5)).toBeLessThan(HIGH_RISK);
  });

  it('calls a customer who stopped ordering high risk, however loyal', () => {
    expect(score(1, 5)).toBeGreaterThanOrEqual(HIGH_RISK);
    expect(score(2, 1)).toBeGreaterThanOrEqual(HIGH_RISK);
  });

  it('gives no score before RFM has run', () => {
    expect(churnProbability({ rfm: null, hasRecentConversation: false })).toBeNull();
    expect(
      churnProbability({ rfm: { recency: 0, frequency: 0 }, hasRecentConversation: false })
    ).toBeNull();
  });
});
