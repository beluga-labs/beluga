import { computerOf } from '@beluga/direct/code.js';
import { KNOWN_POINTS, Meeting } from '@beluga/direct/meeting.js';
import { Lane, type Said, dayOf, newEphemeral, random, readPublic, seal, toHex, topicOf, unseal } from '@beluga/direct/seal.js';
import { type Kept, keep } from './store.js';
import { Streams, type Wire } from './streams.js';

/**
 * Finding the computer and staying with it (docs/web.md, "Straight to your computer"): a word at the meeting points, its
 * answer, and a connection straight to it, or around when this network lets nothing through. It heals by itself: what
 * went quiet is dialed again at once when you look, or when the phone has a network again, and now and then otherwise.
 */

export type LinkPhase = { readonly state: 'looking' | 'on' | 'away'; readonly way?: 'direct' | 'around' };

/** Addresses found within this go with the offer; the rest follow. */
const GATHER_MS = 350;
/** No answer yet: say it again, at the other points too, and then less and less often: they are other people's. */
const REPEAT_MS = [3_000, 6_000, 12_000, 20_000] as const;
/** They heard each other and still aren't connected: ask for the way around, and keep trying. */
const STUCK_MS = 3_500;
const SILENT_MS = 3_000;
const AGAIN_MS = 12_000;
const GIVE_UP_MS = 60_000;
/** A word of the computer's that it's back counts this long. */
const FRESH_MS = 15 * 60_000;
const NOW_MS = 60_000;
const BEAT_MS = 15_000;
const ANSWER_MS = 4_000;
/** Coming back to the page: a shorter wait, as you're looking. */
const LOOKED_MS = 1_500;
/** The browser's own: main.ts puts another in its place for this page's address. */
const NativeSocket = globalThis.WebSocket;
/** Between tries while you look at the page. Nobody looks: none at all. */
const backoff = (n: number): number => [400, 5_000, 20_000, 60_000, 180_000][Math.min(n, 4)]!;

export class Link {
  private streams?: Streams;
  private phase: LinkPhase = { state: 'looking' };
  private tries = 0;
  private round = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private beat?: ReturnType<typeof setInterval>;
  private cancel?: () => void;
  private readonly waiting = new Set<(s: Streams | undefined) => void>();

  constructor(
    private kept: Kept,
    private readonly onPhase: (phase: LinkPhase) => void,
    private readonly onGone: () => void,
    /** Where what it learns is kept. */
    private readonly save: (kept: Kept) => Promise<unknown> = keep,
  ) {
    addEventListener('online', () => this.now());
    // Another network under the same page (Wi-Fi to mobile): what it had is dead, though nothing says so yet.
    (navigator as { connection?: EventTarget }).connection?.addEventListener('change', () => void this.look(LOOKED_MS));
    document.addEventListener('visibilitychange', () => (document.visibilityState === 'visible' ? void this.look(LOOKED_MS) : this.deaf()));
    addEventListener('pageshow', (e) => void (e.persisted && this.look(LOOKED_MS)));
    this.dial();
  }

  get at(): LinkPhase {
    return this.phase;
  }

  /** What's open now, or the next one; rejects after `ms`. */
  async open(ms = 30_000): Promise<Streams> {
    if (this.streams) return this.streams;
    return new Promise((resolve, reject) => {
      const done = (s: Streams | undefined): void => {
        clearTimeout(late);
        this.waiting.delete(done);
        if (s) resolve(s);
        else reject(new TypeError('Your computer can’t be reached now'));
      };
      const late = setTimeout(() => done(undefined), ms);
      this.waiting.add(done);
    });
  }

  /** The computer said where it can be met from now on. */
  learned(words: Pick<Kept, 'points' | 'ice'>): void {
    if (!words.points.length || (words.points.join() === this.kept.points.join() && words.ice.join() === this.kept.ice.join())) return;
    this.kept = { ...this.kept, points: words.points, ice: words.ice };
    void this.save(this.kept).catch(() => undefined);
  }

  /** The computer let this browser in: what it came with is replaced by what the two have from now on. The connection stays. */
  become(kept: Kept): void {
    this.kept = { ...kept, ...(this.kept.around ? { around: true } : {}) };
  }

  /** Try at once instead of later. */
  again(): void {
    this.now();
  }

  stop(): void {
    this.round++;
    this.cancel?.();
    clearTimeout(this.timer);
    this.deaf();
    this.drop();
  }

  /** Is it still there? */
  private async look(ms: number): Promise<void> {
    const s = this.streams;
    if (!s) return this.now();
    if (await s.alive(ms)) return;
    if (this.streams === s) this.lost();
  }

  private now(): void {
    if (this.streams) return;
    this.tries = 0;
    clearTimeout(this.timer);
    // One is under way and young: it goes on.
    if (this.cancel && performance.now() - this.startedAt < 5_000) return;
    this.dial();
  }

  private lost(): void {
    this.drop();
    this.tries = 0;
    if (document.visibilityState === 'visible') return this.dial();
    // Nobody looks: it calls when somebody does.
    this.say({ state: 'away' });
  }

  /** The computer is off, or away: it says so itself when it's back, at the points it was last at. */
  private listen(): void {
    if (this.ears || this.kept.code) return;
    const ears: { stop: () => void } = { stop: () => undefined };
    this.ears = ears;
    void (async () => {
      const today = dayOf(Date.now());
      const mine = await Promise.all([today - 1, today, today + 1].map((d) => topicOf(this.kept.secret, 'phone', d)));
      const from = await readPublic(this.kept.computer);
      if (this.ears !== ears) return;
      const at = (this.kept.points.length ? this.kept.points : KNOWN_POINTS).slice(0, 3).map((url) => {
        const m = new Meeting(url, (u) => new NativeSocket(u) as never, (_, content) => void unseal(this.kept.secret, 'phone', from, content).then((said) => void (said?.k === 'here' && Math.abs(Date.now() - said.at) < FRESH_MS && !this.told.has(said.n) && (this.told.add(said.n), this.now()))));
        m.listen(mine);
        return m;
      });
      ears.stop = () => at.forEach((m) => m.close());
    })().catch(() => undefined);
  }
  private deaf(): void {
    this.ears?.stop();
    this.ears = undefined;
  }

  private drop(): void {
    clearInterval(this.beat);
    const s = this.streams;
    this.streams = undefined;
    s?.end();
    s?.wire.close();
  }

  private say(phase: LinkPhase): void {
    this.phase = phase;
    this.onPhase(phase);
  }

  private startedAt = 0;
  /** The computer's words that it's back, each heard once. */
  private readonly told = new Set<string>();
  private ears: { stop: () => void } | undefined;
  private dial(): void {
    this.deaf();
    this.cancel?.();
    const round = ++this.round;
    this.startedAt = performance.now();
    if (this.phase.state !== 'looking') this.say({ state: 'looking' });
    const { done, cancel } = connect(this.kept, this.onGone, () => void (round === this.round && this.say({ state: 'looking', way: 'around' })));
    this.cancel = cancel;
    void done.then(
      ({ wire, attach }) => {
        if (round !== this.round) return wire.close();
        this.cancel = undefined;
        this.tries = 0;
        const streams = new Streams(wire, this.onGone);
        attach(
          (data) => streams.hear(data),
          () => void (this.streams === streams && this.lost()),
        );
        this.streams = streams;
        if (Boolean(this.kept.around) !== (wire.way === 'around')) {
          this.kept = { ...this.kept, around: wire.way === 'around' };
          void this.save(this.kept).catch(() => undefined);
        }
        this.beat = setInterval(() => void (document.visibilityState === 'visible' && this.look(ANSWER_MS)), BEAT_MS);
        for (const w of [...this.waiting]) w(streams);
        this.say({ state: 'on', way: wire.way });
      },
      () => {
        if (round !== this.round) return;
        this.cancel = undefined;
        this.say({ state: 'away' });
        if (document.visibilityState === 'visible') this.listen();
        // The computer is off, or away. It's called again less and less, and not at all while this page isn't seen (`look` calls at once).
        this.timer = setTimeout(() => (document.visibilityState === 'visible' ? this.dial() : undefined), backoff(this.tries++));
      },
    );
  }
}

type Hear = (data: string | ArrayBuffer | Uint8Array<ArrayBuffer>) => void;
interface Connected {
  readonly wire: Wire;
  /** From here on, what comes goes there. What came before is handed on first. */
  attach(hear: Hear, closed: () => void): void;
}

/** One try, both ways. */
function connect(kept: Kept, onGone: () => void, onAround: () => void): { done: Promise<Connected>; cancel: () => void } {
  let cancel: () => void = () => undefined;
  const done = new Promise<Connected>((resolve, reject) => {
    let over = false;
    const points = new Map<string, Meeting>();
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const after = (ms: number, fn: () => void): void => void timers.add(setTimeout(fn, ms));
    const pc = new RTCPeerConnection({ iceServers: kept.ice.length ? [{ urls: [...kept.ice] }] : [] });
    const dc = pc.createDataChannel('beluga', { ordered: true });
    dc.binaryType = 'arraybuffer';
    let socket: WebSocket | undefined;
    const end = (): void => {
      over = true;
      for (const t of timers) clearTimeout(t);
      for (const m of points.values()) m.close();
    };
    const fail = (why: string): void => {
      if (over) return;
      end();
      pc.close();
      socket?.close();
      reject(new Error(why));
    };
    cancel = () => fail('Given up');
    const won = (c: Connected): void => {
      if (over) return c.wire.close();
      // The last words (late addresses) may still be on their way out.
      end();
      if (c.wire.way === 'direct') socket?.close();
      else pc.close();
      resolve(c);
    };

    dc.onopen = () => {
      const held: (string | ArrayBuffer)[] = [];
      dc.onmessage = (e) => void held.push(e.data as string | ArrayBuffer);
      won({
        wire: {
          way: 'direct',
          send: (data) => void (dc.readyState === 'open' && (typeof data === 'string' ? dc.send(data) : dc.send(data))),
          close: () => (dc.close(), pc.close()),
        },
        attach: (hear, closed) => {
          for (const d of held.splice(0)) hear(d);
          dc.onmessage = (e) => hear(e.data as string | ArrayBuffer);
          dc.onclose = closed;
          let weak: ReturnType<typeof setTimeout> | undefined;
          pc.onconnectionstatechange = () => {
            clearTimeout(weak);
            if (pc.connectionState === 'failed' || pc.connectionState === 'closed') closed();
            // It often comes back by itself; not for long.
            if (pc.connectionState === 'disconnected') weak = setTimeout(closed, 3_000);
          };
        },
      });
    };

    void (async () => {
      const me = { key: kept.key, pub: kept.pub };
      const computer = kept.code ? 'own' : await readPublic(kept.computer);
      const now = Date.now();
      const today = dayOf(now);
      const theirs = await topicOf(kept.secret, 'computer', today);
      const mine = await Promise.all([today - 1, today, today + 1].map((d) => topicOf(kept.secret, 'phone', d)));
      const eph = await newEphemeral();
      const call = toHex(random(16));
      const late: { c: string; m: string }[] = [];
      let answer: Extract<Said, { k: 'answer' }> | undefined;
      const seen = new Set<string>();
      let soon = false;
      let back = false;
      let sayAgain = (): Promise<void> => Promise.resolve();

      const leave = async (said: Said): Promise<void> => {
        const sealed = await seal(kept.secret, 'computer', me, kept.code ? ({ ...said, key: me.pub } as Said) : said);
        if (over) return;
        for (const m of points.values()) void m.leave(theirs, sealed);
      };
      const goTo = (urls: readonly string[]): void => {
        for (const url of urls) {
          if (points.has(url) || over) continue;
          // One that closes may be entered again, at the next repeat.
          const m = new Meeting(url, (u) => new NativeSocket(u) as never, (_, content) => void hear(content), () => void (points.get(url) === m && points.delete(url)));
          points.set(url, m);
          m.listen(mine);
        }
      };
      const hear = async (content: string): Promise<void> => {
        const said = await unseal(kept.secret, 'phone', computer, content);
        if (!said || over || seen.has(said.n)) return;
        // Sealed by the code's word, which others may have seen: only the computer the code names counts.
        if (kept.code && (await computerOf((said as { key?: string }).key ?? '')) !== kept.code) return;
        seen.add(said.n);
        // It just came back, while this call was waiting for its next turn: said again now, once.
        if (said.k === 'here' && !back && !answer && Math.abs(Date.now() - said.at) < NOW_MS) return (back = true), sayAgain();
        if (said.k === 'gone' && said.call === call) return end(), pc.close(), onGone();
        if (said.k === 'answer' && said.call === call && !answer) {
          answer = said;
          const first = said;
          if (first.sdp) await pc.setRemoteDescription({ type: 'answer', sdp: first.sdp }).catch(() => undefined);
          for (const e of early.splice(0)) if (e.re === first.id) for (const c of e.cands) await add(c);
          if (late.length) void leave({ k: 'more', n: toHex(random(16)), re: first.id, at: Date.now(), from: 'phone', cands: late.splice(0) });
          const way = earlyWays.get(first.id);
          if (way && !socket) return goAround(way, first.id);
          after(first.sdp ? STUCK_MS : 0, () => {
            const askAround = (): void => void (socket || leave({ k: 'around', n: toHex(random(16)), re: first.id, at: Date.now() }));
            askAround();
            // It's opening one, and nothing came: its word may have got lost.
            after(AGAIN_MS, askAround);
            // Who answered isn't there any more (the computer started again meanwhile): from the start.
            after(SILENT_MS, () => void (soon || socket || fail('It went quiet')));
          });
        }
        // (A meeting point may say an old one again: only this try's count.)
        if (said.k === 'more' && said.from === 'computer') {
          if (!answer) early.push(said);
          else if (said.re === answer.id) for (const c of said.cands) await add(c);
        }
        if (said.k === 'soon' && said.re === answer?.id) (soon = true), onAround();
        // They come by different points, so it may be here before the answer is.
        if (said.k === 'way' && !answer) earlyWays.set(said.re, said.url);
        if (said.k === 'way' && answer && said.re === answer.id && !socket) await goAround(said.url, said.re);
      };
      const early: Extract<Said, { k: 'more' }>[] = [];
      const earlyWays = new Map<string, string>();
      const add = (c: { c: string; m: string }): Promise<void> => pc.addIceCandidate({ candidate: c.c, sdpMid: c.m }).catch(() => undefined);

      const goAround = async (url: string, re: string): Promise<void> => {
        const at = new URL(url);
        if (at.protocol !== 'https:' || !/\.trycloudflare\.com$/.test(at.hostname)) return;
        const lanes = await Lane.pair(eph, answer!.eph, call, answer!.id, 'phone');
        const ws = (socket = new NativeSocket(`wss://${at.host}/around/${re}`));
        ws.binaryType = 'arraybuffer';
        ws.onclose = () => {
          // Its name isn't known everywhere yet, or it's gone: the whole try starts over.
          if (socket === ws && !over) fail('The way around closed');
        };
        let hearIt: Hear = () => undefined;
        let closed: () => void = () => undefined;
        const held: (string | Uint8Array<ArrayBuffer>)[] = [];
        let attached = false;
        let into = Promise.resolve();
        let out = Promise.resolve();
        const put = (data: string | Uint8Array<ArrayBuffer>): void => {
          const body = typeof data === 'string' ? new TextEncoder().encode(data) : data;
          const plain = new Uint8Array(body.length + 1);
          plain[0] = typeof data === 'string' ? 1 : 2;
          plain.set(body, 1);
          out = out.then(async () => {
            const sealed = await lanes.out.close(plain);
            if (ws.readyState === 1) ws.send(sealed);
          });
        };
        ws.onopen = () => put(JSON.stringify({ t: 'ping' }));
        ws.onmessage = (e) => {
          into = into
            .then(async () => {
              const plain = await lanes.in.open(new Uint8Array(e.data as ArrayBuffer));
              const data = plain[0] === 1 ? new TextDecoder().decode(plain.subarray(1)) : plain.slice(1);
              if (attached) return hearIt(data);
              held.push(data);
              // The computer's first word, sealed by it: it's really there.
              won({
                wire: { way: 'around', send: put, close: () => ws.close() },
                attach: (hear, gone) => {
                  attached = true;
                  hearIt = hear;
                  closed = gone;
                  for (const d of held.splice(0)) hear(d);
                  ws.onclose = () => closed();
                },
              });
            })
            .catch(() => ws.close());
        };
      };

      goTo(kept.points.length ? kept.points : KNOWN_POINTS);
      let sent = false;
      let said = 0;
      const gathered = new Promise<void>((r) => {
        pc.onicecandidate = (e) => {
          if (!e.candidate) return r();
          if (!sent) return;
          const c = { c: e.candidate.candidate, m: e.candidate.sdpMid ?? '0' };
          if (answer) void leave({ k: 'more', n: toHex(random(16)), re: answer.id, at: Date.now(), from: 'phone', cands: [c] });
          else late.push(c);
        };
      });
      await pc.setLocalDescription(await pc.createOffer());
      await Promise.race([gathered, new Promise((r) => setTimeout(r, GATHER_MS))]);
      const sayOffer = async (): Promise<void> => {
        const sdp = pc.localDescription?.sdp;
        if (!sdp) return;
        sent = true;
        await leave({ k: 'offer', n: toHex(random(16)), call, at: Date.now(), sdp, eph: eph.pub, ...(kept.around ? { around: true } : {}) });
      };
      sayAgain = sayOffer;
      const offer = async (): Promise<void> => {
        if (over || answer) return;
        await sayOffer();
        const wait = REPEAT_MS[said++];
        if (wait === undefined) return;
        after(wait, () => {
          goTo([...kept.points, ...KNOWN_POINTS]);
          void offer();
        });
      };
      await offer();
      after(GIVE_UP_MS, () => fail('No answer'));
    })().catch((err: unknown) => fail(err instanceof Error ? err.message : String(err)));
  });
  return { done, cancel: () => cancel() };
}
