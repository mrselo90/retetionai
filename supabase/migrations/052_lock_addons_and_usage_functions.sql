-- Migration 052: browser-facing roles lose direct access to add-on and
-- return-prevention rows, and to the usage/plan-limit functions.
--
-- Migration 011 gave merchant_addons and return_prevention_attempts the policy
-- `USING (merchant_id = merchant_id)`, which is true for every row, and both
-- tables kept Supabase's default grants for anon/authenticated. Production has
-- since drifted to `merchant_id = auth.uid()` (merchant ids are not auth user
-- ids, so that is wrong as well). Either way a client with the public anon key
-- could read, and write, add-on state (status 'active' unlocks add-on features)
-- through PostgREST.
--
-- Nothing outside the API reads or writes these tables with a user JWT: the
-- web dashboard and Shopify shell go through the API, and the API and workers
-- use the service role, which bypasses RLS. Same model as migrations 036/047.
--
-- get_merchant_usage / get_plan_limits take any merchant id, so they also leak
-- another store's usage and plan. Only the service role needs them.

BEGIN;

ALTER TABLE public.merchant_addons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.return_prevention_attempts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.merchant_addons FROM anon, authenticated;
REVOKE ALL ON TABLE public.return_prevention_attempts FROM anon, authenticated;

-- The known names (migration 011's), then any other policy left on the two
-- tables, whatever production calls it: one permissive policy is enough to
-- reopen access, so none may survive next to the deny-all one.
DROP POLICY IF EXISTS "merchant_addons_isolation" ON public.merchant_addons;
DROP POLICY IF EXISTS "rpa_isolation" ON public.return_prevention_attempts;

DO $$
DECLARE
  pol record;
BEGIN
  FOR pol IN
    SELECT schemaname, tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN ('merchant_addons', 'return_prevention_attempts')
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I', pol.policyname, pol.schemaname, pol.tablename);
  END LOOP;
END
$$;

CREATE POLICY "merchant_addons_service_only" ON public.merchant_addons
  FOR ALL USING (false) WITH CHECK (false);

CREATE POLICY "rpa_service_only" ON public.return_prevention_attempts
  FOR ALL USING (false) WITH CHECK (false);

REVOKE EXECUTE ON FUNCTION public.get_merchant_usage(UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.get_plan_limits(UUID) FROM PUBLIC, anon, authenticated;
-- The API calls get_merchant_usage through the service role; without PUBLIC it
-- needs its own grant.
GRANT EXECUTE ON FUNCTION public.get_merchant_usage(UUID, TIMESTAMPTZ) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_plan_limits(UUID) TO service_role;

COMMENT ON TABLE public.merchant_addons IS
  'Add-on activation per merchant. Access via API/service role only.';
COMMENT ON TABLE public.return_prevention_attempts IS
  'Return prevention attempts per conversation. Access via API/service role only.';

COMMIT;
