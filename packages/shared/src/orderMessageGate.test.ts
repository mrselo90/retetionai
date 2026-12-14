import { describe, expect, it } from 'vitest';
import { orderMessageSkipReason } from './orderMessageGate';

describe('orderMessageSkipReason', () => {
  it('stops messages for cancelled and returned orders', () => {
    expect(orderMessageSkipReason('cancelled', 'pending')).toBe('order_cancelled');
    expect(orderMessageSkipReason('returned', 'pending')).toBe('order_returned');
  });

  it('stops a task that was cancelled', () => {
    expect(orderMessageSkipReason('delivered', 'cancelled')).toBe('task_cancelled');
  });

  it('lets the rest go out', () => {
    expect(orderMessageSkipReason('delivered', 'pending')).toBeNull();
    expect(orderMessageSkipReason(null, null)).toBeNull();
  });
});
