-- 053: one customer row per (merchant, phone), and a processing claim for
-- commerce events.
--
-- 1) users(merchant_id, phone_lookup_hash) was only indexed, not unique
--    (migration 026). orderProcessor looked the customer up and inserted when
--    it found nothing, so two events for a new customer processed at the same
--    time (orders/create and orders/paid arrive together) could both insert,
--    leaving two users for one phone: split history, double messages. The
--    loser's insert now fails with 23505 and orderProcessor re-selects the
--    winner's row.
--
--    Existing duplicates must be removed first, or this fails. Check with:
--      select merchant_id, phone_lookup_hash, count(*)
--        from users where phone_lookup_hash is not null
--       group by 1, 2 having count(*) > 1;
--    This migration deliberately does not merge them.
--
--    Not CONCURRENTLY: migrations run inside a transaction.
create unique index if not exists uniq_users_merchant_phone_lookup_hash
  on public.users (merchant_id, phone_lookup_hash)
  where phone_lookup_hash is not null;

-- The unique index serves every lookup the old one did.
drop index if exists public.idx_users_merchant_phone_lookup_hash;

-- 2) A claim on an external event while it is being processed, so the queue
--    job and the batch processor (POST /api/events/process) can't apply the
--    same event twice at once. A claim older than 10 minutes is treated as
--    abandoned (a crashed process) and can be taken over.
alter table public.external_events
  add column if not exists processing_started_at timestamptz;
