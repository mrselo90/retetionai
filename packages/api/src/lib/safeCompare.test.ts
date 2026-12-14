import { describe, it, expect } from 'vitest';
import { safeEqual, matchesAnySecret } from './safeCompare.js';

describe('safeEqual', () => {
  it('matches equal strings only', () => {
    expect(safeEqual('secret-1', 'secret-1')).toBe(true);
    expect(safeEqual('secret-1', 'secret-2')).toBe(false);
  });

  it('rejects different lengths and empty values without throwing', () => {
    expect(safeEqual('short', 'much-longer')).toBe(false);
    expect(safeEqual('', '')).toBe(false);
    expect(safeEqual('x', '')).toBe(false);
  });

  it('compares bytes, not UTF-16 units', () => {
    // Same JS length, different byte length.
    expect(safeEqual('é', 'e')).toBe(false);
  });
});

describe('matchesAnySecret', () => {
  it('accepts any configured secret', () => {
    expect(matchesAnySecret('b', ['a', 'b'])).toBe(true);
    expect(matchesAnySecret('c', ['a', 'b'])).toBe(false);
    expect(matchesAnySecret('a', [])).toBe(false);
  });
});
