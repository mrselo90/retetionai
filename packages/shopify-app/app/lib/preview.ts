/**
 * The home page's pre-plan preview: which of the store's products to show,
 * and how the products drafted there count toward setup.
 * Server work is in preview.server.ts; this file is safe for the client.
 */
import type { PreviewState } from '../platform.server';

/** What the preview's actions answer (routes/app.preview.tsx). */
export type PreviewActionResult =
  | {
      ok: true;
      intent: string;
      preview?: PreviewState;
      answer?: string;
      question?: string;
      /** The product a question was about (Recete id). */
      productId?: string;
      productName?: string | null;
      sentToday?: number;
      perDay?: number;
    }
  | { ok: false; intent: string; error: string; limitReached?: boolean; preview?: PreviewState };

/** Products drafted in the preview (the API allows this many, lifetime). */
export const PREVIEW_PRODUCT_COUNT = 3;

/** Longest question the preview sends (the API refuses more). */
export const PREVIEW_QUESTION_MAX = 500;

interface CatalogLike {
  id: string;
  title: string;
  status?: string;
  descriptionHtml?: string;
  productType?: string;
  isGiftCard?: boolean;
}

/**
 * Gift cards have nothing to explain after delivery; the first test on a fresh
 * store picked one as a preview product (2026-12-18).
 */
function isGiftCardLike(p: CatalogLike): boolean {
  if (p.isGiftCard) return true;
  const type = String(p.productType || '').toLowerCase();
  const title = String(p.title || '').toLowerCase();
  return type.includes('gift card') || /\bgift ?card\b/.test(title) || /hediye ?kart/.test(title);
}

function descriptionLength(html: string | undefined): number {
  return String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().length;
}

function hasText(html: string | undefined): boolean {
  return Boolean(
    (html || '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

/**
 * Up to `count` catalog products to draft, skipping ones drafted before.
 * Active products with a description first: a draft from a title alone says
 * little, and the merchant judges Recete by these. Catalog order otherwise.
 */
export function pickPreviewProducts<T extends CatalogLike>(
  catalog: T[],
  alreadyDrafted: string[],
  count: number
): T[] {
  if (count <= 0) return [];
  const skip = new Set(alreadyDrafted);
  const rank = (p: T) =>
    (String(p.status || 'ACTIVE').toUpperCase() === 'ACTIVE' ? 0 : 2) +
    (hasText(p.descriptionHtml) ? 0 : 1);
  // Within a rank, the richest description first: it gives the preview the
  // most to show (usage, warnings), which is the point of the card.
  return catalog
    .filter((p) => p.id && p.title?.trim() && !skip.has(p.id) && !isGiftCardLike(p))
    .map((p, index) => ({ p, index, len: descriptionLength(p.descriptionHtml) }))
    .sort((a, b) => rank(a.p) - rank(b.p) || b.len - a.len || a.index - b.index)
    .slice(0, count)
    .map(({ p }) => p);
}

/**
 * Products set up outside the preview. Before a plan, preview drafts are a
 * sample: they must not tick the products step, nor stop auto-setup from
 * drafting the rest of the catalog once the plan is approved.
 */
export function productsBeyondPreview(
  productCount: number,
  previewDraftKeys: string[] | undefined
): number {
  return Math.max(0, productCount - (previewDraftKeys?.length || 0));
}
