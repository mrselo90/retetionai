-- 056: a small pre-payment preview allowance, and per-merchant funnel events.
--
-- Merchants installed the app and left without picking a plan: every AI
-- feature needs an approved plan (requirePaidSubscription), so they never saw
-- what Recete writes for their own products. The home page now drafts the
-- post-delivery message for a few of the store's products and answers a few
-- test questions before payment, through dedicated /api/preview routes. The
-- paid gate itself is unchanged.
--
--   1. merchant_preview_usage: lifetime counters for those preview calls, one
--      row per merchant. The limits live in the API (lib/previewAllowance.ts)
--      and are passed to consume_preview_allowance, which grants at most what
--      is left, atomically (row lock), so two tabs cannot both spend the last
--      draft. draft_keys are the Shopify product ids drafted in the preview;
--      auto-setup after payment skips them instead of drafting them again.
--      Kept on a data reset: the allowance is per store, for its lifetime.
--
--   2. merchant_funnel_events: the first time each funnel step happened for a
--      merchant (app_installed, preview_viewed, preview_question_asked,
--      plan_approved, whatsapp_linked, first_customer_message_sent,
--      test_message_sent). One row per (merchant, event); writers insert and
--      ignore the conflict, so the first timestamp is kept. Read by
--      GET /api/admin/funnel.
--
-- Both tables are service-role only, like 036/047/052: nothing reads them
-- with a user JWT.

BEGIN;

-- 1. Preview allowance --------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.merchant_preview_usage (
  merchant_id UUID PRIMARY KEY REFERENCES public.merchants(id) ON DELETE CASCADE,
  drafts_used INTEGER NOT NULL DEFAULT 0 CHECK (drafts_used >= 0),
  questions_used INTEGER NOT NULL DEFAULT 0 CHECK (questions_used >= 0),
  draft_keys TEXT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.merchant_preview_usage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.merchant_preview_usage FROM anon, authenticated;
DROP POLICY IF EXISTS "merchant_preview_usage_service_only" ON public.merchant_preview_usage;
CREATE POLICY "merchant_preview_usage_service_only" ON public.merchant_preview_usage
  FOR ALL USING (false) WITH CHECK (false);

-- Grants up to p_requested units of p_kind ('drafts' | 'questions'), never
-- past p_limit, and returns how many were granted (0 when used up).
CREATE OR REPLACE FUNCTION public.consume_preview_allowance(
  p_merchant_id UUID,
  p_kind TEXT,
  p_requested INTEGER,
  p_limit INTEGER
) RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_used INTEGER;
  v_granted INTEGER;
BEGIN
  IF p_kind NOT IN ('drafts', 'questions') THEN
    RAISE EXCEPTION 'unknown preview allowance kind: %', p_kind;
  END IF;
  IF p_requested IS NULL OR p_requested <= 0 THEN
    RETURN 0;
  END IF;

  INSERT INTO public.merchant_preview_usage (merchant_id)
  VALUES (p_merchant_id)
  ON CONFLICT (merchant_id) DO NOTHING;

  SELECT CASE WHEN p_kind = 'drafts' THEN drafts_used ELSE questions_used END
    INTO v_used
    FROM public.merchant_preview_usage
   WHERE merchant_id = p_merchant_id
   FOR UPDATE;

  v_granted := LEAST(p_requested, GREATEST(COALESCE(p_limit, 0) - v_used, 0));
  IF v_granted > 0 THEN
    IF p_kind = 'drafts' THEN
      UPDATE public.merchant_preview_usage
         SET drafts_used = drafts_used + v_granted, updated_at = NOW()
       WHERE merchant_id = p_merchant_id;
    ELSE
      UPDATE public.merchant_preview_usage
         SET questions_used = questions_used + v_granted, updated_at = NOW()
       WHERE merchant_id = p_merchant_id;
    END IF;
  END IF;
  RETURN v_granted;
END;
$$;

-- Gives back units granted for a call that then failed (the model errored),
-- so a failure does not cost the merchant part of the preview.
CREATE OR REPLACE FUNCTION public.release_preview_allowance(
  p_merchant_id UUID,
  p_kind TEXT,
  p_amount INTEGER
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RETURN;
  END IF;
  IF p_kind = 'drafts' THEN
    UPDATE public.merchant_preview_usage
       SET drafts_used = GREATEST(drafts_used - p_amount, 0), updated_at = NOW()
     WHERE merchant_id = p_merchant_id;
  ELSIF p_kind = 'questions' THEN
    UPDATE public.merchant_preview_usage
       SET questions_used = GREATEST(questions_used - p_amount, 0), updated_at = NOW()
     WHERE merchant_id = p_merchant_id;
  ELSE
    RAISE EXCEPTION 'unknown preview allowance kind: %', p_kind;
  END IF;
END;
$$;

-- Adds Shopify product ids to draft_keys, without duplicates.
CREATE OR REPLACE FUNCTION public.add_preview_draft_keys(
  p_merchant_id UUID,
  p_keys TEXT[]
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.merchant_preview_usage (merchant_id, draft_keys)
  VALUES (p_merchant_id, ARRAY(SELECT DISTINCT unnest(COALESCE(p_keys, '{}'))))
  ON CONFLICT (merchant_id) DO UPDATE
    SET draft_keys = ARRAY(
          SELECT DISTINCT k
            FROM unnest(public.merchant_preview_usage.draft_keys || COALESCE(p_keys, '{}')) AS k
        ),
        updated_at = NOW();
END;
$$;

REVOKE EXECUTE ON FUNCTION public.consume_preview_allowance(UUID, TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.release_preview_allowance(UUID, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.add_preview_draft_keys(UUID, TEXT[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_preview_allowance(UUID, TEXT, INTEGER, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.release_preview_allowance(UUID, TEXT, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.add_preview_draft_keys(UUID, TEXT[]) TO service_role;

-- 2. Funnel events ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.merchant_funnel_events (
  merchant_id UUID NOT NULL REFERENCES public.merchants(id) ON DELETE CASCADE,
  event TEXT NOT NULL CHECK (event IN (
    'app_installed',
    'preview_viewed',
    'preview_question_asked',
    'plan_approved',
    'whatsapp_linked',
    'first_customer_message_sent',
    'test_message_sent'
  )),
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (merchant_id, event)
);

CREATE INDEX IF NOT EXISTS merchant_funnel_events_event_idx
  ON public.merchant_funnel_events (event, occurred_at);

ALTER TABLE public.merchant_funnel_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.merchant_funnel_events FROM anon, authenticated;
DROP POLICY IF EXISTS "merchant_funnel_events_service_only" ON public.merchant_funnel_events;
CREATE POLICY "merchant_funnel_events_service_only" ON public.merchant_funnel_events
  FOR ALL USING (false) WITH CHECK (false);

-- Backfill what the existing data already shows, so stores installed before
-- this migration are in the funnel. Marked backfilled: the timestamps are the
-- best available, not the moment the step happened.
INSERT INTO public.merchant_funnel_events (merchant_id, event, occurred_at, metadata)
SELECT m.id, 'app_installed', m.created_at, '{"backfilled": true}'::jsonb
  FROM public.merchants m
 WHERE m.created_at IS NOT NULL
   AND EXISTS (
     SELECT 1 FROM public.integrations i
      WHERE i.merchant_id = m.id AND i.provider = 'shopify'
   )
ON CONFLICT (merchant_id, event) DO NOTHING;

INSERT INTO public.merchant_funnel_events (merchant_id, event, occurred_at, metadata)
SELECT m.id, 'plan_approved', COALESCE(m.subscription_starts_at, m.updated_at, NOW()),
       '{"backfilled": true}'::jsonb
  FROM public.merchants m
 WHERE m.subscription_status = 'active'
ON CONFLICT (merchant_id, event) DO NOTHING;

INSERT INTO public.merchant_funnel_events (merchant_id, event, occurred_at, metadata)
SELECT w.merchant_id, 'whatsapp_linked', COALESCE(w.first_paired_at, w.connected_at),
       '{"backfilled": true}'::jsonb
  FROM public.whatsapp_connections w
 WHERE COALESCE(w.first_paired_at, w.connected_at) IS NOT NULL
ON CONFLICT (merchant_id, event) DO NOTHING;

COMMIT;
