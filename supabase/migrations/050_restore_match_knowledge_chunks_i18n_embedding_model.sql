-- Restore match_knowledge_chunks_i18n to the signature the API calls.
--
-- Migration 031 was edited after production applied it: the parameter
-- p_embedding_model was added to the file, but production kept the older
-- 8-parameter function. unifiedRetrieval.ts has passed p_embedding_model since
-- 2026-03-23, so every dense multilingual search in production failed with
-- PGRST202 ("could not find the function") and fell back to the legacy table.
-- The multilingual index (knowledge_chunks_i18n) never served an answer.
--
-- Dropping the 8-parameter version, rather than adding an overload, keeps a
-- single function so PostgREST can never resolve a call to the wrong one.

begin;

drop function if exists public.match_knowledge_chunks_i18n(
  uuid, text, vector, uuid[], text[], text[], double precision, integer
);

create or replace function public.match_knowledge_chunks_i18n(
  p_shop_id uuid,
  p_language_code text,
  p_query_embedding vector(1536),
  p_product_ids uuid[] default null,
  p_chunk_types text[] default null,
  p_source_types text[] default null,
  p_match_threshold float default 0.6,
  p_match_count int default 8,
  p_embedding_model text default null
)
returns table (
  id uuid,
  product_id uuid,
  language_code text,
  chunk_text text,
  chunk_index int,
  chunk_type text,
  section_type text,
  source_type text,
  source_kind text,
  content_hash text,
  similarity float
)
language sql
stable
as $$
  select
    kc.id,
    kc.product_id,
    kc.language_code::text,
    kc.chunk_text,
    kc.chunk_index,
    kc.chunk_type,
    kc.section_type,
    kc.source_type,
    kc.source_kind,
    kc.content_hash,
    (1 - (kc.embedding <=> p_query_embedding))::float as similarity
  from public.knowledge_chunks_i18n kc
  where kc.shop_id = p_shop_id
    and kc.language_code = p_language_code
    and (p_product_ids is null or kc.product_id = any(p_product_ids))
    and (p_chunk_types is null or kc.chunk_type = any(p_chunk_types))
    and (p_source_types is null or kc.source_type = any(p_source_types))
    and (p_embedding_model is null or kc.embedding_model = p_embedding_model)
    and (1 - (kc.embedding <=> p_query_embedding)) >= p_match_threshold
  order by kc.embedding <=> p_query_embedding asc
  limit greatest(1, coalesce(p_match_count, 8));
$$;

-- Server-side only: the API calls this with the service role. The old function
-- kept Supabase's default EXECUTE for anon/authenticated; this one does not.
revoke all on function public.match_knowledge_chunks_i18n(
  uuid, text, vector, uuid[], text[], text[], double precision, integer, text
) from public, anon, authenticated;
grant execute on function public.match_knowledge_chunks_i18n(
  uuid, text, vector, uuid[], text[], text[], double precision, integer, text
) to service_role;

commit;

-- PostgREST caches function signatures; make it see the new one now.
notify pgrst, 'reload schema';
