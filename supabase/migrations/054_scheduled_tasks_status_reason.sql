-- 054: why a scheduled message did not go out.
--
-- The worker skipped messages (no consent, inactive subscription or
-- integration, cancelled order, quiet-hours staleness...) without touching
-- scheduled_tasks, so the row stayed 'pending' forever and blocked any
-- reschedule for that order. Skips now set status = 'skipped' and record the
-- reason here. Also used for 'failed' rows whose queue job could not be added
-- (status_reason = 'enqueue_failed'), which the workers' reconciler re-adds.
--
-- scheduled_tasks.status has no CHECK constraint (001_initial_schema.sql), so
-- 'skipped' needs no constraint change. Statuses in use:
--   pending, completed, failed, cancelled, skipped
alter table public.scheduled_tasks
  add column if not exists status_reason text;

-- The reconciler's scan of pending rows uses idx_scheduled_tasks_execute_at
-- (001_initial_schema.sql).
