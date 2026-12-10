import { REDACTED, redactSecrets } from '../../shared/steps.js';

/** Text from a server, without the values known to be secret and without what looks like one. Pure. */
export function withoutSecrets(text: string, secrets: readonly string[]): string {
  // Short values (`1`, `true`) are settings, and hiding them would only garble the words.
  const known = secrets.filter((s) => s.length >= 6).sort((a, b) => b.length - a.length);
  return redactSecrets(known.reduce((out, s) => out.split(s).join(REDACTED), text));
}
