# Retrieval eval

Measures whether retrieval finds the evidence that answers a customer question,
before any LLM is involved. It runs production code (`queryKnowledgeBaseI18n`,
the rank fusion and rerank, `getCosmeticRagPolicy`, the chunk builder) against a
throwaway Postgres + pgvector with the real SQL functions from
`supabase/migrations`.

```bash
OPENAI_API_KEY=... pnpm --filter @recete/api eval:retrieval
```

Needs Docker. Embeddings (`text-embedding-3-small`, as in production) are cached
in `tmp/rag-eval-embeddings.json`, so reruns are free. Without a local key, set
`RAG_EVAL_PROXY_CMD` to a command that starts `evals/lib/openaiProxy.mjs` where
the key lives (e.g. over ssh); the local index and the model client are shared
with the answer eval in `evals/lib`.
`RAG_EVAL_THRESHOLD` overrides the dense similarity floor for the "current" run.

- `fixtures.json`: fictional cosmetics products (TR, EN, HU) and questions. A
  case passes when one of the top-K chunks from the expected product contains
  one of `expect.anyOf`. `scope: "product"` means the product is known
  (post-purchase, order-scoped); `"none"` means retrieval has to find it.
  Cases with `expect: null` are off-catalogue (shipping, returns, ...) and only
  show whether unrelated product text comes back as "evidence".
- Two variants: `baseline` (migrations up to 044, thresholds 0.55-0.65) and
  `current` (every later migration touching the chunk index, the policy as in
  the code). Per-case results go to `tmp/rag-retrieval-eval.json`.

Add a case whenever a real question fails, and rerun before changing
`DENSE_SIMILARITY_FLOOR`, the keyword search, the chunking or the rerank.

Results after the 2026-12-17 pass (12 products including lookalike variants
of the same line, 81 questions including follow-ups; migrations 050/051, section
labels, product name on every chunk, no-floor fallback for a known product):

| | baseline | current |
|---|---|---|
| evidence found | 84% (63/75) | 97% (73/75) |
| product known | 100% | 98% |
| no product context | 43% | 95% |
| right product ranked first (no context) | 43% | 100% |
| empty retrievals | 16% | 0% |

Still missed: `tr-none-spf-reapply`, `hu-cleanser-fragrance`. The eval DB now
creates Supabase's `anon`/`authenticated`/`service_role` roles, because
migrations grant on them.

Results when the floor and keyword search were fixed (migration 049):

| | baseline | current |
|---|---|---|
| evidence found | 15% (7/46) | 96% (44/46) |
| product known | 6% | 94% |
| no product context | 45% | 100% |
| empty retrievals | 85% | 4% |
| off-catalogue questions with evidence | 0/4 | 0/4 |
