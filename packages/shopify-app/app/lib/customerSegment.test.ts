import { describe, expect, it } from 'vitest';
import { segmentLabel } from './customerSegment';

describe('segmentLabel', () => {
  it('turns stored keys into words', () => {
    expect(segmentLabel('at_risk')).toBe('At risk');
    expect(segmentLabel('champions')).toBe('Champions');
  });

  it('reads a missing segment as new', () => {
    expect(segmentLabel(undefined)).toBe('New');
    expect(segmentLabel('')).toBe('New');
  });
});
