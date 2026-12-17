-- Migration 054: foreign keys that blocked deleting customers and merchants
--
-- These references were created without an ON DELETE action (migrations 009
-- and 011), so deleting an order, product, conversation, user or integration
-- they point at failed with 23503. The API now deletes these rows first; this
-- makes the schema agree so no other delete path trips on them.
--
--   abandoned_carts.user_id               -> users          CASCADE (customer data)
--   abandoned_carts.integration_id        -> integrations   SET NULL
--   return_prevention_attempts.order_id   -> orders         SET NULL
--   return_prevention_attempts.product_id -> products       SET NULL
--   feedback_requests.conversation_id     -> conversations  SET NULL
--
-- Safe to re-run: existing constraints on these columns are looked up by
-- column (not by name), dropped and recreated.

DO $$
DECLARE
  fk record;
  spec record;
BEGIN
  FOR spec IN
    SELECT * FROM (VALUES
      ('abandoned_carts', 'user_id', 'users', 'CASCADE'),
      ('abandoned_carts', 'integration_id', 'integrations', 'SET NULL'),
      ('return_prevention_attempts', 'order_id', 'orders', 'SET NULL'),
      ('return_prevention_attempts', 'product_id', 'products', 'SET NULL'),
      ('feedback_requests', 'conversation_id', 'conversations', 'SET NULL')
    ) AS t(tbl, col, ref_tbl, on_delete)
  LOOP
    IF to_regclass('public.' || spec.tbl) IS NULL THEN
      CONTINUE;
    END IF;

    FOR fk IN
      SELECT con.conname
      FROM pg_constraint con
      JOIN pg_class cl ON cl.oid = con.conrelid
      JOIN pg_namespace ns ON ns.oid = cl.relnamespace
      JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = con.conkey[1]
      WHERE con.contype = 'f'
        AND ns.nspname = 'public'
        AND cl.relname = spec.tbl
        AND att.attname = spec.col
        AND array_length(con.conkey, 1) = 1
    LOOP
      EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I', spec.tbl, fk.conname);
    END LOOP;

    EXECUTE format(
      'ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES public.%I(id) ON DELETE %s',
      spec.tbl,
      spec.tbl || '_' || spec.col || '_fkey',
      spec.col,
      spec.ref_tbl,
      spec.on_delete
    );
  END LOOP;
END $$;
