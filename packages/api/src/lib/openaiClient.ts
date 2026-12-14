/**
 * OpenAI client singleton (test-friendly)
 * Keeps OpenAI construction out of module top-levels where possible.
 */

import OpenAI from 'openai';

let client: OpenAI | null = null;

export function getOpenAIClient(): OpenAI {
  if (!client) {
    client = new OpenAI({
      apiKey: process.env.OPENAI_API_KEY,
      // The SDK default is 10 minutes with 2 retries; a stalled call would hold
      // a webhook reply or a request open far past any caller's own timeout.
      // A slow call can still pass a per-request { timeout }. 90s leaves room
      // for the long generations (product enrichment, translation).
      timeout: 90_000,
      maxRetries: 1,
    });
  }
  return client;
}

/**
 * Test helper to inject a mock client.
 * (Not used in production code paths.)
 */
export function __setOpenAIClientForTests(next: OpenAI | null) {
  client = next;
}

