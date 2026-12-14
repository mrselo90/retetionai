import { describe, expect, it } from 'vitest';
import { hasExhaustedAttempts, isFinalAttempt, jobMaxAttempts } from './jobAttempts';

describe('jobMaxAttempts', () => {
  it('reads the job own attempts and defaults to 1', () => {
    expect(jobMaxAttempts({ opts: { attempts: 5 } })).toBe(5);
    expect(jobMaxAttempts({ opts: {} })).toBe(1);
    expect(jobMaxAttempts({})).toBe(1);
    expect(jobMaxAttempts({ opts: { attempts: 0 } })).toBe(1);
  });
});

describe('isFinalAttempt', () => {
  it('is false while retries remain', () => {
    expect(isFinalAttempt({ attemptsMade: 0, opts: { attempts: 5 } })).toBe(false);
    expect(isFinalAttempt({ attemptsMade: 3, opts: { attempts: 5 } })).toBe(false);
  });

  it('is true on the last try', () => {
    expect(isFinalAttempt({ attemptsMade: 4, opts: { attempts: 5 } })).toBe(true);
  });

  it('is true for a job with a single attempt', () => {
    expect(isFinalAttempt({ attemptsMade: 0, opts: {} })).toBe(true);
  });
});

describe('hasExhaustedAttempts', () => {
  it('uses the job attempts, not a queue default of 3', () => {
    // A 5-attempt job that failed 3 times still has retries left.
    expect(hasExhaustedAttempts({ attemptsMade: 3, opts: { attempts: 5 } })).toBe(false);
    expect(hasExhaustedAttempts({ attemptsMade: 5, opts: { attempts: 5 } })).toBe(true);
    // A single-attempt job (e.g. whatsapp-inbound) is done after one failure.
    expect(hasExhaustedAttempts({ attemptsMade: 1, opts: { attempts: 1 } })).toBe(true);
  });
});
