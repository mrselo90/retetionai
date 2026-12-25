import { randomUUID } from 'node:crypto';
import { getSupabaseServiceClient } from '@recete/shared';
import type { CustomGuardrail } from './guardrails.js';

/** One change to a store's own rules. The list is never replaced as a whole. */
export type GuardrailChange =
  | { type: 'add'; rule: CustomGuardrail }
  | { type: 'update'; rule: CustomGuardrail }
  | { type: 'remove'; id: string };

const optionalText = (value: unknown) => (typeof value === 'string' ? value.trim() : undefined);

/** Checks a rule sent by a client. Returns the cleaned rule, or what is wrong with it. */
export function parseCustomGuardrail(input: unknown): { rule: CustomGuardrail } | { error: string } {
  const r = (input ?? {}) as Record<string, unknown>;
  const name = optionalText(r.name);
  if (!name) return { error: 'name is required and must be a non-empty string' };

  const { apply_to, match_type, action } = r;
  if (apply_to !== 'user_message' && apply_to !== 'ai_response' && apply_to !== 'both') {
    return { error: 'apply_to must be user_message, ai_response, or both' };
  }
  if (match_type !== 'keywords' && match_type !== 'phrase') {
    return { error: 'match_type must be keywords or phrase' };
  }
  if (action !== 'block' && action !== 'escalate') {
    return { error: 'action must be block or escalate' };
  }

  let value: string[] | string;
  if (match_type === 'phrase') {
    value = String((Array.isArray(r.value) ? r.value[0] : r.value) ?? '').trim();
    if (!value) return { error: 'value must be a non-empty string for phrase' };
  } else {
    const parts = Array.isArray(r.value) ? r.value : String(r.value ?? '').split(',');
    value = parts.map((part) => String(part).trim()).filter(Boolean);
    if (value.length === 0) return { error: 'value must have at least one keyword' };
  }

  return {
    rule: {
      id: optionalText(r.id) || `custom-${randomUUID()}`,
      name,
      description: optionalText(r.description),
      apply_to,
      match_type,
      value,
      action,
      suggested_response: optionalText(r.suggested_response),
    },
  };
}

/** The list after a change, or null when the rule to update is no longer there. */
export function applyGuardrailChange(
  rules: CustomGuardrail[],
  change: GuardrailChange
): CustomGuardrail[] | null {
  if (change.type === 'remove') return rules.filter((rule) => rule.id !== change.id);

  const exists = rules.some((rule) => rule.id === change.rule.id);
  if (change.type === 'update' && !exists) return null;
  // An add that arrives twice (a retried request) must not duplicate the rule.
  return exists
    ? rules.map((rule) => (rule.id === change.rule.id ? change.rule : rule))
    : [...rules, change.rule];
}

const MAX_ATTEMPTS = 5;

/**
 * Applies one change to the stored rules. `rev` goes up on every save and the
 * write only lands on the revision that was read, so changes made at the same
 * moment (two tabs, the Shopify app and the web panel) are all kept.
 * Returns null when the rule to update was deleted in the meantime.
 */
export async function changeCustomGuardrails(
  merchantId: string,
  change: GuardrailChange
): Promise<CustomGuardrail[] | null> {
  const client = getSupabaseServiceClient();

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const { data: merchant, error } = await client
      .from('merchants')
      .select('guardrail_settings')
      .eq('id', merchantId)
      .single();
    if (error) throw new Error(error.message);

    const stored = (merchant?.guardrail_settings ?? {}) as {
      custom_guardrails?: CustomGuardrail[];
      rev?: number;
    };
    const rules = Array.isArray(stored.custom_guardrails) ? stored.custom_guardrails : [];
    const next = applyGuardrailChange(rules, change);
    if (!next) return null;

    const update = client
      .from('merchants')
      .update({ guardrail_settings: { custom_guardrails: next, rev: (stored.rev ?? 0) + 1 } })
      .eq('id', merchantId);
    const { data: saved, error: saveError } = await (
      stored.rev === undefined
        ? update.is('guardrail_settings->>rev', null)
        : update.eq('guardrail_settings->>rev', String(stored.rev))
    ).select('id');
    if (saveError) throw new Error(saveError.message);
    if (saved?.length) return next;
  }
  throw new Error('Guardrails kept changing while saving');
}
