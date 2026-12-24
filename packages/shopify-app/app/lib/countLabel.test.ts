import { expect, it } from 'vitest';
import { countLabel } from './countLabel';

it('uses the singular only for one', () => {
  expect(countLabel(0, 'order')).toBe('0 orders');
  expect(countLabel(1, 'order')).toBe('1 order');
  expect(countLabel(15, 'order')).toBe('15 orders');
});
