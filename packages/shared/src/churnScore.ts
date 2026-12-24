/**
 * How likely a customer is not to come back, 0 to 1, from the RFM scores (1-5)
 * and whether they wrote recently.
 *
 * Time since the last order weighs most: with less, a first-time buyer from
 * yesterday would already count as high risk (0.6 and up) just for having one
 * order. Each score is brought to 0-1 before weighting; unscaled, the sum
 * reached 3.1 and was cut to 1, which marked nearly every customer 100%.
 *
 * Null when RFM has not scored the customer yet (the column defaults to zeros).
 */
export function churnProbability(input: {
  rfm: { recency?: number; frequency?: number } | null | undefined;
  hasRecentConversation: boolean;
}): number | null {
  const { recency, frequency } = input.rfm ?? {};
  if (!recency || !frequency) return null;

  const missing = (score: number) => (5 - Math.min(Math.max(score, 1), 5)) / 4;
  const probability =
    missing(recency) * 0.6 + missing(frequency) * 0.2 + (input.hasRecentConversation ? 0 : 0.2);
  return Math.round(probability * 10000) / 10000;
}
