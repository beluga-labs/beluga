import { redactSecrets } from '../../shared/steps.js';
import { Masker } from '../../telemetry/mask.js';

/**
 * A message without what no file may keep: keys by their shapes, passwords, emails, home folders (the
 * rules for what leaves this computer, telemetry/mask.ts), and the exact values of your variables.
 */
export type CleanWords = (words: string) => string;

export function wordsCleaner(secrets: () => Iterable<string> = () => []): CleanWords {
  const masker = new Masker();
  return (words) => {
    masker.setSecrets(secrets());
    // First the one that also takes a key block whose end is missing: the other cuts very long words.
    return masker.mask(redactSecrets(words));
  };
}
