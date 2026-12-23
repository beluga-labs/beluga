import { describe, expect, it } from 'vitest';
import { joinHead } from '../src/shared/voice-join.js';

describe('the first words, said before Claude listened', () => {
  it('go before Claude’s, joined where both say the same', () => {
    expect(joinHead('Please open the settings page and', 'The settings page, and check the microphone.')).toBe('Please open the settings page, and check the microphone.');
    // Claude's first word was cut off in the middle.
    expect(joinHead('Lütfen ayarlar sayfasını aç ve', 'lar sayfasını aç ve mikrofonu kontrol et.')).toBe('Lütfen ayarlar sayfasını aç ve mikrofonu kontrol et.');
    // Claude had them all.
    expect(joinHead('Fix the login', 'Fix the login page.')).toBe('Fix the login page.');
  });

  it('are never guessed: nothing in common, no join', () => {
    expect(joinHead('Fix the login', 'and then ship it')).toBeUndefined();
    expect(joinHead('', 'and then ship it')).toBeUndefined();
  });
});
