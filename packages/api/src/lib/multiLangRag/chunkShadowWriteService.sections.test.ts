import { describe, expect, it, vi } from 'vitest';

vi.mock('@recete/shared', () => ({
  getSupabaseServiceClient: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { buildSectionedChunkDocs, splitDescriptionSections } from './chunkShadowWriteService.js';
import { buildProductI18nSourceSnapshot } from './productI18nSnapshot.js';

describe('splitDescriptionSections', () => {
  it('splits flattened text on section markers', () => {
    const parts = splitDescriptionSections(
      'Intro text [SECTION:INGREDIENTS] Aqua, Glycerin [SECTION:USAGE] Apply twice daily. [SECTION:WARNINGS] Avoid eyes.',
    );
    expect(parts).toEqual([
      { sectionType: 'general', text: 'Intro text' },
      { sectionType: 'ingredients', text: 'Aqua, Glycerin' },
      { sectionType: 'usage', text: 'Apply twice daily.' },
      { sectionType: 'warnings', text: 'Avoid eyes.' },
    ]);
  });

  it('treats text without markers as general and drops empty sections', () => {
    expect(splitDescriptionSections('Just a description')).toEqual([
      { sectionType: 'general', text: 'Just a description' },
    ]);
    expect(splitDescriptionSections('[SECTION:CLAIMS] [SECTION:BENEFITS] Hydrates')).toEqual([
      { sectionType: 'benefits', text: 'Hydrates' },
    ]);
    expect(splitDescriptionSections('')).toEqual([]);
  });
});

describe('buildSectionedChunkDocs', () => {
  it('labels description sections instead of collapsing them into general', () => {
    const docs = buildSectionedChunkDocs({
      product_id: 'p1',
      lang: 'en',
      title: 'Serum',
      // HTML stripping flattens newlines, which used to hide the markers.
      description_html: '<p>Lightweight serum.</p>\n[SECTION:INGREDIENTS]\nAqua, Niacinamide\n[SECTION:USAGE]\nUse at night.',
      specs_json: {},
      faq_json: [],
    });
    const types = docs.map((d) => d.sectionType);
    expect(types).toEqual(['identity', 'general', 'ingredients', 'usage']);
    expect(docs.find((d) => d.sectionType === 'ingredients')?.text).toContain('Aqua, Niacinamide');
  });
});

describe('buildProductI18nSourceSnapshot', () => {
  it('puts merchant instructions in specs only, not also in the description', () => {
    const snapshot = buildProductI18nSourceSnapshot({
      name: 'Serum',
      enriched_text: '[SECTION:USAGE] From the page',
      raw_text: null,
      product_instructions: {
        usage_instructions: 'Two drops at night',
        recipe_summary: 'Layer under moisturiser',
        prevention_tips: 'Avoid the eye area',
      },
    });
    expect(snapshot.description_html).not.toContain('Two drops at night');
    expect(snapshot.description_html).not.toContain('Avoid the eye area');
    expect(snapshot.specs_json).toMatchObject({
      usage_instructions: 'Two drops at night',
      usage_recipe_summary: 'Layer under moisturiser',
      prevention_tips: 'Avoid the eye area',
    });
  });
});
