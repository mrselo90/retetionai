import { describe, expect, it } from 'vitest';
import { buildFollowUpRetrievalQuery } from './followUpRetrievalQuery.js';

const t = '2026-12-17T10:00:00Z';

describe('buildFollowUpRetrievalQuery', () => {
  it('adds the previous customer question to a short follow-up', () => {
    const history = [
      { role: 'user' as const, content: 'How do I use the vitamin C serum?', timestamp: t },
      { role: 'assistant' as const, content: 'Apply 2-3 drops in the morning.', timestamp: t },
    ];
    expect(buildFollowUpRetrievalQuery('How often?', history)).toBe(
      'How do I use the vitamin C serum?\nHow often?',
    );
  });

  it('leaves a self-contained question alone', () => {
    const history = [{ role: 'user' as const, content: 'Hi', timestamp: t }];
    const q = 'Can I use the vitamin C serum together with my retinol cream at night?';
    expect(buildFollowUpRetrievalQuery(q, history)).toBe(q);
  });

  it('returns the message when there is no earlier customer question', () => {
    expect(buildFollowUpRetrievalQuery('How often?', [])).toBe('How often?');
    expect(
      buildFollowUpRetrievalQuery('How often?', [{ role: 'assistant', content: 'Your order arrived!', timestamp: t }]),
    ).toBe('How often?');
  });

  it('skips the current message if it is already the last history item', () => {
    const history = [
      { role: 'user' as const, content: 'Is it safe for sensitive skin?', timestamp: t },
      { role: 'user' as const, content: 'Ve yüze?', timestamp: t },
    ];
    expect(buildFollowUpRetrievalQuery('Ve yüze?', history)).toBe('Is it safe for sensitive skin?\nVe yüze?');
  });
});
