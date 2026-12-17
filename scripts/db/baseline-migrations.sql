-- One-time baseline of migration tracking for production.
--
-- Production was migrated by hand (psql -f per file) and has no
-- public._migrations table, so supabase/run-migrations.sh cannot tell what is
-- already applied. This file creates the table and records 000..055 as applied
-- WITHOUT running them.
--
-- Run it ONCE, and only after confirming every migration listed below is
-- actually live in the target database (spot-check the newest ones, e.g. the
-- objects created by 046..055). Recording a migration that is not live means
-- it will never be applied.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/db/baseline-migrations.sql
--
-- Afterwards: scripts/db/pending-migrations.sh lists what is still to apply,
-- and supabase/run-migrations.sh applies it. Safe to re-run (no-op).

BEGIN;

CREATE TABLE IF NOT EXISTS public._migrations (
  filename text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

-- Internal bookkeeping only; keep it away from the Supabase REST API.
ALTER TABLE public._migrations ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON public._migrations FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON public._migrations FROM authenticated;
  END IF;
END $$;

INSERT INTO public._migrations (filename) VALUES
  ('000_complete_setup.sql'),
  ('001_initial_schema.sql'),
  ('002_rls_policies.sql'),
  ('003_api_key_rotation.sql'),
  ('004_subscription_system.sql'),
  ('005_performance_indexes.sql'),
  ('006_product_instructions.sql'),
  ('007_merchant_bot_info.sql'),
  ('008_merchant_guardrails.sql'),
  ('009_enrichment_features.sql'),
  ('010_performance_indexes.sql'),
  ('011_return_prevention.sql'),
  ('012_fix_delete_cascades.sql'),
  ('013_notification_phone.sql'),
  ('014_add_super_admin_flag.sql'),
  ('015_merchants_settings.sql'),
  ('016_match_knowledge_chunks.sql'),
  ('017_product_facts.sql'),
  ('018_knowledge_chunk_metadata.sql'),
  ('019_multi_lang_rag_additive.sql'),
  ('020_platform_ai_settings.sql'),
  ('021_platform_ai_settings_memory_controls.sql'),
  ('022_ai_usage_events.sql'),
  ('023_product_enriched_text.sql'),
  ('024_platform_ai_settings_products_cache_ttl.sql'),
  ('025_conversations_escalation.sql'),
  ('026_whatsapp_inbox_outbox.sql'),
  ('027_shopify_customer_identity.sql'),
  ('028_gdpr_exports.sql'),
  ('029_gdpr_jobs.sql'),
  ('030_multi_lang_chunk_shadow_index.sql'),
  ('031_multi_lang_chunk_shadow_retrieval.sql'),
  ('032_platform_ai_settings_model_controls.sql'),
  ('033_platform_ai_settings_allowed_vision_models.sql'),
  ('034_platform_ai_settings_corporate_whatsapp.sql'),
  ('035_delivery_template_events.sql'),
  ('036_rls_architecture_hardening.sql'),
  ('037_fix_scheduled_tasks_merchant_id.sql'),
  ('038_platform_ai_settings_force_corporate_whatsapp.sql'),
  ('039_conversation_context_state.sql'),
  ('040_external_events_processed_at.sql'),
  ('041_conversation_escalation_reason.sql'),
  ('042_knowledge_chunks_dedupe.sql'),
  ('043_knowledge_chunks_merchant_id.sql'),
  ('044_knowledge_chunks_lexical_search.sql'),
  ('045_integrations_unique_shopify_shop.sql'),
  ('046_whatsapp_linked_device.sql'),
  ('047_lock_merchants_integrations.sql'),
  ('048_users_whatsapp_consent_source.sql'),
  ('049_rag_lexical_any_term_language_aware.sql'),
  ('050_restore_match_knowledge_chunks_i18n_embedding_model.sql'),
  ('051_knowledge_chunks_i18n_hnsw.sql'),
  -- Applied by hand on 2026-12-17, before this baseline existed.
  ('052_lock_addons_and_usage_functions.sql'),
  ('053_users_unique_phone_lookup.sql'),
  ('054_deletion_foreign_keys.sql'),
  ('055_scheduled_tasks_status_reason.sql')
ON CONFLICT (filename) DO NOTHING;

COMMIT;
