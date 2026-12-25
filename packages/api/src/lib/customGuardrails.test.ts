import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  settings: {} as any,
  /** Runs once, between a read and the write that follows it. */
  beforeWrite: null as null | (() => void),
}));

vi.mock('@recete/shared', () => ({
  getSupabaseServiceClient: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          single: async () => ({
            data: { guardrail_settings: structuredClone(db.settings) },
            error: null,
          }),
        }),
      }),
      update: (values: any) => {
        const save = (rev: string | null) => ({
          select: async () => {
            db.beforeWrite?.();
            db.beforeWrite = null;
            const current = db.settings.rev === undefined ? null : String(db.settings.rev);
            if (current !== rev) return { data: [], error: null };
            db.settings = values.guardrail_settings;
            return { data: [{ id: 'm1' }], error: null };
          },
        });
        return {
          eq: () => ({
            is: () => save(null),
            eq: (_column: string, rev: string) => save(rev),
          }),
        };
      },
    }),
  }),
}));

import { changeCustomGuardrails, parseCustomGuardrail } from './customGuardrails.js';

const rule = (id: string, name = id) => ({
  id,
  name,
  apply_to: 'both' as const,
  match_type: 'phrase' as const,
  value: 'x',
  action: 'block' as const,
});
const ids = () => db.settings.custom_guardrails.map((r: any) => r.id);

describe('changeCustomGuardrails', () => {
  beforeEach(() => {
    db.settings = { custom_guardrails: [rule('a')] };
    db.beforeWrite = null;
  });

  it('keeps a rule another tab saved between the read and the write', async () => {
    db.beforeWrite = () => {
      db.settings = { custom_guardrails: [rule('a'), rule('b')], rev: 1 };
    };
    await changeCustomGuardrails('m1', { type: 'add', rule: rule('c') });
    expect(ids()).toEqual(['a', 'b', 'c']);
    expect(db.settings.rev).toBe(2);
  });

  it('changes only the rule it was given', async () => {
    db.settings = { custom_guardrails: [rule('a'), rule('b')], rev: 4 };
    await changeCustomGuardrails('m1', { type: 'update', rule: rule('b', 'new') });
    expect(db.settings.custom_guardrails.map((r: any) => r.name)).toEqual(['a', 'new']);
    await changeCustomGuardrails('m1', { type: 'remove', id: 'a' });
    expect(ids()).toEqual(['b']);
  });

  it('reports an update to a rule that was deleted elsewhere, and does not bring it back', async () => {
    expect(await changeCustomGuardrails('m1', { type: 'update', rule: rule('gone') })).toBeNull();
    expect(ids()).toEqual(['a']);
  });

  it('does not add the same rule twice', async () => {
    await changeCustomGuardrails('m1', { type: 'add', rule: rule('c') });
    await changeCustomGuardrails('m1', { type: 'add', rule: rule('c') });
    expect(ids()).toEqual(['a', 'c']);
  });
});

describe('parseCustomGuardrail', () => {
  it('splits keywords and gives a new rule an id', () => {
    const result = parseCustomGuardrail({ ...rule('', 'n'), match_type: 'keywords', value: 'a, b,, ' });
    expect(result).toMatchObject({ rule: { value: ['a', 'b'] } });
    expect('rule' in result && result.rule.id).toMatch(/^custom-/);
  });

  it('refuses a rule that could never match', () => {
    expect(parseCustomGuardrail({ ...rule('a'), value: ' ' })).toHaveProperty('error');
    expect(
      parseCustomGuardrail({ ...rule('a'), match_type: 'keywords', value: [] })
    ).toHaveProperty('error');
  });
});
