import { schnorr } from '@noble/curves/secp256k1.js';
import { random, toHex } from './seal.js';

/**
 * Meeting points: where a phone that kept Beluga's page finds its computer again, with no address of either. They are
 * open Nostr relays (several strangers run them, nobody has an account), used only to pass on a few sealed words that
 * they don't keep (kind 20000 to 29999). Any may be down, slow or gone for good, so both ends use several at once, and
 * the computer looks by itself which ones work (`MeetingPoints` in points.ts). Browser-safe.
 */

/** A kind that relays pass on and don't store. */
export const KIND = 25133;

/** What both ends know of without being told. Beluga's own, when there is one, comes first (settings `meeting`). */
export const KNOWN_POINTS: readonly string[] = [
  'wss://relay.snort.social',
  'wss://relay.primal.net',
  'wss://purplerelay.com',
  'wss://relay.nostr.net',
  'wss://relay.damus.io',
  'wss://nos.lol',
  'wss://nostr.mom',
  'wss://offchain.pub',
];

export interface SocketLike {
  readyState: number;
  onopen: ((ev: never) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: never) => void) | null;
  onerror: ((ev: never) => void) | null;
  send(data: string): void;
  close(): void;
}
export type Dial = (url: string) => SocketLike;

interface Event {
  readonly id: string;
  readonly tags: readonly (readonly string[])[];
  readonly content: string;
}

/** An event with a key made for this one message: two of them can't be told to be from the same place. */
async function wrap(topic: string, content: string): Promise<object> {
  const key = random(32);
  const pubkey = toHex(schnorr.getPublicKey(key));
  const created_at = Math.floor(Date.now() / 1000);
  const tags = [['x', topic]];
  const id = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([0, pubkey, created_at, KIND, tags, content]))));
  return { id: toHex(id), pubkey, created_at, kind: KIND, tags, content, sig: toHex(schnorr.sign(id, key)) };
}

/** One meeting point: listens at some topics, leaves words at others. Once closed, `onClosed` says so; whoever wants it dials again. */
export class Meeting {
  private readonly socket: SocketLike;
  private topics: readonly string[] = [];
  private waiting: string[] = [];
  private open = false;
  private done = false;
  private readonly listening = new Set<() => void>();

  constructor(
    readonly url: string,
    dial: Dial,
    private readonly heard: (topic: string, content: string) => void,
    private readonly onClosed: (url: string) => void = () => undefined,
  ) {
    this.socket = dial(url);
    this.socket.onopen = () => {
      this.open = true;
      for (const m of this.waiting.splice(0)) this.socket.send(m);
    };
    this.socket.onmessage = ({ data }) => this.take(data);
    this.socket.onerror = () => undefined;
    this.socket.onclose = () => this.ended();
  }

  get isOpen(): boolean {
    return this.open;
  }

  listen(topics: readonly string[]): void {
    this.topics = topics;
    if (topics.length) this.say(['REQ', 'b', { kinds: [KIND], '#x': topics, since: Math.floor(Date.now() / 1000) - 30 }]);
    else if (this.open) this.say(['CLOSE', 'b']);
  }

  /** Resolves once it hears what comes to its topics from now on. */
  ready(): Promise<void> {
    return new Promise((resolve) => this.listening.add(resolve));
  }

  async leave(topic: string, content: string): Promise<void> {
    this.say(['EVENT', await wrap(topic, content)]);
  }

  close(): void {
    this.socket.onclose = null;
    this.ended(false);
    this.socket.close();
  }

  private say(message: unknown): void {
    if (this.done) return;
    const m = JSON.stringify(message);
    if (this.open) this.socket.send(m);
    else this.waiting.push(m);
  }

  private take(data: unknown): void {
    let m: unknown;
    try {
      m = typeof data === 'string' ? JSON.parse(data) : JSON.parse(String(data));
    } catch {
      return;
    }
    if (!Array.isArray(m)) return;
    if (m[0] === 'EOSE') {
      for (const l of this.listening) l();
      this.listening.clear();
    }
    // It wants an account, or refuses this: no use here.
    if (m[0] === 'CLOSED' || (m[0] === 'OK' && m[2] === false)) return this.socket.close();
    if (m[0] !== 'EVENT') return;
    const event = m[2] as Event | undefined;
    const topic = Array.isArray(event?.tags) ? event.tags.find((t) => Array.isArray(t) && t[0] === 'x')?.[1] : undefined;
    // What a relay hands on is checked by its seal (seal.ts), not by who says it wrote it.
    if (topic && this.topics.includes(topic) && typeof event?.content === 'string' && event.content.length < 200_000) this.heard(topic, event.content);
  }

  private ended(tell = true): void {
    if (this.done) return;
    this.done = true;
    this.open = false;
    if (tell) this.onClosed(this.url);
  }
}
