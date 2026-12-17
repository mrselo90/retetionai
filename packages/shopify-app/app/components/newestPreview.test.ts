import { describe, expect, it, vi } from 'vitest';

vi.mock('react-router', () => ({ useNavigate: vi.fn(), useFetcher: vi.fn() }));

import { newestPreview } from './PreviewCard';
import type { PreviewState } from '../platform.server';

const state = (draftsUsed: number, questionsUsed: number, tag: string) =>
  ({
    usage: { draftsUsed, questionsUsed, draftsLeft: 3 - draftsUsed, questionsLeft: 5 - questionsUsed },
    draftKeys: [],
    language: tag,
    drafts: [],
    welcome: null,
    testMessages: { sentToday: 0, perDay: 3 },
  }) as unknown as PreviewState;

describe('newestPreview', () => {
  it('picks the snapshot with the most usage', () => {
    expect(newestPreview([state(0, 0, 'load'), state(3, 0, 'generate'), null])?.language).toBe('generate');
    expect(newestPreview([state(3, 0, 'load'), state(3, 0, 'generate'), state(3, 1, 'ask')])?.language).toBe('ask');
  });
  it('prefers the first on a tie and handles empty input', () => {
    expect(newestPreview([state(1, 1, 'load'), state(1, 1, 'generate')])?.language).toBe('load');
    expect(newestPreview([null, undefined])).toBeNull();
  });
});
