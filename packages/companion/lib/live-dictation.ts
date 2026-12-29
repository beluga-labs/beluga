import { toB64 } from './b64';

/**
 * Claude writes down what you say while you say it (BLG-1893): the microphone's sound goes to your
 * computer in small pieces, one call at a time, and each answer is the words so far. What came while
 * a call was away goes with the next one, so a slow link sends bigger pieces, not a queue of them.
 * Free of React and native modules, so it can be tested.
 */

/** 16 kHz 16-bit mono: a quarter of a second is worth a call. */
const LEAST = 8_000;
/** The most one call takes (src/companion/protocol.ts DICTATION_PIECE). */
const MOST = 192_000;
/** An answer that takes longer than this isn't coming: the words are written down another way. */
const ANSWER_MS = 7_000;
/** The last words take a little longer, most when you stop as soon as it opened. */
const LAST_MS = 12_000;
/** Opening Claude Code takes a second or two, more on a busy computer. */
const OPENS_MS = 15_000;

export interface LiveLink {
  start(): Promise<{ id: string }>;
  hear(id: string, b64: string): Promise<{ text: string; listening: boolean }>;
  stop(id: string): Promise<{ text: string }>;
  cancel(id: string): Promise<unknown>;
}

export interface LiveDictation {
  /** 16-bit PCM, as the microphone gives it. */
  push(pcm: Uint8Array): void;
  /** All the words, once everything pushed was heard. Rejects when it couldn't. */
  stop(): Promise<string>;
  cancel(): void;
}

function within<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<never>((_, no) => (t = setTimeout(() => no(new Error('It took too long')), ms)))]).finally(() => clearTimeout(t));
}

export function liveDictation(link: LiveLink, on: { readonly words: (text: string) => void; /** It can't, or can't go on (never after `stop` or `cancel`). */ readonly failed: (e: unknown) => void }): LiveDictation {
  let waiting: Uint8Array[] = [];
  let bytes = 0;
  let id: string | undefined;
  let over = false;
  let stopping = false;
  let sending: Promise<void> | undefined;

  const take = (): Uint8Array => {
    const n = Math.min(bytes, MOST);
    const out = new Uint8Array(n);
    let o = 0;
    while (o < n) {
      const c = waiting[0]!;
      const part = c.subarray(0, n - o);
      out.set(part, o);
      o += part.length;
      if (part.length === c.length) waiting.shift();
      else waiting[0] = c.subarray(part.length);
    }
    bytes -= n;
    return out;
  };

  const letGo = (): void => {
    if (over) return;
    over = true;
    waiting = [];
    bytes = 0;
    if (id) void link.cancel(id).catch(() => undefined);
  };

  const send = async (): Promise<void> => {
    while (!over && id && bytes >= (stopping ? 1 : LEAST)) {
      const r = await within(link.hear(id, toB64(take())), ANSWER_MS);
      if (over) return;
      if (!r.listening) throw new Error('Claude stopped listening');
      if (r.text) on.words(r.text);
    }
  };
  const kick = (): void => {
    if (sending || over || stopping || !id) return;
    sending = send()
      .catch((e: unknown) => {
        if (over) return;
        letGo();
        if (!stopping) on.failed(e);
      })
      .finally(() => (sending = undefined));
  };

  const asked = link.start();
  // Cancelled, or given up on, while it opened: it's let go when it does.
  asked.then((r) => over && void link.cancel(r.id).catch(() => undefined), () => undefined);
  const opened = within(asked, OPENS_MS).then(
    (r) => {
      if (over) return;
      id = r.id;
      kick();
    },
    (e: unknown) => {
      if (over) return;
      letGo();
      if (!stopping) on.failed(e);
    },
  );

  return {
    push(pcm) {
      if (over || stopping) return;
      waiting.push(pcm);
      bytes += pcm.length;
      if (bytes >= LEAST) kick();
    },
    async stop() {
      stopping = true;
      await opened;
      await sending;
      try {
        if (over || !id) throw new Error('Claude couldn’t write it down');
        await send();
        const { text } = await within(link.stop(id), LAST_MS);
        over = true;
        return text;
      } catch (e) {
        letGo();
        throw e;
      }
    },
    cancel: letGo,
  };
}
