/**
 * Merge a persona_settings patch into the stored blob.
 *
 * Keys absent from the patch keep their stored value (callers send only the
 * keys they own). A key sent as `null` is removed, so a merchant can clear a
 * field such as bot_name or whatsapp_welcome_template and fall back to the
 * default instead of keeping the old value forever.
 */
export function mergePersonaSettings(
  current: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...current, ...patch };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete merged[key];
  }
  return merged;
}
