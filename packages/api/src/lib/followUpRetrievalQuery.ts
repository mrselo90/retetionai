import type { ConversationMessage } from './conversation.js';

/** Messages of this many words or more are treated as self-contained. */
const SELF_CONTAINED_WORDS = 8;
/** How far back to look for the question this one follows up on. */
const LOOKBACK_MESSAGES = 6;
const MAX_PREVIOUS_CHARS = 300;

function wordCount(text: string): number {
  return text.trim().split(/\s+/u).filter(Boolean).length;
}

/**
 * The query used for retrieval (not for the answer, which sees the whole
 * conversation anyway).
 *
 * Retrieval used to embed only the latest message, so a follow-up such as
 * "how often?" or "can I use it on my face?" was searched on its own: no
 * product, no topic. Prepending the customer's previous question gives the
 * search that context without an extra model call. Long messages are taken to
 * stand on their own and are left unchanged.
 */
export function buildFollowUpRetrievalQuery(
  message: string,
  conversationHistory: ConversationMessage[],
): string {
  const current = message.trim();
  if (!current || wordCount(current) >= SELF_CONTAINED_WORDS) return current;

  const recent = conversationHistory.slice(-LOOKBACK_MESSAGES);
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    const item = recent[i];
    if (item?.role !== 'user') continue;
    const previous = String(item.content || '').trim();
    if (!previous || previous === current) continue;
    return `${previous.slice(0, MAX_PREVIOUS_CHARS)}\n${current}`;
  }
  return current;
}
