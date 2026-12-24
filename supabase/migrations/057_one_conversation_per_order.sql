-- 057: one conversation per customer and order.
--
-- The workers created the guide's conversation without merchant_id and the API
-- looked conversations up by merchant_id, so the customer's reply opened a
-- second thread: the assistant did not see the guide, and a merchant who took
-- over in one thread was answered over in the other.
--
-- 1) fill in the missing merchant_id
-- 2) merge the duplicates into the oldest thread of each (customer, order)
-- 3) keep it that way with a unique index
--
-- Threads without an order are left out of the index: deleting an order sets
-- order_id to NULL (ON DELETE SET NULL), which must not collide.
-- Safe to re-run. One transaction: run-migrations.sh applies files with plain
-- psql -f, and a half-done merge must not stay behind.

BEGIN;

-- These are repairs, not activity: updated_at orders the merchant's inbox.
ALTER TABLE public.conversations DISABLE TRIGGER update_conversations_updated_at;

UPDATE public.conversations c
SET merchant_id = u.merchant_id
FROM public.users u
WHERE c.user_id = u.id
  AND c.merchant_id IS NULL;

CREATE TEMP TABLE conversation_merge ON COMMIT DROP AS
SELECT
  id,
  first_value(id) OVER (PARTITION BY user_id, order_id ORDER BY created_at, id) AS keep_id
FROM public.conversations
WHERE order_id IS NOT NULL;

DELETE FROM conversation_merge m
WHERE NOT EXISTS (
  SELECT 1 FROM conversation_merge d WHERE d.keep_id = m.keep_id AND d.id <> d.keep_id
);

UPDATE public.conversations k
SET
  history = merged.history,
  updated_at = merged.updated_at,
  -- A person handling any of them handles the merged one.
  conversation_status = CASE WHEN merged.any_human THEN 'human' ELSE latest.conversation_status END,
  current_state = latest.current_state,
  conversation_context = latest.conversation_context,
  assigned_to = COALESCE(latest.assigned_to, k.assigned_to),
  escalated_at = merged.escalated_at,
  escalation_status = CASE WHEN merged.any_pending THEN 'pending' ELSE latest.escalation_status END,
  escalation_requested_at = merged.escalation_requested_at,
  escalation_reason = COALESCE(human.escalation_reason, latest.escalation_reason, k.escalation_reason)
FROM (
  SELECT
    m.keep_id,
    COALESCE(
      (
        SELECT jsonb_agg(e.item ORDER BY e.item->>'timestamp', c2.created_at, e.position)
        FROM conversation_merge m2
        JOIN public.conversations c2 ON c2.id = m2.id
        CROSS JOIN LATERAL jsonb_array_elements(COALESCE(c2.history, '[]'::jsonb))
          WITH ORDINALITY AS e(item, position)
        WHERE m2.keep_id = m.keep_id
      ),
      '[]'::jsonb
    ) AS history,
    max(c.updated_at) AS updated_at,
    bool_or(c.conversation_status = 'human') AS any_human,
    bool_or(c.escalation_status = 'pending') AS any_pending,
    max(c.escalated_at) AS escalated_at,
    max(c.escalation_requested_at) AS escalation_requested_at
  FROM conversation_merge m
  JOIN public.conversations c ON c.id = m.id
  GROUP BY m.keep_id
) merged
JOIN LATERAL (
  SELECT c.*
  FROM conversation_merge m
  JOIN public.conversations c ON c.id = m.id
  WHERE m.keep_id = merged.keep_id
  ORDER BY c.updated_at DESC NULLS LAST, c.id
  LIMIT 1
) latest ON true
LEFT JOIN LATERAL (
  SELECT c.escalation_reason
  FROM conversation_merge m
  JOIN public.conversations c ON c.id = m.id
  WHERE m.keep_id = merged.keep_id AND c.conversation_status = 'human'
  ORDER BY c.updated_at DESC NULLS LAST, c.id
  LIMIT 1
) human ON true
WHERE k.id = merged.keep_id;

DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['whatsapp_outbound_events', 'return_prevention_attempts', 'feedback_requests'] LOOP
    IF to_regclass('public.' || tbl) IS NOT NULL THEN
      EXECUTE format(
        'UPDATE public.%I t SET conversation_id = m.keep_id
           FROM conversation_merge m
          WHERE t.conversation_id = m.id AND m.id <> m.keep_id',
        tbl
      );
    END IF;
  END LOOP;
END $$;

DELETE FROM public.conversations c
USING conversation_merge m
WHERE c.id = m.id AND m.id <> m.keep_id;

ALTER TABLE public.conversations ENABLE TRIGGER update_conversations_updated_at;

CREATE UNIQUE INDEX IF NOT EXISTS uniq_conversations_user_order
  ON public.conversations (user_id, order_id)
  WHERE order_id IS NOT NULL;

COMMIT;

NOTIFY pgrst, 'reload schema';
