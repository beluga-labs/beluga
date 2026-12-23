import { REDACTED, redactSecrets } from '../../shared/steps.js';

/** Text from a server, without the values known to be secret and without what looks like one. Pure. */
export function withoutSecrets(text: string, secrets: readonly string[]): string {
  return redactSecrets(withoutKnown(text, secrets));
}

/**
 * What a server sent (an answer, its tools), without the values known to be secret, at any depth.
 * The rest stays as it is, also what only looks like a secret: it is the tool's result. Pure.
 */
export function withoutKnown<T>(value: T, secrets: readonly string[]): T {
  // Short values (`1`, `true`) are settings, and hiding them would only garble the words.
  const known = [...new Set(secrets.filter((s) => s.length >= 6).flatMap((s) => [s, encodeURIComponent(s), JSON.stringify(s).slice(1, -1)]))].sort((a, b) => b.length - a.length);
  if (!known.length) return value;
  const clean = (text: string): string => known.reduce((out, s) => (out.includes(s) ? out.split(s).join(REDACTED) : out), text);
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return clean(v);
    if (Array.isArray(v)) return v.map(walk);
    return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [clean(k), walk(x)])) : v;
  };
  return walk(value) as T;
}

/** A name or an address with `*` for any text. */
export const wildcard = (pattern: string): RegExp => new RegExp(`^${pattern.split('*').map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 's');

/** A name with every run of other characters as one `_`: agents write `parallel-search` and `parallel_search` for one server. */
export const fold = (name: string): string => name.replace(/[^a-zA-Z0-9]+/g, '_');
