import { describe, it, expect } from 'vitest';
import { mergePersonaSettings } from './personaSettings.js';

describe('mergePersonaSettings', () => {
  it('keeps stored keys the patch does not mention', () => {
    expect(mergePersonaSettings({ tone: 'friendly', ai_vision_enabled: true }, { tone: 'formal' })).toEqual({
      tone: 'formal',
      ai_vision_enabled: true,
    });
  });

  it('removes keys sent as null so a cleared field falls back to the default', () => {
    const merged = mergePersonaSettings(
      { bot_name: 'Ayse', whatsapp_welcome_template: 'Hi {name}', tone: 'friendly' },
      { bot_name: null, whatsapp_welcome_template: null, tone: 'friendly' },
    );
    expect(merged).toEqual({ tone: 'friendly' });
    expect('bot_name' in merged).toBe(false);
  });

  it('leaves false, 0 and empty-string values alone', () => {
    expect(mergePersonaSettings({}, { emoji: false, n: 0, s: '' })).toEqual({ emoji: false, n: 0, s: '' });
  });
});
