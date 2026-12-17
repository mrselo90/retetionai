-- Replace the multilingual chunk index: ivfflat(lists=100) -> HNSW.
--
-- The ivfflat index was built with 100 lists and searched with the default
-- ivfflat.probes = 1, so each query scanned roughly one list in a hundred. On a
-- small table that is ~1% of the vectors, and the shop/language/product filters
-- are applied after that scan: most queries could not find a merchant's chunks
-- even when they were the right answer. ivfflat lists also need retraining as
-- the table grows; HNSW does not.
--
-- hnsw.iterative_scan (pgvector >= 0.8) keeps scanning the graph until enough
-- rows survive the WHERE filters, which is exactly the shop/language/product
-- scoping every query here has.

begin;

drop index if exists public.idx_knowledge_chunks_i18n_embedding_ivfflat;

create index if not exists idx_knowledge_chunks_i18n_embedding_hnsw
  on public.knowledge_chunks_i18n using hnsw (embedding vector_cosine_ops);

alter function public.match_knowledge_chunks_i18n(
  uuid, text, vector, uuid[], text[], text[], double precision, integer, text
) set hnsw.iterative_scan = 'strict_order';

alter function public.match_knowledge_chunks_i18n(
  uuid, text, vector, uuid[], text[], text[], double precision, integer, text
) set hnsw.ef_search = 100;

commit;
