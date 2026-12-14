/**
 * Whether a scheduled message about an order may still go out.
 *
 * Cancelling an order marked its scheduled_tasks rows 'cancelled', and the
 * scheduler's comment said the worker would skip those; the worker never
 * looked, so the day-3 and day-14 check-ins of a cancelled order still went
 * out. Returned orders weren't cancelled at all. The worker now asks this,
 * with the order's current status and the task row's status.
 */
export type OrderMessageSkipReason = 'order_cancelled' | 'order_returned' | 'task_cancelled';

export function orderMessageSkipReason(
  orderStatus: string | null | undefined,
  taskStatus: string | null | undefined
): OrderMessageSkipReason | null {
  if (orderStatus === 'cancelled') return 'order_cancelled';
  if (orderStatus === 'returned') return 'order_returned';
  if (taskStatus === 'cancelled') return 'task_cancelled';
  return null;
}
