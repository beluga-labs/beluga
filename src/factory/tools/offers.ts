import { homedir } from 'node:os';
import path from 'node:path';
import type { OwnerMcpEntry } from '../../agent/runtime/claude/owner-mcp.js';
import { YOUR_COMPUTER } from '../../shared/assistant.js';
import { ToolAdd, type ToolOffer } from '../../shared/factory-tools.js';
import { redactTokens } from '../../shared/steps.js';

/**
 * The MCP servers of this computer that could be used on a factory too: each one's name and how it is
 * set up, and the names of the values it needs, never a value. One whose address or arguments hold a
 * key, or that needs something of this computer, stays, and says why. Pure. The entries are read with
 * no variable filled in (`${NAME}` stays as written), so a value can't come along that way either.
 */

const SECRET_WORD = /(^|[^a-z])(api[-_]?key|key|token|secret|password|passwd|credential|auth|bearer|signature|sig)s?($|[^a-z])/i;
/** A long run of letters and digits mixed: a key by its shape. */
const KEY_SHAPE = /(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{24,}/;
const holdsKey = (text: string): boolean => SECRET_WORD.test(text) || KEY_SHAPE.test(text) || redactTokens(text) !== text;
const FILLED = /\$\{?[A-Za-z_]/;
const HERE_HOST = /^(localhost|127\.|0\.0\.0\.0|\[|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)|\.(local|internal|lan|home)$/i;
const VALUE_NAME = /^[A-Za-z_][A-Za-z0-9_-]{0,99}$/;

const addressHoldsKey = (url: URL): boolean => Boolean(url.username || url.password || url.hash) || [...url.searchParams].some(([k, v]) => holdsKey(k) || holdsKey(v)) || url.pathname.split('/').some((p) => KEY_SHAPE.test(p) || redactTokens(p) !== p);

/** An address that means the same on another computer, is encrypted, and holds no key. */
export function plainWebAddress(address: string): boolean {
  if (FILLED.test(address) || !URL.canParse(address)) return false;
  const url = new URL(address);
  return url.protocol === 'https:' && !HERE_HOST.test(url.hostname) && !addressHoldsKey(url);
}

const KEY_WHY = 'Its settings hold a key. Add it there by hand, and type the key there.';

export function toolOffers(entries: readonly OwnerMcpEntry[], home = homedir()): ToolOffer[] {
  const seen = new Set<string>();
  return entries.flatMap((e): ToolOffer[] => {
    const label = (e.from === 'plugin' ? e.name.split(':').slice(2).join(':') : e.name) || e.name;
    const name = label.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 60);
    if (!name || seen.has(name.toLowerCase())) return [];
    seen.add(name.toLowerCase());
    const base = { name, label: label.slice(0, 80) };
    const said = configOf(e.config as unknown as Record<string, unknown>, home);
    if ('stays' in said) return [{ ...base, ...said }];
    const add = ToolAdd.safeParse({ ...base, config: said });
    return [add.success ? { ...base, add: add.data } : { ...base, stays: 'It is set up in a way the factory can’t use.' }];
  });
}

function configOf(c: Readonly<Record<string, unknown>>, home: string): { readonly stays: string } | Readonly<Record<string, unknown>> {
  const names = (o: unknown): string[] => (o && typeof o === 'object' ? Object.keys(o) : []);
  if (typeof c.url === 'string') {
    if (c.type === 'sse') return { stays: 'It uses an older kind of connection that the factory doesn’t take.' };
    if (c.headersHelper !== undefined) return { stays: `A program on ${YOUR_COMPUTER} makes its key.` };
    if (FILLED.test(c.url)) return { stays: KEY_WHY };
    if (!URL.canParse(c.url)) return { stays: 'Its address can’t be read.' };
    const url = new URL(c.url);
    if (HERE_HOST.test(url.hostname)) return { stays: `It runs on ${YOUR_COMPUTER}, or in its network.` };
    if (url.protocol !== 'https:') return { stays: 'Its connection isn’t encrypted.' };
    if (addressHoldsKey(url)) return { stays: KEY_WHY };
    const headers = names(c.headers);
    if (headers.some((n) => !VALUE_NAME.test(n))) return { stays: 'It is set up in a way the factory can’t use.' };
    return { kind: 'web', url: url.href, headers };
  }
  if (typeof c.command !== 'string') return { stays: 'It is set up in a way the factory can’t use.' };
  const args = Array.isArray(c.args) ? c.args.filter((a): a is string => typeof a === 'string') : [];
  if (args.some((a) => FILLED.test(a) || holdsKey(a))) return { stays: KEY_WHY };
  if ([c.command, ...args].some((a) => usesHere(a, home))) return { stays: `It uses files or programs of ${YOUR_COMPUTER}.` };
  return { kind: 'program', command: c.command, args, env: names(c.env).filter((n) => VALUE_NAME.test(n)) };
}

/** A path of this computer: written out, or from its home or the folder it is started in. */
const usesHere = (arg: string, home: string): boolean => arg.includes(home) || /(^|[=:,])(~|\.{1,2})?[\\/]/.test(arg.replace(/https?:\/\/\S+/g, '')) || path.isAbsolute(arg) || /^[A-Za-z]:\\/.test(arg) || HERE_HOST.test(arg.replace(/^\w+:\/\//, ''));
