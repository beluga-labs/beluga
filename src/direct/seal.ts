/**
 * What a phone's browser and the computer say to each other before they're connected (docs/web.md, "Straight to your
 * computer"). It passes through meeting points that belong to strangers, so each message is sealed with a secret only
 * the two have, and signed by the one who wrote it: a meeting point sees when, how much, and nothing else. Web Crypto
 * only, for both ends.
 */

const utf8 = new TextEncoder();
const text = new TextDecoder();
type Bytes = Uint8Array<ArrayBuffer>;

export const bytesOf = (s: string): Bytes => utf8.encode(s);
export const toB64 = (b: ArrayBuffer | Uint8Array): string => {
  const bytes = b instanceof Uint8Array ? b : new Uint8Array(b);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
export const fromB64 = (s: string): Bytes => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export const toHex = (b: ArrayBuffer | Uint8Array): string => Array.from(b instanceof Uint8Array ? b : new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');
export const random = (n: number): Bytes => crypto.getRandomValues(new Uint8Array(n));

const SIGN = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const SIGNED = { name: 'ECDSA', hash: 'SHA-256' } as const;
const AGREE = { name: 'ECDH', namedCurve: 'P-256' } as const;

/** Who an end is, for as long as it's let in. The browser's private half can't be taken out of it. */
export interface Identity {
  readonly key: CryptoKey;
  /** The public half, base64 SPKI. */
  readonly pub: string;
}
export async function newIdentity(extractable = false): Promise<Identity> {
  const pair = await crypto.subtle.generateKey(SIGN, extractable, ['sign', 'verify']);
  return { key: pair.privateKey, pub: toB64(await crypto.subtle.exportKey('spki', pair.publicKey)) };
}
/** The computer's own, kept between its starts (direct.ts). */
export async function readIdentity(jwk: JsonWebKey, pub: string): Promise<Identity> {
  return { key: await crypto.subtle.importKey('jwk', jwk, SIGN, false, ['sign']), pub };
}
export const readPublic = (pub: string): Promise<CryptoKey> => crypto.subtle.importKey('spki', fromB64(pub), SIGN, false, ['verify']);

async function derive(secret: Bytes, info: string, salt: Bytes = new Uint8Array(0)): Promise<ArrayBuffer> {
  const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: utf8.encode(`beluga-direct v1 ${info}`) }, key, 256);
}
const aes = (raw: ArrayBuffer): Promise<CryptoKey> => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);

export type To = 'computer' | 'phone';
export const DAY_MS = 86_400_000;
export const dayOf = (now: number): number => Math.floor(now / DAY_MS);

/** Where messages to one end of this pair are left that day: nobody can tell two days' apart as the same pair. */
export const topicOf = async (secret: string, to: To, day: number): Promise<string> => toHex(await derive(fromB64(secret), `topic ${to} ${day}`));

/** Every message is this long inside (or a multiple of it), so its length says nothing. */
const PAD = 4096;

/**
 * Before they're connected: what each may say. `n`: this message's own number, used once. `call`: the phone's try, the
 * same each time it repeats it, so it's answered as one. `re`: the computer's side of it (`answer.id`). `key`: said by
 * both while they don't know each other's yet, after a code was scanned (code.ts).
 */
export type Said =
  | { readonly k: 'offer'; readonly n: string; readonly call: string; readonly at: number; readonly sdp: string; /** For the way around, should it be needed. */ readonly eph: string; /** The last times it needed the way around: open it now. */ readonly around?: boolean; readonly key?: string }
  | { readonly k: 'answer'; readonly n: string; readonly call: string; readonly id: string; readonly at: number; readonly sdp: string; readonly eph: string; readonly key?: string }
  /** More addresses to try, found late. */
  | { readonly k: 'more'; readonly n: string; readonly re: string; readonly at: number; readonly from: To; readonly cands: readonly { readonly c: string; readonly m: string }[]; readonly key?: string }
  | { readonly k: 'around'; readonly n: string; readonly re: string; readonly at: number; readonly key?: string }
  /** It's opening one: wait for it. */
  | { readonly k: 'soon'; readonly n: string; readonly re: string; readonly at: number; readonly key?: string }
  | { readonly k: 'way'; readonly n: string; readonly re: string; readonly at: number; readonly url: string; readonly key?: string }
  /** The computer started, or woke: a phone that waits for it may call now. */
  | { readonly k: 'here'; readonly n: string; readonly at: number }
  /** This phone was removed: it forgets everything. */
  | { readonly k: 'gone'; readonly n: string; readonly call: string; readonly at: number };

export async function seal(secret: string, to: To, me: Identity, said: Said): Promise<string> {
  const body = JSON.stringify(said);
  const sig = toB64(await crypto.subtle.sign(SIGNED, me.key, utf8.encode(`beluga-direct v1 to ${to}\n${body}`)));
  const plain = utf8.encode(JSON.stringify({ body, sig }));
  const padded = new Uint8Array(Math.ceil((plain.length + 1) / PAD) * PAD).fill(32);
  padded.set(plain);
  const iv = random(12);
  const box = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aes(await derive(fromB64(secret), `seal to ${to}`)), padded);
  return toB64(new Uint8Array([...iv, ...new Uint8Array(box)]));
}

/**
 * What it says, when it's for this end, sealed by this pair and signed by `from`. `own`: signed by the key it names, which
 * says that it's the same one each time, and nothing of who that is: only for what a scanned code seals.
 */
export async function unseal(secret: string, to: To, from: CryptoKey | 'own', sealed: string): Promise<Said | undefined> {
  try {
    const all = fromB64(sealed);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.subarray(0, 12) }, await aes(await derive(fromB64(secret), `seal to ${to}`)), all.subarray(12));
    const { body, sig } = JSON.parse(text.decode(plain)) as { body: string; sig: string };
    const said = JSON.parse(body) as Said;
    const by = from === 'own' ? await readPublic((said as { key?: string }).key ?? '') : from;
    return (await crypto.subtle.verify(SIGNED, by, fromB64(sig), utf8.encode(`beluga-direct v1 to ${to}\n${body}`))) ? said : undefined;
  } catch {
    return undefined;
  }
}

// ---- the way around: the same two, over a tunnel that reads along

export interface Ephemeral {
  readonly key: CryptoKey;
  readonly pub: string;
}
export async function newEphemeral(): Promise<Ephemeral> {
  const pair = await crypto.subtle.generateKey(AGREE, false, ['deriveBits']);
  return { key: pair.privateKey, pub: toB64(await crypto.subtle.exportKey('raw', pair.publicKey)) };
}

/** One direction of it: each message sealed with the next number, so none can be changed, left out, repeated or moved. */
export class Lane {
  private n = 0n;
  private constructor(private readonly key: CryptoKey) {}
  /** `offer`, `answer`: the two messages' numbers, which both signed along with their halves. */
  static async pair(mine: Ephemeral, theirs: string, offer: string, answer: string, me: To): Promise<{ out: Lane; in: Lane }> {
    const other = await crypto.subtle.importKey('raw', fromB64(theirs), AGREE, false, []);
    const agreed = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: other }, mine.key, 256));
    const salt = new Uint8Array(await crypto.subtle.digest('SHA-256', utf8.encode(`${offer}\n${answer}`)));
    const lane = async (to: To): Promise<Lane> => new Lane(await aes(await derive(agreed, `around to ${to}`, salt)));
    return { out: await lane(me === 'phone' ? 'computer' : 'phone'), in: await lane(me) };
  }
  private iv(): Bytes {
    const iv = new Uint8Array(12);
    new DataView(iv.buffer).setBigUint64(4, this.n++);
    return iv;
  }
  async close(data: Bytes): Promise<Bytes> {
    return new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: this.iv() }, this.key, data));
  }
  /** Throws when it isn't the next one, untouched. */
  async open(data: Bytes): Promise<Bytes> {
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: this.iv() }, this.key, data));
  }
}
