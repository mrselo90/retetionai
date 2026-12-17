// Re-index every product's multilingual chunks with the current chunking.
//
// Run on the server from packages/api after a deploy that changes chunking:
//   node -r dotenv/config scripts/reindex-i18n-chunks.mjs [--merchant <uuid>]
//
// Uses the built dist/, sequentially, one product at a time. Prints counts only
// (no product text). Each product is swapped insert-then-delete, so a failure
// leaves its previous chunks in place.
import { getSupabaseServiceClient } from '@recete/shared';
import { MultiLangChunkShadowWriteService } from '../dist/lib/multiLangRag/chunkShadowWriteService.js';

const merchantArg = process.argv.indexOf('--merchant');
const merchantId = merchantArg > -1 ? process.argv[merchantArg + 1] : null;

const svc = getSupabaseServiceClient();
let query = svc.from('products').select('id, merchant_id');
if (merchantId) query = query.eq('merchant_id', merchantId);
const { data: products, error } = await query;
if (error) {
  console.error('product lookup failed:', error.message);
  process.exit(1);
}

const writer = new MultiLangChunkShadowWriteService();
let ok = 0;
let failed = 0;
for (const product of products ?? []) {
  try {
    await writer.syncProduct(product.merchant_id, product.id);
    ok++;
  } catch (err) {
    failed++;
    console.error(`product ${product.id}: ${err instanceof Error ? err.message : String(err)}`);
  }
}
console.log(`re-indexed ${ok} products, ${failed} failed, of ${products?.length ?? 0}`);
process.exit(failed > 0 ? 1 : 0);
