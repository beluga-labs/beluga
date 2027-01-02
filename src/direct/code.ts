import { bytesOf, fromB64, toB64 } from './seal.js';

/**
 * What the code on the computer's screen holds (docs/web.md, "The start page"): enough for a phone that was told nothing
 * else to find this computer, be sure it's this one, and ask to be let in. `https://<start page>/?c#<this>`: after the #,
 * so the address never goes to whoever serves the page.
 *
 * - a word used once (16 bytes): the join link's (web-sessions.ts), or an iPhone icon's (web-handover.ts). Both ends make
 *   the secret that seals their messages from it; it lets nobody in without the password.
 * - which computer: the first 16 bytes of the SHA-256 of its public key.
 */

/** As in calls (packages/mac/src/call/ice.ts): only to learn one's own outside address. */
export const STUN = ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] as const;

export type CodeKind = 'link' | 'hand';
export interface Code {
  readonly kind: CodeKind;
  /** base64url, as the computer's pages take it. */
  readonly word: string;
  readonly computer: string;
}

const url = (b64: string): string => b64.replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const plain = (s: string): string => s.replaceAll('-', '+').replaceAll('_', '/');
const SIZE = 33;

/** Which computer this key is: what its code says, and what a phone calls it by. */
export async function computerOf(pub: string): Promise<string> {
  return url(toB64(new Uint8Array(await crypto.subtle.digest('SHA-256', fromB64(pub))).slice(0, 16)));
}

export function writeCode({ kind, word, computer }: Code): string {
  const out = new Uint8Array(SIZE);
  out[0] = kind === 'link' ? 1 : 2;
  out.set(fromB64(plain(word)), 1);
  out.set(fromB64(plain(computer)), 17);
  return url(toB64(out));
}

export function readCode(text: string): Code | undefined {
  if (!/^[A-Za-z0-9_-]{44}$/.test(text)) return undefined;
  const all = fromB64(plain(text));
  const kind = all[0] === 1 ? 'link' : all[0] === 2 ? 'hand' : undefined;
  if (!kind || all.length !== SIZE) return undefined;
  return { kind, word: url(toB64(all.slice(1, 17))), computer: url(toB64(all.slice(17))) };
}

/** What seals the first messages of whoever has this word. */
export async function secretOf(word: string): Promise<string> {
  return toB64(await crypto.subtle.digest('SHA-256', bytesOf(`beluga-start v1 ${word}`)));
}
